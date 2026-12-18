'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../web');
const app=fs.readFileSync(path.join(root,'app.js'),'utf8');
const qr=fs.readFileSync(path.join(root,'qr.js'),'utf8');

function frontend(origin='https://whiteboard.example',hash=''){
  const elements=new Map();
  const el=id=>{
    if(!elements.has(id))elements.set(id,{
      value:'',hidden:false,open:false,childNodes:[],append(...nodes){this.childNodes.push(...nodes)},replaceChildren(...nodes){this.childNodes=nodes},setAttribute(){},removeAttribute(){},classList:{toggle(){}},addEventListener(type,fn){this[type+'Listener']=fn},
      showModal(){this.open=true},close(){this.open=false;const fn=this.closeListener;delete this.closeListener;fn?.()},
      focus(){},select(){this.selected=true;},getContext(){return {fillRect(){}}},
    });
    return elements.get(id);
  };
  const ctx=vm.createContext({
    setTimeout:(fn,ms)=>{const timer={fn,ms};return timer},clearTimeout:()=>{},setInterval:()=>1,clearInterval:()=>{},URL,URLSearchParams,location:{origin,hash},Whiteboard:class{constructor(){this.objects=[];this.fitCount=0}setObjects(objects){this.objects=objects}fit(){this.fitCount++}clone(){return this.objects}setTool(){}},
    Option:class{constructor(text,value){this.textContent=text;this.value=value}},document:{createElement:()=>({childNodes:[],append(...nodes){this.childNodes.push(...nodes)}}),getElementById:el,querySelector:()=>[...elements.values()].find(e=>e.open),querySelectorAll:()=>[],addEventListener(){}},
    window:{addEventListener(){}},sessionStorage:{getItem:()=>null,removeItem(){},setItem(){throw Error('unexpected session creation')}},navigator:{clipboard:{writeText:async value=>{ctx.copied=value}}},
  });
  vm.runInContext(qr,ctx);vm.runInContext(app,ctx);
  return {el,ctx,run:code=>vm.runInContext(code,ctx)};
}

test('themed dialog accepts text, cancels and confirms',async()=>{
  const {el,run}=frontend();
  const result=run("askDialog({title:'Create classroom',label:'Name',value:'AI Bootcamp',submit:'Create'})");
  assert.equal(el('actionDialog').open,true);assert.equal(el('actionInput').selected,true);
  el('actionInput').value='  My class  ';el('actionForm').onsubmit({preventDefault(){}});
  assert.equal(await result,'My class');
  const cancel=run("askDialog({title:'Clear',message:'Are you sure?',danger:true})");
  el('actionCancel').onclick();assert.equal(await cancel,null);
  const confirm=run("askDialog({title:'Clear',message:'Are you sure?',danger:true})");
  el('actionForm').onsubmit({preventDefault(){}});assert.equal(await confirm,true);
});

test('QR invite uses current domain and pre-fills student code',async()=>{
  const {el,ctx,run}=frontend('https://class.example.com');
  run("state.user={role:'teacher'};state.room={code:'ABCDEFGHIJ_-'}");
  await run('showInvite()');
  assert.equal(el('inviteDialog').open,true);assert.equal(el('inviteCode').value,'ABCDEFGHIJ_-');
  assert.equal(el('inviteQrError').hidden,true);assert.ok(el('inviteQr').width>0);
  await el('copyInviteLink').onclick();assert.equal(ctx.copied,'https://class.example.com/#join=ABCDEFGHIJ_-');
  await el('copyInviteCode').onclick();assert.equal(ctx.copied,'ABCDEFGHIJ_-');
  const student=frontend('https://class.example.com','#join=ABCDEFGHIJ_-');
  assert.equal(student.el('credential').value,'ABCDEFGHIJ_-');assert.equal(student.run('state.mode'),'student');assert.equal(student.el('teacherTab').hidden,true);assert.equal(student.el('adminTab').hidden,true);assert.equal(student.el('loginDemo').hidden,true);student.run("showMode('teacher')");assert.equal(student.run('state.mode'),'student');
  const invalid=frontend('https://class.example.com','#join=abc');
  assert.equal(invalid.el('credential').value,'');
});
test('login switches between student, registered teacher and administrator',()=>{
  const {el,run}=frontend();
  run("showMode('teacher')");assert.equal(el('name').required,true);assert.equal(el('registerToggle').hidden,false);
  el('registerToggle').onclick();assert.equal(run('state.mode'),'register');assert.equal(el('credential').minLength,12);
  run("showMode('admin')");assert.equal(el('name').hidden,true);assert.equal(el('name').required,false);assert.equal(el('registerToggle').hidden,true);
  run("showMode('student')");assert.equal(el('name').hidden,false);assert.equal(el('credential').type,'text');
});

