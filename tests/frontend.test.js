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
      value:'',hidden:false,open:false,classList:{toggle(){}},addEventListener(type,fn){this[type+'Listener']=fn},
      showModal(){this.open=true},close(){this.open=false;const fn=this.closeListener;delete this.closeListener;fn?.()},
      focus(){},select(){this.selected=true;},getContext(){return {fillRect(){}}},
    });
    return elements.get(id);
  };
  const ctx=vm.createContext({
    URL,URLSearchParams,location:{origin,hash},Whiteboard:class{},
    document:{getElementById:el,querySelector:()=>[...elements.values()].find(e=>e.open),querySelectorAll:()=>[],addEventListener(){}},
    window:{addEventListener(){}},sessionStorage:{getItem:()=>null},navigator:{clipboard:{writeText:async value=>{ctx.copied=value}}},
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
