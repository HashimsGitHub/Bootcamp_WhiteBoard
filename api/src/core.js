'use strict';
const crypto = require('node:crypto');
const T = Object.freeze({rooms:'classrooms',boards:'boards',messages:'messages',teachers:'teachers',hands:'hand_raises'});
const COLLECTION = 'board_scenes';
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
// SWA's managed-function proxy can replace the standard Authorization header.
// Only accept the application's own session header; never trust platform-injected bearer credentials.
function sessionAuthorization(headers){
  const value=typeof headers?.get==='function'?headers.get('x-bootcamp-session'):headers?.['x-bootcamp-session'];
  return typeof value==='string'&&value.length<=8192&&value.length>0?'Bearer '+value:'';
}
const scrypt=(password,salt)=>new Promise((resolve,reject)=>crypto.scrypt(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024},(e,key)=>e?reject(e):resolve(key.toString('hex'))));
function teacherName(value){const name=string(value,60,'teacher name').normalize('NFKC').trim();if(name.length<3||name.length>60||/[\p{Cc}\p{Cf}]/u.test(name))fail(400,'Teacher name must be 3–60 characters.');return {name,name_key:name.toLowerCase()};}
function newPassword(value){if(typeof value!=='string'||value.length<12||value.length>160||!value.trim())fail(400,'Password must be 12–160 characters.');return value}
async function credentials(password){const salt=crypto.randomBytes(16).toString('hex');return {salt,password_hash:await scrypt(newPassword(password),salt),session_version:id()}}
// A record without an explicit approval is not an approved account.
const approvalState=t=>t.approval_status===undefined?'pending':t.approval_status;
const approved=t=>approvalState(t)==='approved';
const teacherView=t=>({id:t.id,name:t.name,active:t.active===true&&approved(t),approval_status:approvalState(t),created_at:t.created_at});
function makeApp(db, config){
  const {secret,adminPassword}=config;
  if(typeof secret!=='string'||secret.length<32)fail(503,'Configure SESSION_SECRET (32+ characters).');
  const adminEnabled=typeof adminPassword==='string'&&adminPassword.length>=12;
  const adminVersion=adminEnabled?hmac(secret,'admin:'+adminPassword):'';
  const token=(principal)=>{const payload=Buffer.from(JSON.stringify({...principal,exp:Date.now()+12*3600_000})).toString('base64url');return payload+'.'+hmac(secret,payload)};
  const codeFor=roomId=>hmac(secret,'code:'+roomId).slice(0,12).toUpperCase();
  const codeHash=code=>hmac(secret,'join:'+code);
  async function authenticate(auth){
    if(!auth?.startsWith('Bearer '))fail(401,'Please sign in.');
    const [payload,sig,...extra]=auth.slice(7).split('.');
    if(extra.length||!payload||!sig||!safeEqual(hmac(secret,payload),sig))fail(401,'Invalid session.');
    let user;try{user=JSON.parse(Buffer.from(payload,'base64url').toString())}catch{fail(401,'Invalid session.')}
    if(!user||user.exp<Date.now()||!['teacher','student','admin'].includes(user.role))fail(401,'Session expired. Sign in again.');
    if(user.role==='teacher'){
      if(!uuid(user.sub))fail(401,'Register an individual teacher account and sign in again.');
      const [t]=await db.select(T.teachers,{id:user.sub},{limit:1});
      if(!t||!t.active||!approved(t)||t.session_version!==user.version)fail(401,'Teacher session expired or account disabled.');
      user.name=t.name;
    }
    if(user.role==='admin'&&(!adminEnabled||user.version!==adminVersion))fail(401,'Administrator session expired.');
    return user;
  }
  const teacher=u=>{if(u.role!=='teacher')fail(403,'Teacher access required.')};
  const admin=u=>{if(u.role!=='admin')fail(403,'Administrator access required.')};
  const roomView=(r,u)=>({id:r.id,title:r.title,chat_enabled:!!r.chat_enabled,active_board_id:r.active_board_id||null,...(u.role==='teacher'?{code:codeFor(r.id)}:{})});
  async function room(u,roomId){
    checkedId(roomId);if(u.role==='student'&&u.roomId!==roomId)fail(403,'You are not a member of this classroom.');
    const rows=await db.select(T.rooms,{id:roomId},{limit:1});if(!rows.length||rows[0].deleting)fail(404,'Classroom not found.');if(u.role==='teacher'&&rows[0].teacher_id!==u.sub)fail(403,'You do not own this classroom.');return rows[0];
  }
  async function board(u,roomId,boardId){
    checkedId(boardId);await room(u,roomId);const rows=await db.select(T.boards,{id:boardId,classroom_id:roomId},{limit:1});if(!rows.length||rows[0].deleting)fail(404,'Board not found.');return rows[0];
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
    // Always read current board metadata from MongoDB; instance-local caches can miss a save made elsewhere.
    let prev=pollCache.get(roomId);
    if(!prev||Date.now()-prev.time>=2000){
      if(pollCache.size>500)pollCache.clear();
      const promise=db.select(T.messages,{classroom_id:roomId},{orderBy:'sequence',order:'desc',limit:80});
      prev={time:Date.now(),promise};pollCache.set(roomId,prev);
      promise.catch(()=>{if(pollCache.get(roomId)===prev)pollCache.delete(roomId)});
    }
    const [boards,msgs]=await Promise.all([db.select(T.boards,{classroom_id:roomId},{orderBy:'updated_at',order:'desc',limit:100}),prev.promise]);
    return {boardRows:boards.filter(b=>!b.deleting),messages:[...msgs].reverse(),chat_enabled:!!r.chat_enabled};
  }
  // Immutable scene snapshots can be shared by students on this function instance.
  // The board metadata used to select a snapshot is still read fresh every poll.
  const sceneCache=new Map();
  async function pollScene(b){
    if(Number(b.revision)===0)return [];
    const key=b.scene_doc_id,hit=sceneCache.get(key);
    if(hit&&Date.now()-hit.time<8000)return hit.promise;
    if(sceneCache.size>=16)sceneCache.delete(sceneCache.keys().next().value);
    const promise=loadScene(b),entry={time:Date.now(),promise};sceneCache.set(key,entry);
    promise.then(objects=>{if(objects===null&&sceneCache.get(key)===entry)sceneCache.delete(key)},()=>{if(sceneCache.get(key)===entry)sceneCache.delete(key)});
    return promise;
  }
  return async function handle(action,body={},auth='',ip='unknown'){
    if(action==='health')return {ok:true};
    if(action==='register'){
      rate(ip,'register',20,3600000);
      const identity=teacherName(body.name);if(['admin','administrator'].includes(identity.name_key))fail(400,'Choose a different teacher name.');
      if((await db.select(T.teachers,{name_key:identity.name_key},{limit:1})).length)fail(409,'That teacher name is already registered.');
      const t={id:id(),...identity,...await credentials(body.password),active:false,approval_status:'pending',created_at:now()};
      await db.insert(T.teachers,t);
      return {status:'pending',name:t.name,message:'Registration submitted. Your teacher account is awaiting administrator approval.'};
    }
    if(action==='login'){
      rate(ip,'login',8);
      const identity=teacherName(body.name),password=body.password;
      if(typeof password!=='string'||password.length>160)fail(401,'Incorrect teacher name or password.');
      const [t]=await db.select(T.teachers,{name_key:identity.name_key},{limit:1});
      const hash=await scrypt(password,t?.salt||'00000000000000000000000000000000');
      if(!t||!safeEqual(hash,t.password_hash))fail(401,'Incorrect teacher name or password.');
      if(approvalState(t)==='pending')fail(403,'Your teacher account is awaiting administrator approval.');
      if(!approved(t))fail(403,'Your teacher account has not been approved. Contact the administrator.');
      if(!t.active)fail(403,'Your teacher account is disabled. Contact the administrator.');
      const u={role:'teacher',sub:t.id,name:t.name,version:t.session_version};return {token:token(u),user:u};
    }
    if(action==='admin-login'){
      rate(ip,'admin-login',6);
      if(!adminEnabled)fail(503,'Administrator access is not configured. Set ADMIN_PASSWORD in Azure (12+ characters).');
      if(typeof body.password!=='string'||body.password.length>1024||!safeEqual(adminVersion,hmac(secret,'admin:'+body.password)))fail(401,'Incorrect administrator password.');
      const u={role:'admin',sub:'administrator',name:'Administrator',version:adminVersion};return {token:token(u),user:u};
    }
    if(action==='join'){
      rate(ip,'join',100);const code=string(body.code,30,'classroom code').toUpperCase();const name=string(body.name,60,'display name');
      const matches=await db.select(T.rooms,{join_code_hash:codeHash(code)},{limit:1});
      if(!matches.length||matches[0].deleting)fail(404,'Classroom code not found.');
      const u={role:'student',sub:id(),name,roomId:matches[0].id};return {token:token(u),user:u,room:roomView(matches[0],u)};
    }
    const u=await authenticate(auth);
    if(action.startsWith('admin-')){
      admin(u);
      if(action==='admin-pending')return {pendingCount:await db.count(T.teachers,{approval_status:'pending'})};
      if(action==='admin-overview'){
        const [pending,other,rooms,pendingCount]=await Promise.all([
          db.select(T.teachers,{approval_status:'pending'},{orderBy:'created_at',order:'desc',limit:1000}),
          db.select(T.teachers,{approval_status:{ne:'pending'}},{orderBy:'created_at',order:'desc',limit:1000}),
          db.select(T.rooms,{}, {orderBy:'created_at',order:'desc',limit:1000}),
          db.count(T.teachers,{approval_status:'pending'})
        ]);
        const users=[...pending,...other].slice(0,1000);
        return {teachers:users.map(teacherView),rooms:rooms.map(r=>({id:r.id,title:r.title,teacher_id:r.teacher_id,created_at:r.created_at,deleting:!!r.deleting})),pendingCount,limited:pending.length+other.length>=1000||rooms.length===1000};
      }
      if(['admin-approve-teacher','admin-reject-teacher','admin-teacher-status','admin-reset-password','admin-delete-teacher'].includes(action)){
        const teacherId=checkedId(body.teacherId),[t]=await db.select(T.teachers,{id:teacherId},{limit:1});
        if(!t)fail(404,'Teacher not found.');
        if(action==='admin-approve-teacher'||action==='admin-reject-teacher'){
          const accept=action==='admin-approve-teacher',current=approvalState(t);
          if(current!=='pending'&&!(accept&&current==='rejected'))fail(409,'This application has already been reviewed. Refresh the control panel.');
          const changed=await db.update(T.teachers,{id:teacherId,approval_status:current},{
            approval_status:accept?'approved':'rejected',active:accept,reviewed_at:now(),session_version:id()
          });
          if(changed!==1)fail(409,'This application has already been reviewed. Refresh the control panel.');
          return {ok:true};
        }
        if(action==='admin-teacher-status'){
          if(!approved(t))fail(409,'Review this teacher application before enabling the account.');
          if(typeof body.active!=='boolean')fail(400,'Invalid account status.');
          await db.update(T.teachers,{id:teacherId},{active:body.active,session_version:id()});return {ok:true};
        }
        if(action==='admin-reset-password'){
          rate(ip,'admin-reset-password',10);await db.update(T.teachers,{id:teacherId},await credentials(body.password));return {ok:true};
        }
        const owned=await db.select(T.rooms,{teacher_id:teacherId},{limit:1});
        if(owned.length)fail(409,'Reassign or delete this teacher’s classrooms before deleting the account.');
        await db.update(T.teachers,{id:teacherId},{active:false,session_version:id()});
        if((await db.select(T.rooms,{teacher_id:teacherId},{limit:1})).length)fail(409,'Classroom found; account disabled. Reassign or delete its classrooms first.');
        await db.remove(T.teachers,{id:teacherId});return {ok:true};
      }
      const roomId=checkedId(body.roomId),[r]=await db.select(T.rooms,{id:roomId},{limit:1});
      if(!r)fail(404,'Classroom not found.');
      if(action==='admin-assign-class'){
        if(r.deleting)fail(409,'Classroom cleanup is in progress.');
        const teacherId=checkedId(body.teacherId),[t]=await db.select(T.teachers,{id:teacherId},{limit:1});
        if(!t||!t.active||!approved(t))fail(400,'Choose an approved, active teacher.');
        await db.update(T.rooms,{id:roomId},{teacher_id:teacherId});invalidate(roomId);return {ok:true};
      }
      if(action==='admin-delete-class'){
        await db.update(T.rooms,{id:roomId},{deleting:true});invalidate(roomId);
        await db.purgeRoom(roomId);return {ok:true};
      }
      if(action==='admin-boards'){
        const rows=await db.select(T.boards,{classroom_id:roomId},{orderBy:'updated_at',order:'desc',limit:1000});
        return {boards:rows.map(b=>({...viewBoard(b),deleting:!!b.deleting})),limited:rows.length===1000};
      }
      if(action==='admin-export-board'||action==='admin-delete-board'){
        const boardId=checkedId(body.boardId),[b]=await db.select(T.boards,{id:boardId,classroom_id:roomId},{limit:1});
        if(!b)fail(404,'Board not found.');
        if(action==='admin-export-board'){
          const objects=await loadScene(b);if(objects===null)fail(502,'Board scene unavailable.');
          return {board:viewBoard(b),objects};
        }
        await db.update(T.boards,{id:boardId,classroom_id:roomId},{deleting:true});invalidate(roomId);
        await db.purgeBoard(roomId,boardId);await db.update(T.rooms,{id:roomId,active_board_id:boardId},{active_board_id:null});return {ok:true};
      }
      fail(404,'Unknown administrator operation.');
    }
    if(u.role==='admin')fail(403,'Use the administrator control panel.');
    if(action==='classes'){
      if(u.role==='student')return {rooms:[roomView(await room(u,u.roomId),u)]};
      return {rooms:(await db.select(T.rooms,{teacher_id:u.sub}, {orderBy:'created_at',order:'desc',limit:100})).filter(r=>!r.deleting).map(r=>roomView(r,u))};
    }
    if(action==='create'){
      teacher(u);rate(u.sub,'create',10);const roomId=id();
      const r={id:roomId,title:string(body.title,100,'classroom title'),join_code_hash:codeHash(codeFor(roomId)),teacher_id:u.sub,chat_enabled:1,created_at:now()};
      await db.insert(T.rooms,r);if(!(await db.select(T.teachers,{id:u.sub},{limit:1})).length){await db.purgeRoom(roomId);fail(401,'Teacher account deleted.')}return {room:roomView(r,u)};
    }
    const roomId=checkedId(body.roomId);
    if(action==='poll'){
      const r=await room(u,roomId);
      const [{boardRows,messages},hands]=await Promise.all([pollData(roomId,r),db.select(T.hands,u.role==='teacher'?{classroom_id:roomId}:{classroom_id:roomId,student_id:u.sub},{orderBy:'raised_at',order:'asc',limit:u.role==='teacher'?100:1})]);
      let snapshot;
      if(u.role==='student'&&body.includeScene===true){
        const active=boardRows.find(b=>b.id===r.active_board_id)||boardRows[0];
        let target=body.followTeacher===false?boardRows.find(b=>b.id===body.knownBoardId)||active:active;
        if(target&&(target.id!==body.knownBoardId||Number(target.revision)!==body.knownRevision)){
          let objects=await pollScene(target);
          // A concurrent save may replace the snapshot between the metadata and scene reads.
          if(objects===null){
            const [latest]=await db.select(T.boards,{id:target.id,classroom_id:roomId},{limit:1});
            if(latest&&!latest.deleting){target=latest;objects=await pollScene(target);const index=boardRows.findIndex(b=>b.id===target.id);if(index>=0)boardRows[index]=target;}
          }
          if(objects!==null)snapshot={board:viewBoard(target),objects};
        }
      }
      return {room:roomView(r,u),boards:boardRows.map(viewBoard),messages,chat_enabled:!!r.chat_enabled,
        ...(snapshot?{snapshot}:{}),
        ...(u.role==='teacher'?{hands:hands.map(h=>({student_id:h.student_id,name:h.name,raised_at:h.raised_at}))}:{handRaised:hands.length>0})};
    }
    if(action==='hand'){
      if(u.role!=='student')fail(403,'Student access required.');
      await room(u,roomId);rate(u.sub,'hand',20);
      if(typeof body.raised!=='boolean')fail(400,'Invalid hand status.');
      await db.setHand(roomId,u.sub,u.name,body.raised);
      // If the classroom was deleted concurrently, clean up the newly inserted hand.
      try{await room(u,roomId)}catch(e){if(e.status===404)await db.setHand(roomId,u.sub,u.name,false);throw e}
      return {raised:body.raised};
    }
    if(action==='dismiss-hand'){
      teacher(u);await room(u,roomId);
      await db.setHand(roomId,checkedId(body.studentId),'',false);return {ok:true};
    }
    if(action==='present-board'){
      teacher(u);const b=await board(u,roomId,body.boardId);
      await db.update(T.rooms,{id:roomId,teacher_id:u.sub,deleting:{ne:true}},{active_board_id:b.id});return {ok:true};
    }
    if(action==='older'){
      await room(u,roomId);const before=Number(body.before);
      if(!Number.isSafeInteger(before)||before<1)fail(400,'Invalid chat cursor.');
      const rows=await db.select(T.messages,{classroom_id:roomId,sequence:{lt:before}},{orderBy:'sequence',order:'desc',limit:80});return {messages:rows.reverse()};
    }
    if(action==='create-board'){
      teacher(u);await room(u,roomId);const b={id:id(),classroom_id:roomId,title:string(body.title,100,'board title'),scene_doc_id:'pending',revision:0,updated_at:now()};
      await db.insert(T.boards,b);try{await room(u,roomId)}catch(e){if([403,404].includes(e.status))await db.purgeBoard(roomId,b.id);throw e}await db.update(T.rooms,{id:roomId,teacher_id:u.sub,deleting:{ne:true}},{active_board_id:b.id});invalidate(roomId);return {board:viewBoard(b),objects:[]};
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
      await db.putScene(docId,{board_id:b.id,classroom_id:roomId,revision,objects,updated_at});
      // Publish via a conditional MongoDB update, so competing saves cannot overwrite one another.
      const changed=await db.update(T.boards,{id:b.id,classroom_id:roomId,revision:body.revision,deleting:{ne:true}},{revision,scene_doc_id:docId,updated_at});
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
      await db.insert(T.messages,item);try{await room(u,roomId)}catch(e){if([403,404].includes(e.status)){await db.remove(T.messages,{classroom_id:roomId,message_id:item.message_id});if(item.media_filename)await db.removeMedia(item.media_filename)}throw e}invalidate(roomId);return {ok:true};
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
module.exports={makeApp,AppError,T,COLLECTION,MAX_SCENE,MAX_FILE,sceneValid,sessionAuthorization};