test('administrator overview renders users, legacy classrooms and selected classroom boards',async()=>{
  const {el,ctx,run}=frontend();
  ctx.fetch=async path=>({ok:true,json:async()=>path.endsWith('admin-overview')?{teachers:[{id:'t',name:'Teacher A',active:true,approval_status:'approved'}],rooms:[{id:'r',title:'Legacy classroom',teacher_id:'teacher'}]}:{boards:[{id:'b',title:'Lesson 1',revision:2}]}});
  run("state.user={role:'admin'};state.token='test-token'");
  await run('enter()');assert.equal(el('adminPanel').hidden,false);assert.equal(el('workspace').hidden,true);
  assert.equal(el('adminTeachers').childNodes.length,1);assert.equal(el('adminRooms').childNodes.length,1);
  await run("selectAdminRoom('r')");assert.equal(el('adminRoomDetail').hidden,false);assert.equal(el('adminRoomTitle').textContent,'Legacy classroom');assert.equal(el('adminBoards').childNodes.length,1);
});

test('teacher registration displays approval feedback without storing a session',async()=>{
  const {el,ctx,run}=frontend();
  ctx.fetch=async()=>({ok:true,json:async()=>({status:'pending',message:'Awaiting administrator approval.'})});
  run("showMode('register')");el('name').value='Applicant';el('credential').value='example-password';
  await el('loginForm').onsubmit({preventDefault(){}});
  assert.equal(run('state.mode'),'teacher');assert.equal(run('state.token'),'');assert.equal(el('loginNotice').hidden,false);assert.match(el('loginNotice').textContent,/approval/);
});

test('pending approval notification and list provide explicit approve/reject actions',async()=>{
  const {el,ctx,run}=frontend();
  ctx.fetch=async()=>({ok:true,json:async()=>({teachers:[{id:'p',name:'Applicant',approval_status:'pending',active:false},{id:'a',name:'Teacher',approval_status:'approved',active:true}],rooms:[],pendingCount:1})});
  run("state.user={role:'admin'};state.token='test-token'");await run('enter()');
  assert.equal(el('pendingCount').textContent,1);
  await el('pendingApprovals').onclick();
  assert.equal(el('teacherListTitle').textContent,'Pending teachers');assert.equal(el('adminTeachers').childNodes.length,1);
  const buttons=el('adminTeachers').childNodes[0].childNodes[1].childNodes;
  assert.deepEqual(buttons.map(b=>b.textContent),['Approve','Reject']);
});


