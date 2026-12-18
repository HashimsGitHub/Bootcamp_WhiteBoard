'use strict';
const crypto = require('node:crypto');
const T = Object.freeze({rooms:'bootcamp_wb_classrooms',boards:'bootcamp_wb_boards',messages:'bootcamp_wb_messages'});
const COLLECTION = 'bootcamp_wb_scenes';
const COLUMNS = {
  [T.rooms]: ['id','title','join_code_hash','teacher_id','chat_enabled','created_at'],
  [T.boards]: ['id','classroom_id','title','scene_doc_id','revision','updated_at'],
  [T.messages]: ['sequence','message_id','classroom_id','sender_id','display_name','sender_role','kind','body','media_filename','attachment_name','attachment_content_type','created_at']
};
const MAX_SCENE = 800_000, MAX_FILE = 5*1024*1024;
class AppError extends Error { constructor(status,message){super(message);this.status=status;} }
const fail=(status,message)=>{throw new AppError(status,message)};
const id=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const uuid=v=>typeof v==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function string(v,max,label,required=true){
  if(typeof v!=='string'||v.length>max||(required&&!v.trim()))fail(400,'Invalid '+label+'.');
  return v.trim();
}
const safeEqual=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
const hmac=(secret,value)=>crypto.createHmac('sha256',secret).update(value).digest('base64url');
function checkedId(v){if(!uuid(v))fail(400,'Invalid identifier.');return v;}
function sceneValid(scene){
  if(!Array.isArray(scene)||scene.length>1500||Buffer.byteLength(JSON.stringify(scene))>MAX_SCENE)fail(413,'Board is too large. Export a backup or split it into several boards.');
  const num=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=1e6;
  for(const o of scene){
    if(!o||typeof o!=='object'||!uuid(o.id)||!['pen','rect','ellipse','arrow','text','sticky','image','code'].includes(o.type)||!num(o.x)||!num(o.y)||!num(o.w)||!num(o.h)||!/^#[0-9a-f]{6}$/i.test(o.color||'')||!num(o.stroke)||o.stroke<1||o.stroke>40)fail(400,'Invalid board object.');
    if(o.type==='pen'&&(!Array.isArray(o.points)||o.points.length>12000||o.points.some(p=>!Array.isArray(p)||p.length!==2||!p.every(num))))fail(400,'Invalid pen stroke.');
    if(['text','sticky','code'].includes(o.type)&&(typeof o.text!=='string'||o.text.length>10000))fail(400,'Invalid text object.');
    if(o.type==='image'&&(typeof o.src!=='string'||!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(o.src)))fail(400,'Invalid image.');
  }
  return scene;
}
function makeEasyDB(key, fetcher=fetch){
  if(!key)fail(503,'EasyDB API key is not configured.');
  async function request(path,method='POST',data){
    let resp;try{resp=await fetcher('https://easy-db.cloud/api/v1'+path,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(12000),redirect:'error'});}catch{fail(502,'Could not reach EasyDB. Check connectivity and security configuration.');}
    if(resp.status===429)fail(429,'EasyDB quota reached. Automatic refresh is paused.');
    if(!resp.ok)fail(502,'EasyDB returned HTTP '+resp.status+'. Check API key, table schema and Cloudflare settings.');
    let result;try{result=await resp.json()}catch{fail(502,'Unexpected EasyDB response.');}
    if(result?.success===false||result?.error)fail(502,'EasyDB rejected the operation.');
    return result;
  }
  return {
    async select(table,where={},options={}){const r=await request('/sql/select','POST',{table,columns:COLUMNS[table],where,limit:100,...options});if(!Array.isArray(r.rows))fail(502,'Invalid EasyDB row response.');return r.rows},
    async insert(table,row){return request('/sql/insert','POST',{table,rows:[row]})},
    async update(table,where,set){const r=await request('/sql/update','PUT',{table,where,set});if(typeof r.updated!=='number')fail(502,'EasyDB did not report updated rows.');return r.updated},
    async remove(table,where){return request('/sql/delete','DELETE',{table,where})},
    async getScene(docId){const r=await request('/find','POST',{collection:COLLECTION,id:docId});return r.documents?.[0]||r.document||null},
    async putScene(docId,data){const r=await request('/insert','POST',{collection:COLLECTION,id:docId,data});if(r.azureSynced===false)fail(502,'EasyDB durable backup failed. Board was not published.');return r},
    async removeScene(docId){return request('/delete','DELETE',{collection:COLLECTION,id:docId})},
    async putMedia(filename,contentType,base64){return request('/media/upload','POST',{fileName:filename,contentType,base64Content:base64})},
    async getMedia(filename){let r;try{r=await fetcher('https://easy-db.cloud/api/v1/media/download?filename='+encodeURIComponent(filename),{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(12000),redirect:'error'});}catch{fail(502,'Media download failed.')}if(!r.ok)fail(r.status===429?429:502,'Media download failed.');const bytes=Buffer.from(await r.arrayBuffer());if(bytes.length>MAX_FILE)fail(413,'File exceeds the application limit.');return bytes},
  };
}
// SWA's managed-function proxy can replace the standard Authorization header.
// Only accept the application's own session header; never trust platform-injected bearer credentials.
function sessionAuthorization(headers){
  const value=typeof headers?.get==='function'?headers.get('x-bootcamp-session'):headers?.['x-bootcamp-session'];
  return typeof value==='string'&&value.length<=8192&&value.length>0?'Bearer '+value:'';
}
function makeApp(db, config){
  const {secret,password}=config;
  if(typeof secret!=='string'||secret.length<32||typeof password!=='string'||password.length<12)fail(503,'Configure SESSION_SECRET (32+ characters) and TEACHER_PASSWORD (12+ characters).');
  const token=(principal)=>{const payload=Buffer.from(JSON.stringify({...principal,exp:Date.now()+12*3600_000})).toString('base64url');return payload+'.'+hmac(secret,payload)};
  const codeFor=roomId=>hmac(secret,'code:'+roomId).slice(0,12).toUpperCase();
  const codeHash=code=>hmac(secret,'join:'+code);
  function authenticate(auth){
    if(!auth?.startsWith('Bearer '))fail(401,'Please sign in.');
    const [payload,sig,...extra]=auth.slice(7).split('.');
    if(extra.length||!payload||!sig||!safeEqual(hmac(secret,payload),sig))fail(401,'Invalid session.');
    let user;try{user=JSON.parse(Buffer.from(payload,'base64url').toString())}catch{fail(401,'Invalid session.')}
    if(!user||user.exp<Date.now()||!['teacher','student'].includes(user.role))fail(401,'Session expired. Sign in again.');
    return user;
  }
  const teacher=u=>{if(u.role!=='teacher')fail(403,'Teacher access required.')};
  const roomView=(r,u)=>({id:r.id,title:r.title,chat_enabled:!!r.chat_enabled,...(u.role==='teacher'?{code:codeFor(r.id)}:{})});
  async function room(u,roomId){
    checkedId(roomId);if(u.role==='student'&&u.roomId!==roomId)fail(403,'You are not a member of this classroom.');
    const rows=await db.select(T.rooms,{id:roomId},{limit:1});if(!rows.length)fail(404,'Classroom not found.');return rows[0];
  }
  async function board(u,roomId,boardId){
    checkedId(boardId);await room(u,roomId);const rows=await db.select(T.boards,{id:boardId,classroom_id:roomId},{limit:1});if(!rows.length)fail(404,'Board not found.');return rows[0];
  }
  function viewBoard(b){return {id:b.id,title:b.title,revision:Number(b.revision),updated_at:b.updated_at}}
  async function loadScene(b){
    if(Number(b.revision)===0)return [];
    const s=await db.getScene(b.scene_doc_id);
    if(!s||s.board_id!==b.id||Number(s.revision)!==Number(b.revision))return null;
    return s.objects;
  }
  // Best-effort per-instance throttling; Azure WAF/rate limiting can be added for public use.
  const attempts=new Map();
  function rate(ip,action,limit,windowMs=60000){
    const now=Date.now(),k=ip+':'+action,previous=attempts.get(k);
    if(attempts.size>5000)for(const [key,v] of attempts)if(v.until<now)attempts.delete(key);
    if(attempts.size>10000)fail(429,'Too many requests. Try again later.');
    if(!previous||previous.until<now)attempts.set(k,{count:1,until:now+windowMs});
    else if(++previous.count>limit)fail(429,'Too many requests. Try again later.');
  }
  const pollCache=new Map();
  function invalidate(roomId){pollCache.delete(roomId)}
  async function pollData(roomId,r){
    const prev=pollCache.get(roomId);if(prev&&Date.now()-prev.time<5000)return prev.promise;
    if(pollCache.size>500)pollCache.clear();
    const promise=Promise.all([
      db.select(T.boards,{classroom_id:roomId},{orderBy:'updated_at',order:'desc',limit:100}),
      db.select(T.messages,{classroom_id:roomId},{orderBy:'sequence',order:'desc',limit:80})
    ]).then(([boards,msgs])=>({boards:boards.map(viewBoard),messages:msgs.reverse(),chat_enabled:!!r.chat_enabled}));
    pollCache.set(roomId,{time:Date.now(),promise});try{return await promise}catch(e){pollCache.delete(roomId);throw e}
  }
  return async function handle(action,body={},auth='',ip='unknown'){
    if(action==='health')return {ok:true};
    if(action==='login'){
      rate(ip,'login',8);if(typeof body.password!=='string'||!safeEqual(password,body.password))fail(401,'Incorrect teacher password.');
      const u={role:'teacher',sub:'teacher',name:string(body.name||'Teacher',60,'display name')};return {token:token(u),user:u};
    }
    if(action==='join'){
      rate(ip,'join',100);const code=string(body.code,30,'classroom code').toUpperCase();const name=string(body.name,60,'display name');
      const matches=await db.select(T.rooms,{join_code_hash:codeHash(code)},{limit:1});
      if(!matches.length)fail(404,'Classroom code not found.');
      const u={role:'student',sub:id(),name,roomId:matches[0].id};return {token:token(u),user:u,room:roomView(matches[0],u)};
    }
    const u=authenticate(auth);
    if(action==='classes'){
      if(u.role==='student')return {rooms:[roomView(await room(u,u.roomId),u)]};
      return {rooms:(await db.select(T.rooms,{}, {orderBy:'created_at',order:'desc',limit:100})).map(r=>roomView(r,u))};
    }
    if(action==='create'){
      teacher(u);rate(u.sub,'create',10);const roomId=id();
      const r={id:roomId,title:string(body.title,100,'classroom title'),join_code_hash:codeHash(codeFor(roomId)),teacher_id:u.sub,chat_enabled:1,created_at:now()};
      await db.insert(T.rooms,r);return {room:roomView(r,u)};
    }
    const roomId=checkedId(body.roomId);
    if(action==='poll'){
      const r=await room(u,roomId);const data=await pollData(roomId,r);return {room:roomView(r,u),...data,chat_enabled:!!r.chat_enabled};
    }
    if(action==='older'){
      await room(u,roomId);const before=Number(body.before);
      if(!Number.isSafeInteger(before)||before<1)fail(400,'Invalid chat cursor.');
      const rows=await db.select(T.messages,{classroom_id:roomId,sequence:{lt:before}},{orderBy:'sequence',order:'desc',limit:80});return {messages:rows.reverse()};
    }
    if(action==='create-board'){
      teacher(u);await room(u,roomId);const b={id:id(),classroom_id:roomId,title:string(body.title,100,'board title'),scene_doc_id:'pending',revision:0,updated_at:now()};
      await db.insert(T.boards,b);invalidate(roomId);return {board:viewBoard(b),objects:[]};
    }
    if(action==='board'){
      let b=await board(u,roomId,body.boardId);let objects=await loadScene(b);
      if(objects===null){b=await board(u,roomId,body.boardId);objects=await loadScene(b);}
      if(objects===null)fail(502,'Board scene is temporarily unavailable. Retry or restore your JSON backup.');
      return {board:viewBoard(b),objects};
    }
    if(action==='save'){
      teacher(u);const objects=sceneValid(body.objects);const b=await board(u,roomId,body.boardId);
      if(!Number.isSafeInteger(body.revision)||Number(b.revision)!==body.revision)fail(409,'Board has changed in another tab. Export your backup and reload before saving.');
      const revision=body.revision+1,docId=id(),updated_at=now();
      await db.putScene(docId,{board_id:b.id,revision,objects,updated_at});
      // Publish via a conditional SQL update, so competing saves cannot overwrite one another.
      const changed=await db.update(T.boards,{id:b.id,classroom_id:roomId,revision:body.revision},{revision,scene_doc_id:docId,updated_at});
      if(changed!==1){await db.removeScene(docId).catch(()=>{});fail(409,'Board changed while saving. Export your backup and reload.');}
      invalidate(roomId);
      // Old snapshot is no longer authoritative. If cleanup fails it is a harmless orphan.
      if(b.revision>0)await db.removeScene(b.scene_doc_id).catch(()=>{});
      return {board:viewBoard({...b,revision,updated_at})};
    }
    if(action==='settings'){
      teacher(u);await room(u,roomId);
      await db.update(T.rooms,{id:roomId},{chat_enabled:body.enabled===true?1:0});invalidate(roomId);return {ok:true};
    }
    if(action==='message'||action==='upload'){
      const r=await room(u,roomId);if(u.role==='student'&&!r.chat_enabled)fail(403,'Chat is currently teacher-only.');
      rate(u.sub,'message',30);
      const item={message_id:id(),classroom_id:roomId,sender_id:u.sub,display_name:u.name,sender_role:u.role,kind:body.kind==='code'?'code':'text',body:'',media_filename:null,attachment_name:null,attachment_content_type:null,created_at:now()};
      if(action==='upload'){
        teacher(u);const name=string(body.name,180,'file name');
        if(!/\.(pdf|txt|md|csv|json|ipynb|py|js|html|css|zip|png|jpe?g|webp|docx|pptx|xlsx)$/i.test(name))fail(400,'Unsupported file type.');
        const base64=body.base64;if(typeof base64!=='string'||base64.length>Math.ceil(MAX_FILE/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)||Buffer.from(base64,'base64').length>MAX_FILE)fail(413,'File must be 5 MB or smaller.');
        const filename='bootcamp_wb_'+roomId+'_'+item.message_id+'.'+name.split('.').pop().toLowerCase();
        await db.putMedia(filename,'application/octet-stream',base64);
        item.kind='file';item.body='Shared a file';item.media_filename=filename;item.attachment_name=name;item.attachment_content_type='application/octet-stream';
      }else{item.body=string(body.text,10000,'message');}
      await db.insert(T.messages,item);invalidate(roomId);return {ok:true};
    }
    if(action==='download'||action==='delete-message'){
      await room(u,roomId);checkedId(body.messageId);
      const [m]=await db.select(T.messages,{classroom_id:roomId,message_id:body.messageId},{limit:1});
      if(!m)fail(404,'Message not found.');
      if(action==='delete-message'){teacher(u);await db.remove(T.messages,{classroom_id:roomId,message_id:m.message_id});invalidate(roomId);return {ok:true};}
      if(m.kind!=='file'||!m.media_filename?.startsWith('bootcamp_wb_'+roomId+'_'))fail(404,'Attachment not found.');
      return {binary:await db.getMedia(m.media_filename),name:m.attachment_name};
    }
    fail(404,'Unknown operation.');
  }
}
module.exports={makeApp,makeEasyDB,AppError,T,COLLECTION,MAX_SCENE,MAX_FILE,sceneValid,sessionAuthorization};
