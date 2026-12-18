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
    setInterval:()=>1,clearInterval:()=>{},URL,URLSearchParams,location:{origin,hash},Whiteboard:class{},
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
  assert.equal(student.el('credential').value,'ABCDEFGHIJ_-');assert.equal(student.run('state.mode'),'student');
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
