'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {makeApp,makeEasyDB,T}=require('../api/src/core');const {memoryDB}=require('./memory-db');
const PASSWORD='demo-test-password-123',SECRET='test-only-secret-long-enough-not-for-production';
const obj=()=>({id:randomUUID(),type:'rect',x:20,y:30,w:200,h:100,stroke:4,color:'#263650'});
test('teacher creates classroom, student joins, boards save with revision CAS, chat and isolated attachments',async()=>{
  const db=memoryDB(),h=makeApp(db,{password:PASSWORD,secret:SECRET});const req=(action,body,t)=>h(action,body,t?'Bearer '+t:'','test');
  await assert.rejects(req('login',{name:'Teacher',password:'wrong'}),e=>e.status===401);
  const {token:t}=await req('login',{name:'Teacher',password:PASSWORD});const {room:r}=await req('create',{title:'Day 1'},t);
  const {token:s,room:sr}=await req('join',{name:'Student',code:r.code});assert.equal(sr.code,undefined);
  const {room:r2}=await req('create',{title:'Other class'},t);await assert.rejects(req('poll',{roomId:r2.id},s),e=>e.status===403);
  await assert.rejects(req('create-board',{roomId:r.id,title:'Unauthorized'},s),e=>e.status===403);
  const {board:b}=await req('create-board',{roomId:r.id,title:'Intro'},t);assert.equal(b.revision,0);
  const objects=[obj()];let saved=await req('save',{roomId:r.id,boardId:b.id,objects,revision:0},t);assert.equal(saved.board.revision,1);
  await assert.rejects(req('save',{roomId:r.id,boardId:b.id,objects,revision:1},s),e=>e.status===403);
  await assert.rejects(req('save',{roomId:r.id,boardId:b.id,objects,revision:0},t),e=>e.status===409);
  const viewed=await req('board',{roomId:r.id,boardId:b.id},s);assert.deepEqual(viewed.objects,objects);
  await req('save',{roomId:r.id,boardId:b.id,objects:[...objects,obj()],revision:1},t);assert.equal(db.docs.size,1);
  await req('message',{roomId:r.id,text:'Hello class',kind:'text'},s);
  await req('upload',{roomId:r.id,name:'notes.txt',base64:Buffer.from('notes').toString('base64')},t);
  const data=await req('poll',{roomId:r.id},s);assert.equal(data.messages.length,2);assert.equal(data.boards[0].revision,2);
  const attachment=data.messages.find(x=>x.kind==='file');const f=await req('download',{roomId:r.id,messageId:attachment.message_id},s);assert.equal(f.binary.toString(),'notes');
  await assert.rejects(req('delete-message',{roomId:r.id,messageId:attachment.message_id},s),e=>e.status===403);
  await req('settings',{roomId:r.id,enabled:false},t);await assert.rejects(req('message',{roomId:r.id,text:'Not now'},s),e=>e.status===403);
  await req('message',{roomId:r.id,text:'Teacher can post'},t);assert.equal((await req('poll',{roomId:r.id},t)).messages.length,3);
  await req('delete-message',{roomId:r.id,messageId:attachment.message_id},t);await assert.rejects(req('download',{roomId:r.id,messageId:attachment.message_id},s),e=>e.status===404);
});
test('adapter uses documented endpoints and dedicated storage; rejects quota and durable-sync failure',async()=>{
  const calls=[];const mock=async(url,opts)=>{calls.push({url,opts});const path=url.split('/api/v1')[1];return new Response(JSON.stringify(path==='/sql/select'?{success:true,rows:[{id:'x'}]}:path==='/sql/update'?{success:true,updated:1}:path==='/find'?{success:true,documents:[{objects:[]}]}:{success:true,azureSynced:true}),{status:200,headers:{'Content-Type':'application/json'}})};
  const db=makeEasyDB('test-key',mock);await db.select(T.rooms,{id:'x'});await db.update(T.boards,{id:'x',revision:1},{revision:2});await db.putScene('x',{objects:[]});await db.getScene('x');
  assert.equal(JSON.parse(calls[0].opts.body).table,T.rooms);assert.ok(JSON.parse(calls[0].opts.body).columns.includes('join_code_hash'));assert.equal(JSON.parse(calls[2].opts.body).collection,'bootcamp_wb_scenes');
  assert.equal(calls[0].opts.headers.Authorization,'Bearer test-key');
  const quota=makeEasyDB('test-key',async()=>new Response('{}',{status:429}));await assert.rejects(quota.select(T.rooms),e=>e.status===429);
  const durability=makeEasyDB('test-key',async()=>new Response('{"success":true,"azureSynced":false}',{status:200}));await assert.rejects(durability.putScene('x',{}),e=>e.status===502);
});

 test('SWA session header ignores platform Authorization and uses only app session',async()=>{
 const {sessionAuthorization}=require('../api/src/core');
 const db=memoryDB(),h=makeApp(db,{password:PASSWORD,secret:SECRET});
 const {token}=await h('login',{name:'Teacher',password:PASSWORD},'','test');
 const headers=new Headers({'authorization':'Bearer azure-platform-token','x-bootcamp-session':token});
 assert.equal(sessionAuthorization(headers),'Bearer '+token);
 assert.deepEqual(await h('classes',{},sessionAuthorization(headers)),{rooms:[]});
 const noToken=new Headers({'authorization':'Bearer azure-platform-token'});
 assert.equal(sessionAuthorization(noToken),'');
 await assert.rejects(h('classes',{},sessionAuthorization(noToken)),e=>e.status===401&&e.message==='Please sign in.');
 await assert.rejects(h('classes',{},sessionAuthorization(new Headers({'x-bootcamp-session':'fake'}))),e=>e.status===401&&e.message==='Invalid session.');
 });