test('students refresh the active board revision and follow the teacher changing boards',async()=>{
  const {el,ctx,run}=frontend();
  let active='b1',revision=1,objects=[{type:'pen',id:'one'}],boards=[{id:'b1',title:'Lesson 1',revision}];
  ctx.fetch=async(path,opts)=>({ok:true,json:async()=>path.endsWith('/poll')?{room:{id:'r',title:'Class',active_board_id:active},boards,messages:[],chat_enabled:true,handRaised:false}:{board:boards.find(b=>b.id===JSON.parse(opts.body).boardId),objects}});
  run("state.user={role:'student',sub:'s'};state.room={id:'r'};state.current={id:'b1',revision:0};state.revision=0");
  await run('refresh()');assert.equal(run('state.revision'),1);assert.equal(run('board.objects[0].id'),'one');
  revision=2;boards=[{id:'b1',title:'Lesson 1',revision}];objects=[{type:'pen',id:'two'}];
  await run('refresh()');assert.equal(run('state.revision'),2);assert.equal(run('board.objects[0].id'),'two');
  active='b2';boards.push({id:'b2',title:'Lesson 2',revision:1});objects=[{type:'pen',id:'three'}];
  await run('refresh()');assert.equal(run('state.current.id'),'b2');assert.equal(run('board.objects[0].id'),'three');assert.ok(run('board.fitCount')>=3);
  run('state.followTeacher=false');active='b1';await run('refresh()');assert.equal(run('state.current.id'),'b2');
});
test('autosave timer is not postponed by repeated drawing actions',()=>{
  const {run}=frontend();run("state.user={role:'teacher'};state.room={id:'r'};state.current={id:'b'};state.demo=true;markDirty()");
  const first=run('state.saveTimer');assert.equal(first.ms,300);run('markDirty();markDirty()');assert.equal(run('state.saveTimer'),first);
});
test('hand notifications show named students and student button toggles',async()=>{
  const {el,ctx,run}=frontend();
  run("state.user={role:'teacher'};state.room={id:'r'};state.hands=[{student_id:'s',name:'Student A'}];renderHands()");
  assert.equal(el('handNotice').hidden,false);assert.equal(el('handCount').textContent,'1 raised hand');assert.equal(el('handList').childNodes[0].childNodes[0].textContent,'Student A');
  run("state.user={role:'student'};state.hands=[];renderHands()");
  ctx.fetch=async(p,opts)=>({ok:true,json:async()=>({raised:JSON.parse(opts.body).raised})});
  await el('raiseHand').onclick();assert.equal(el('raiseHand').textContent,'✋ Lower hand');
  await el('raiseHand').onclick();assert.equal(el('raiseHand').textContent,'✋ Raise hand');
});
test('chat Enter sends, Shift+Enter and composing Enter do not submit',()=>{
  const {el}=frontend();let sends=0,prevented=0;
  el('messageForm').requestSubmit=()=>sends++;
  const event={key:'Enter',preventDefault(){prevented++}};
  el('message').keydownListener(event);assert.equal(sends,1);assert.equal(prevented,1);
  el('message').keydownListener({...event,shiftKey:true});el('message').keydownListener({...event,isComposing:true});
  assert.equal(sends,1);assert.equal(prevented,1);
  el('message').keydownListener({...event,repeat:true});assert.equal(sends,1);assert.equal(prevented,2);
});


test('student poll accepts updated scene directly, without a second board request',async()=>{
  const {ctx,run}=frontend();
  const requests=[];let revision=1;
  ctx.fetch=async(path,opts)=>{
    requests.push(path);assert.ok(path.endsWith('/poll'));
    const body=JSON.parse(opts.body);assert.equal(body.includeScene,true);assert.equal(body.followTeacher,true);
    const meta={id:'b',title:'Live',revision};
    return {ok:true,json:async()=>({room:{id:'r',title:'Class',active_board_id:'b'},boards:[meta],messages:[],chat_enabled:true,handRaised:false,
      ...(body.knownRevision!==revision?{snapshot:{board:meta,objects:[{id:'stroke-'+revision}]}}:{})})};
  };
  run("state.user={role:'student',sub:'s'};state.room={id:'r'};state.current={id:'b',revision:0};state.revision=0");
  await run('refresh()');assert.equal(run('board.objects[0].id'),'stroke-1');
  revision=2;await run('refresh()');assert.equal(run('board.objects[0].id'),'stroke-2');
  await run('refresh()');assert.equal(requests.length,3);assert.equal(run('state.revision'),2);
  assert.equal(run('pollDelay()'),1200);
});
