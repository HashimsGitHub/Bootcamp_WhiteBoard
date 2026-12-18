'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {makeApp,T}=require('../api/src/core');const {memoryDB}=require('./memory-db');
const PASSWORD='demo-test-password-123',SECRET='test-only-secret-long-enough-not-for-production';
const obj=()=>({id:randomUUID(),type:'rect',x:20,y:30,w:200,h:100,stroke:4,color:'#263650'});
async function approvedTeacher(call,name,password=PASSWORD){
  const result=await call('register',{name,password});assert.equal(result.status,'pending');assert.equal(result.token,undefined);
  const {token:admin}=await call('admin-login',{password:PASSWORD});
  const {teachers}=await call('admin-overview',{},admin);
  const t=teachers.find(x=>x.name===name);await call('admin-approve-teacher',{teacherId:t.id},admin);
  return call('login',{name,password});
}
test('teacher creates classroom, student joins, boards save with revision CAS, chat and isolated attachments',async()=>{
  const db=memoryDB(),h=makeApp(db,{adminPassword:PASSWORD,secret:SECRET});const req=(action,body,t)=>h(action,body,t?'Bearer '+t:'','test');
  await approvedTeacher(req,'Teacher');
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
 test('SWA session header ignores platform Authorization and uses only app session',async()=>{
 const {sessionAuthorization}=require('../api/src/core');
 const db=memoryDB(),h=makeApp(db,{adminPassword:PASSWORD,secret:SECRET});
 const {token}=await approvedTeacher((op,body,t)=>h(op,body,t?'Bearer '+t:'','test'),'Teacher');
 const headers=new Headers({'authorization':'Bearer azure-platform-token','x-bootcamp-session':token});
 assert.equal(sessionAuthorization(headers),'Bearer '+token);
 assert.deepEqual(await h('classes',{},sessionAuthorization(headers)),{rooms:[]});
 const noToken=new Headers({'authorization':'Bearer azure-platform-token'});
 assert.equal(sessionAuthorization(noToken),'');
 await assert.rejects(h('classes',{},sessionAuthorization(noToken)),e=>e.status===401&&e.message==='Please sign in.');
 await assert.rejects(h('classes',{},sessionAuthorization(new Headers({'x-bootcamp-session':'fake'}))),e=>e.status===401&&e.message==='Invalid session.');
 });

test('individual teacher registration, ownership isolation and administrator account lifecycle',async()=>{
  const db=memoryDB(),h=makeApp(db,{adminPassword:PASSWORD,secret:SECRET}),call=(op,body,t)=>h(op,body,t?'Bearer '+t:'','accounts-test');
  const legacy={id:randomUUID(),teacher_id:'teacher',title:'Legacy lesson',created_at:new Date().toISOString(),chat_enabled:1};
  await db.insert(T.rooms,legacy);
  const alice=await approvedTeacher(call,'Alice Teacher');
  const bob=await approvedTeacher(call,'Bob Teacher');
  assert.notEqual(alice.user.sub,bob.user.sub);
  await assert.rejects(call('register',{name:'  ALICE TEACHER ',password:PASSWORD}),e=>e.status===409);
  await assert.rejects(call('register',{name:'Administrator',password:PASSWORD}),e=>e.status===400);
  await assert.rejects(call('register',{name:'Weak name',password:'short'}),e=>e.status===400);
  assert.ok(db.tables[T.teachers].every(t=>t.password_hash!==PASSWORD&&t.salt&&t.session_version));
  assert.notEqual(db.tables[T.teachers][0].password_hash,db.tables[T.teachers][1].password_hash);
  assert.equal((await call('classes',{},alice.token)).rooms.length,0);
  const {room:r}=await call('create',{title:'Alice only'},alice.token);
  const {board:b}=await call('create-board',{roomId:r.id,title:'Lesson'},alice.token);
  await call('save',{roomId:r.id,boardId:b.id,revision:0,objects:[obj()]},alice.token);
  assert.equal((await call('classes',{},bob.token)).rooms.length,0);
  for(const [op,body] of [['poll',{roomId:r.id}],['board',{roomId:r.id,boardId:b.id}],['save',{roomId:r.id,boardId:b.id,revision:1,objects:[]}],['message',{roomId:r.id,text:'Forbidden'}],['create-board',{roomId:r.id,title:'Forbidden'}]])
    await assert.rejects(call(op,body,bob.token),e=>e.status===403);
  const {token:s}=await call('join',{name:'Student',code:r.code});
  await assert.rejects(call('admin-overview',{},s),e=>e.status===403);
  await assert.rejects(call('admin-overview',{},alice.token),e=>e.status===403);
  await assert.rejects(call('admin-login',{password:'wrong'}),e=>e.status===401);
  const {token:a}=await call('admin-login',{password:PASSWORD});
  const overview=await call('admin-overview',{},a);assert.equal(overview.teachers.length,2);assert.equal(overview.rooms.length,2);
  assert.ok(overview.teachers.every(t=>!('password_hash'in t)&&!('salt'in t)&&!('session_version'in t)));
  await call('admin-assign-class',{roomId:legacy.id,teacherId:bob.user.sub},a);
  assert.equal((await call('classes',{},bob.token)).rooms[0].id,legacy.id);
  await call('admin-assign-class',{roomId:r.id,teacherId:bob.user.sub},a);
  await assert.rejects(call('poll',{roomId:r.id},alice.token),e=>e.status===403);
  assert.equal((await call('board',{roomId:r.id,boardId:b.id},bob.token)).objects.length,1);
  assert.equal((await call('board',{roomId:r.id,boardId:b.id},s)).objects.length,1);
  await call('admin-teacher-status',{teacherId:bob.user.sub,active:false},a);
  await assert.rejects(call('classes',{},bob.token),e=>e.status===401);
  await assert.rejects(call('login',{name:'Bob Teacher',password:PASSWORD}),e=>e.status===403);
  await call('admin-teacher-status',{teacherId:bob.user.sub,active:true},a);
  await call('admin-reset-password',{teacherId:bob.user.sub,password:'Brand-new-password-456'},a);
  await assert.rejects(call('login',{name:'Bob Teacher',password:PASSWORD}),e=>e.status===401);
  const fresh=await call('login',{name:'bob teacher',password:'Brand-new-password-456'});
  assert.equal((await call('classes',{},fresh.token)).rooms.length,2);
  await assert.rejects(call('admin-delete-teacher',{teacherId:bob.user.sub},a),e=>e.status===409);
  await call('upload',{roomId:r.id,name:'lesson.txt',base64:Buffer.from('notes').toString('base64')},fresh.token);
  await call('message',{roomId:r.id,text:'Hello'},s);
  await call('admin-delete-board',{roomId:r.id,boardId:b.id},a);assert.equal(db.docs.size,0);
  await call('admin-delete-class',{roomId:r.id},a);assert.equal(db.media.size,0);assert.equal(db.tables[T.messages].length,0);
  await assert.rejects(call('join',{name:'Student',code:r.code}),e=>e.status===404);
  await assert.rejects(call('poll',{roomId:r.id},s),e=>e.status===404);
  assert.equal(db.tables[T.rooms].length,1);
  await call('admin-delete-class',{roomId:legacy.id},a);await call('admin-delete-teacher',{teacherId:bob.user.sub},a);
  await assert.rejects(call('classes',{},fresh.token),e=>e.status===401);
  assert.equal(db.tables[T.teachers].length,1);
});

test('teacher registration works even before administrator password is configured',async()=>{
  const h=makeApp(memoryDB(),{secret:SECRET});
  await assert.rejects(h('admin-login',{password:PASSWORD}),e=>e.status===503);
  const t=await h('register',{name:'New teacher',password:PASSWORD});
  assert.equal(t.status,'pending');assert.equal(t.token,undefined);
});


test('pending and rejected applications cannot authenticate, assign classes or bypass approval',async()=>{
  const db=memoryDB(),h=makeApp(db,{adminPassword:PASSWORD,secret:SECRET}),call=(op,body,t)=>h(op,body,t?'Bearer '+t:'','approval-test');
  const signup=await call('register',{name:'Applicant One',password:PASSWORD});assert.equal(signup.status,'pending');assert.equal(signup.token,undefined);
  const {token:a}=await call('admin-login',{password:PASSWORD});
  const pending=(await call('admin-overview',{},a)).teachers[0];assert.equal(pending.approval_status,'pending');assert.equal(pending.active,false);
  assert.equal((await call('admin-pending',{},a)).pendingCount,1);
  await assert.rejects(call('admin-pending',{}),e=>e.status===401);
  await assert.rejects(call('login',{name:'Applicant One',password:PASSWORD}),e=>e.status===403&&/awaiting/.test(e.message));
  await assert.rejects(call('login',{name:'Applicant One',password:'wrong'}),e=>e.status===401);
  await assert.rejects(call('admin-teacher-status',{teacherId:pending.id,active:true},a),e=>e.status===409);
  const legacy={id:randomUUID(),teacher_id:'teacher',title:'Legacy',created_at:new Date().toISOString()};await db.insert(T.rooms,legacy);
  await assert.rejects(call('admin-assign-class',{roomId:legacy.id,teacherId:pending.id},a),e=>e.status===400);
  await call('admin-reject-teacher',{teacherId:pending.id},a);
  assert.equal((await call('admin-pending',{},a)).pendingCount,0);
  await assert.rejects(call('login',{name:'Applicant One',password:PASSWORD}),e=>e.status===403);
  await call('admin-approve-teacher',{teacherId:pending.id},a);
  const teacher=await call('login',{name:'Applicant One',password:PASSWORD});
  assert.equal(teacher.user.role,'teacher');await call('create',{title:'Approved classroom'},teacher.token);
  await assert.rejects(call('admin-reject-teacher',{teacherId:pending.id},a),e=>e.status===409);
  await assert.rejects(call('admin-pending',{},teacher.token),e=>e.status===403);
  // An existing signed session is still denied if the account loses explicit approval.
  await db.update(T.teachers,{id:pending.id},{approval_status:'pending'});
  await assert.rejects(call('classes',{},teacher.token),e=>e.status===401);
});


test('cross-instance polling reads fresh revisions and hand raises are scoped to a classroom',async()=>{
  const db=memoryDB(),config={adminPassword:PASSWORD,secret:SECRET},a=makeApp(db,config),b=makeApp(db,config);
  const req=(op,body,t)=>a(op,body,t?'Bearer '+t:'','live-test'),other=(op,body,t)=>b(op,body,t?'Bearer '+t:'','live-test');
  const {token:t}=await approvedTeacher(req,'Live teacher');
  const {room:r}=await req('create',{title:'Lesson'},t),{room:r2}=await req('create',{title:'Other'},t);
  const {token:s}=await req('join',{name:'Student One',code:r.code}),{token:s2}=await req('join',{name:'Student Two',code:r2.code});
  const {board:first}=await req('create-board',{roomId:r.id,title:'First'},t);
  const {board:second}=await req('create-board',{roomId:r.id,title:'Second'},t);
  await req('present-board',{roomId:r.id,boardId:first.id},t);
  const before=await other('poll',{roomId:r.id},s);assert.equal(before.room.active_board_id,first.id);
  assert.equal(before.boards.find(x=>x.id===first.id).revision,0);
  await req('save',{roomId:r.id,boardId:first.id,revision:0,objects:[obj()]},t);
  const after=await other('poll',{roomId:r.id},s);assert.equal(after.boards.find(x=>x.id===first.id).revision,1);
  await req('present-board',{roomId:r.id,boardId:second.id},t);
  assert.equal((await other('poll',{roomId:r.id},s)).room.active_board_id,second.id);
  await assert.rejects(req('present-board',{roomId:r.id,boardId:first.id},s),e=>e.status===403);
  await req('settings',{roomId:r.id,enabled:false},t);
  await req('hand',{roomId:r.id,raised:true},s);await req('hand',{roomId:r.id,raised:true},s);
  const teacherPoll=await other('poll',{roomId:r.id},t);assert.equal(teacherPoll.hands.length,1);assert.equal(teacherPoll.hands[0].name,'Student One');
  assert.equal((await other('poll',{roomId:r.id},s)).handRaised,true);assert.equal((await other('poll',{roomId:r2.id},s2)).handRaised,false);
  await assert.rejects(req('hand',{roomId:r.id,raised:true},s2),e=>e.status===403);
  await assert.rejects(req('dismiss-hand',{roomId:r.id,studentId:teacherPoll.hands[0].student_id},s),e=>e.status===403);
  await req('dismiss-hand',{roomId:r.id,studentId:teacherPoll.hands[0].student_id},t);
  assert.equal((await other('poll',{roomId:r.id},s)).handRaised,false);
  await req('hand',{roomId:r.id,raised:true},s);await req('hand',{roomId:r.id,raised:false},s);assert.equal((await other('poll',{roomId:r.id},t)).hands.length,0);
  await req('hand',{roomId:r.id,raised:true},s);
  const {token:admin}=await req('admin-login',{password:PASSWORD});
  await req('admin-delete-class',{roomId:r.id},admin);assert.equal(db.tables[T.hands].length,0);
});


test('student polling includes only the changed, authorized board snapshot and shares immutable reads',async()=>{
  const db=memoryDB(),config={adminPassword:PASSWORD,secret:SECRET},app=makeApp(db,config);
  const call=(op,body,t)=>app(op,body,t?'Bearer '+t:'','fast-sync-test');
  let sceneReads=0;const readScene=db.getScene;db.getScene=async id=>{sceneReads++;return readScene(id)};
  const {token:t}=await approvedTeacher(call,'Fast sync teacher');
  const {room:r}=await call('create',{title:'Live lesson'},t);
  const {token:s}=await call('join',{name:'Student 1',code:r.code}),{token:s2}=await call('join',{name:'Student 2',code:r.code});
  const {board:b}=await call('create-board',{roomId:r.id,title:'Board'},t);
  const drawing=[obj()];await call('save',{roomId:r.id,boardId:b.id,revision:0,objects:drawing},t);
  const body={roomId:r.id,includeScene:true,followTeacher:true,knownBoardId:b.id,knownRevision:0};
  const first=await call('poll',body,s);assert.deepEqual(first.snapshot.objects,drawing);assert.equal(first.snapshot.board.revision,1);
  const next=await call('poll',body,s2);assert.deepEqual(next.snapshot.objects,drawing);assert.equal(sceneReads,1);
  const unchanged=await call('poll',{...body,knownRevision:1},s);assert.equal(unchanged.snapshot,undefined);assert.equal(sceneReads,1);
  await call('save',{roomId:r.id,boardId:b.id,revision:1,objects:[]},t);
  const cleared=await call('poll',{...body,knownRevision:1},s);assert.deepEqual(cleared.snapshot.objects,[]);assert.equal(cleared.snapshot.board.revision,2);
  const {room:other}=await call('create',{title:'Different class'},t);
  const {board:foreign}=await call('create-board',{roomId:other.id,title:'Private board'},t);
  const result=await call('poll',{...body,followTeacher:false,knownBoardId:foreign.id,knownRevision:0},s);
  assert.equal(result.snapshot.board.id,b.id);assert.notEqual(result.snapshot.board.id,foreign.id);
});
