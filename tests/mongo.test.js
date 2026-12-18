'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {makeApp,T,MAX_FILE}=require('../api/src/core');
const {makeMongoAdapter,connectMongo,mongoFilter,NAMES}=require('../api/src/mongo');
const clone=o=>structuredClone(o);
function mockMongo(){
  const data=new Map(),indexes=[];
  const matches=(r,f)=>Object.entries(f).every(([k,v])=>v instanceof RegExp?v.test(r[k]):v&&typeof v==='object'?'$lt'in v?r[k]<v.$lt:'$ne'in v?r[k]!==v.$ne:'$in'in v?v.$in.includes(r[k]):'$exists'in v?(k in r)===v.$exists:false:r[k]===v);
  const clean=(r,opts)=>{if(!r)return null;const x={...r};if(opts?.projection?._id===0)delete x._id;return x};
  function collection(name){
    if(!data.has(name))data.set(name,[]);
    const rows=data.get(name);
    return {
      createIndexes:async defs=>{indexes.push({name,defs})},
      async countDocuments(f){return rows.filter(r=>matches(r,f)).length},
      find(f,opts){let out=rows.filter(r=>matches(r,f)).map(r=>clean(r,opts));return {
        sort(keys){const [k,d]=Object.entries(keys)[0];out.sort((a,b)=>(a[k]>b[k]?1:a[k]<b[k]?-1:0)*d);return this},
        limit(n){out=out.slice(0,n);return this},async toArray(){return out}
      }},
      async findOne(f,opts){return clean(rows.find(r=>matches(r,f)),opts)},
      async insertOne(doc){rows.push({...doc});return {acknowledged:true}},
      async updateMany(f,update){let n=0;for(const r of rows)if(matches(r,f)){Object.assign(r,update.$set);n++}return {matchedCount:n}},
      async updateOne(f,update,opts){let doc=rows.find(r=>matches(r,f));if(!doc&&opts?.upsert){doc={...f};rows.push(doc)}if(doc)Object.assign(doc,update.$set);return {matchedCount:doc?1:0}},
      async deleteMany(f){let n=0;for(let i=rows.length-1;i>=0;i--)if(matches(rows[i],f)){rows.splice(i,1);n++}return {deletedCount:n}},
      async deleteOne(f){const i=rows.findIndex(r=>matches(r,f));if(i>=0)rows.splice(i,1);return {deletedCount:i>=0?1:0}},
      async findOneAndUpdate(f,update,opts){let r=rows.find(x=>matches(x,f));if(!r&&opts.upsert){r={...f};rows.push(r)}if(!r)return null;for(const [k,v] of Object.entries(update.$inc))r[k]=(r[k]||0)+v;return {...r}}
    };
  }
  return {collection,data,indexes};
}
test('Mongo adapter: scoped classroom, board revision and ordered chat/media workflow',async()=>{
  const mock=mockMongo(),store=makeMongoAdapter(mock);
  const password='test-password-strong',secret='test-session-secret-that-is-long-enough';
  const h=makeApp(store,{adminPassword:password,secret}),call=(op,body,t)=>h(op,body,t?'Bearer '+t:'','unit-test');
  await call('register',{name:'Teacher',password});
  const {token:a}=await call('admin-login',{password});
  const applications=await call('admin-overview',{},a);assert.equal(applications.pendingCount,1);
  await call('admin-approve-teacher',{teacherId:applications.teachers[0].id},a);
  const {token:t}=await call('login',{name:'Teacher',password});
  const {room:r}=await call('create',{title:'Intro to AI'},t);
  const {token:s}=await call('join',{name:'Student',code:r.code});
  const {board:b}=await call('create-board',{roomId:r.id,title:'Lesson 1'},t);
  const {randomUUID}=require('node:crypto');
  const objects=[{id:randomUUID(),type:'rect',x:10,y:20,w:30,h:40,color:'#123456',stroke:4}];
  const save=await call('save',{roomId:r.id,boardId:b.id,revision:0,objects},t);
  assert.equal(save.board.revision,1);
  assert.deepEqual((await call('board',{roomId:r.id,boardId:b.id},s)).objects,objects);
  await assert.rejects(call('save',{roomId:r.id,boardId:b.id,revision:0,objects},t),e=>e.status===409);
  await call('message',{roomId:r.id,text:'Hello'},s);
  await call('upload',{roomId:r.id,name:'sample.txt',base64:Buffer.from('notes').toString('base64')},t);
  const poll=await call('poll',{roomId:r.id},s);
  assert.deepEqual(poll.messages.map(x=>x.sequence),[1,2]);
  assert.equal((await call('older',{roomId:r.id,before:2},s)).messages.length,1);
  const file=await call('download',{roomId:r.id,messageId:poll.messages[1].message_id},s);
  assert.equal(file.binary.toString(),'notes');
  const {room:other}=await call('create',{title:'Other classroom'},t);
  await assert.rejects(call('poll',{roomId:other.id},s),e=>e.status===403);
  assert.ok(mock.data.has('classrooms'));assert.ok(mock.data.has('board_scenes'));assert.ok(mock.data.has('attachments'));
  assert.deepEqual(mongoFilter({sequence:{lt:2}}),{sequence:{$lt:2}});
  await assert.rejects(store.select('arbitrary_other_collection'),e=>e.status===400);
  await assert.rejects(store.remove(T.messages,{}),e=>e.status===400);
});
test('Mongo connection configuration reuses pool, creates dedicated indexes, hides secrets',async()=>{
  const mock=mockMongo();let created=0,connected=0;
  class FakeClient {
    constructor(uri,opts){created++;assert.equal(uri,'mongodb+srv://example.invalid/');assert.equal(opts.maxPoolSize,8);assert.equal(opts.minPoolSize,0)}
    async connect(){connected++}
    db(name){assert.equal(name,'bootcamp_whiteboard');return mock}
    async close(){}
  }
  await assert.rejects(connectMongo('', 'bootcamp_whiteboard',FakeClient),e=>e.status===503);
  await mock.collection(T.teachers).insertOne({id:'legacy',active:true});
  await mock.collection(T.teachers).insertOne({id:'reviewed',active:true,approval_status:'approved'});
  const [a,b]=await Promise.all([connectMongo('mongodb+srv://example.invalid/','bootcamp_whiteboard',FakeClient),connectMongo('mongodb+srv://example.invalid/','bootcamp_whiteboard',FakeClient)]);
  assert.equal(a,b);assert.equal(created,1);assert.equal(connected,1);assert.equal(mock.indexes.length,6);
  const teachers=mock.data.get(T.teachers);assert.equal(teachers[0].approval_status,'pending');assert.equal(teachers[0].active,false);assert.equal(teachers[1].active,true);
});
test('Mongo cleanup deletes only the selected classroom and legacy/orphan attachments',async()=>{
  const mock=mockMongo(),store=makeMongoAdapter(mock),{randomUUID}=require('node:crypto');
  const room=randomUUID(),other=randomUUID(),board=randomUUID(),otherBoard=randomUUID();
  for(const id of [room,other])await store.insert(T.rooms,{id});
  await store.insert(T.boards,{id:board,classroom_id:room});
  await store.insert(T.boards,{id:otherBoard,classroom_id:other});
  await store.putScene('legacy-scene',{board_id:board,objects:[]});
  await store.putScene('other-scene',{board_id:otherBoard,classroom_id:other,objects:[]});
  await store.putMedia('bootcamp_wb_'+room+'_orphan.txt','text/plain','YWJj');
  await store.putMedia('bootcamp_wb_'+other+'_file.txt','text/plain','YWJj');
  await store.insert(T.messages,{message_id:'a',classroom_id:room});
  await store.insert(T.messages,{message_id:'b',classroom_id:other});
  await store.purgeRoom(room);
  assert.equal(mock.data.get('classrooms').length,1);assert.equal(mock.data.get('boards').length,1);
  assert.equal(mock.data.get('messages').length,1);assert.equal(mock.data.get('attachments').length,1);
  assert.deepEqual(mock.data.get('board_scenes').map(x=>x._id),['other-scene']);
});

test('Mongo raised hands are idempotent, scoped and cleaned up with their classroom',async()=>{
  const mock=mockMongo(),store=makeMongoAdapter(mock);
  await store.setHand('r','s','Student',true);await store.setHand('r','s','Student',true);await store.setHand('other','s','Student',true);
  assert.equal(await store.count(T.hands,{classroom_id:'r'}),1);
  await store.setHand('r','s','',false);assert.equal(await store.count(T.hands,{classroom_id:'r'}),0);
  await store.setHand('r','s','Student',true);await store.purgeRoom('r');
  assert.equal(await store.count(T.hands,{classroom_id:'r'}),0);assert.equal(await store.count(T.hands,{classroom_id:'other'}),1);
});
