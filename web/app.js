'use strict';
const $=id=>document.getElementById(id);
const inviteCodeFromUrl=()=>{const code=new URLSearchParams(location.hash.slice(1)).get('join')?.toUpperCase()||'';return /^[A-Z0-9_-]{12}$/.test(code)?code:''};
const joinInvite=inviteCodeFromUrl();let inviteLink='';
function askDialog({title,message='',label='',value='',submit='OK',danger=false,password=false}){
  return new Promise(resolve=>{
    const dialog=$('actionDialog'),input=$('actionInput'),form=$('actionForm'),button=$('actionSubmit'),cancel=$('actionCancel');
    if(document.querySelector('dialog[open]')){resolve(null);return}
    $('actionTitle').textContent=title;$('actionMessage').textContent=message;
    $('actionField').hidden=!label;$('actionLabel').textContent=label;input.value=value;input.required=!!label;input.type=password?'password':'text';input.minLength=password?12:0;input.maxLength=password?160:100;input.autocomplete=password?'new-password':'off';
    button.textContent=submit;button.classList.toggle('destructive',danger);
    let answer=null;
    form.onsubmit=e=>{e.preventDefault();if(label&&!input.value.trim()){input.focus();return}answer=label?(password?input.value:input.value.trim()):true;dialog.close()};
    cancel.onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>resolve(answer),{once:true});
    dialog.showModal();
    if(label){input.focus();input.select()}else cancel.focus();
  });
}
async function showInvite(){
  const code=state.room?.code;if(!code||!teacher()||document.querySelector('dialog[open]'))return;
  const url=new URL('/',location.origin);url.hash=new URLSearchParams({join:code}).toString();inviteLink=url.href;
  $('inviteCode').value=code;$('inviteStatus').hidden=true;$('inviteQr').hidden=false;$('inviteQrError').hidden=true;
  try{drawJoinQR($('inviteQr'),inviteLink)}catch{$('inviteQr').hidden=true;$('inviteQrError').hidden=false}
  $('inviteDialog').showModal();$('closeInvite').focus();
}
function inviteFeedback(message){$('inviteStatus').textContent=message;$('inviteStatus').hidden=false}
$('copyInviteCode').onclick=async()=>{try{await navigator.clipboard.writeText($('inviteCode').value);inviteFeedback('Classroom code copied.')}catch{$('inviteCode').focus();$('inviteCode').select();inviteFeedback('Select and copy the classroom code.')}};
$('copyInviteLink').onclick=async()=>{try{await navigator.clipboard.writeText(inviteLink);inviteFeedback('Join link copied.')}catch{inviteFeedback('Clipboard unavailable. Scan the QR code or copy the classroom code instead.')}};
$('closeInvite').onclick=()=>$('inviteDialog').close();
$('inviteCode').onclick=()=>$('inviteCode').select();
const state={user:null,token:'',demo:false,rooms:[],room:null,boards:[],current:null,revision:0,dirty:false,saving:null,saveTimer:null,pollTimer:null,pollBusy:false,paused:false,messages:[],codeMode:false,mode:'student',switching:false,epoch:0,followTeacher:true,hands:[],handRaised:false,handsOpen:true,handBusy:false,handVersion:0,chatSending:false};
const DEMO_ROOM='00000000-0000-4000-8000-000000000001',DEMO_BOARD='00000000-0000-4000-8000-000000000002';
const localDemo=()=>{try{return JSON.parse(localStorage.getItem('bootcamp_demo_v1'))||{boards:[{id:DEMO_BOARD,title:'Demo whiteboard',revision:0,objects:[]}],messages:[]}}catch{return {boards:[{id:DEMO_BOARD,title:'Demo whiteboard',revision:0,objects:[]}],messages:[]}}};
let demoData,toastTimer;
function toast(text){$('toast').textContent=text;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,5500)}
function sync(text,kind=''){ $('syncText').textContent=text;$('syncLabel').className='sync-label '+kind;$('boardStatus').textContent=text; }
function fail(e){toast(e.message||'Something went wrong.');if(e.status===429){sync('Request limit reached — will retry','warn')}else if(e.status===401&&state.user&&!state.demo){toast('Session expired. Export any unsaved board before signing in again.');sync('Session expired','error-state')}else sync(e.message||'Request failed','error-state')}
const teacher=()=>state.user?.role==='teacher';
const editable=()=>teacher()&&!!state.current&&!state.switching;
const board=new Whiteboard($('canvas'),()=>markDirty(),editable);
function download(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500)}
const safeName=name=>(name||'whiteboard').replace(/[^a-zA-Z0-9 _-]/g,'_').slice(0,100);
function evidenceBackup(){if(!state.current)return;download(new Blob([JSON.stringify({format:'bootcamp-whiteboard-v1',title:state.current.title,objects:board.objects},null,2)],{type:'application/json'}),safeName(state.current.title)+'.json')}
function persistDemo(){localStorage.setItem('bootcamp_demo_v1',JSON.stringify(demoData))}
function demoApi(action,b){
  const room={id:DEMO_ROOM,title:'Local demo',chat_enabled:true};
  const metas=()=>demoData.boards.map(({objects,...meta})=>meta);
  if(action==='classes')return {rooms:[room]};
  if(action==='poll')return {room,boards:metas(),messages:demoData.messages.slice(-80),chat_enabled:true};
  if(action==='board'){const {objects,...meta}=demoData.boards.find(x=>x.id===b.boardId);return {board:meta,objects}}
  if(action==='create-board'){const row={id:crypto.randomUUID(),title:b.title,revision:0,objects:[]};demoData.boards.push(row);persistDemo();return {board:{id:row.id,title:row.title,revision:0},objects:[]}}
  if(action==='save'){const row=demoData.boards.find(x=>x.id===b.boardId);row.objects=structuredClone(b.objects);row.revision++;persistDemo();return {board:{id:row.id,title:row.title,revision:row.revision}}}
  if(action==='message'){demoData.messages.push({sequence:Date.now(),message_id:crypto.randomUUID(),display_name:'Demo teacher',sender_role:'teacher',kind:b.kind||'text',body:b.text,created_at:new Date().toISOString()});persistDemo();return {ok:true}}
  if(action==='delete-message'){demoData.messages=demoData.messages.filter(m=>m.message_id!==b.messageId);persistDemo();return {ok:true}}
  if(action==='older')return {messages:[]};
  throw Error('This feature is available in the deployed classroom.');
}
async function api(action,body={},binary=false){
  if(state.demo)return demoApi(action,body);
  const signal=(action==='poll'||action==='board')&&typeof AbortSignal!=='undefined'&&typeof AbortSignal.timeout==='function'?AbortSignal.timeout(15000):undefined;
  const resp=await fetch('/api/classroom/'+action,{method:'POST',signal,headers:{'Content-Type':'application/json',...(state.token?{'X-Bootcamp-Session':state.token}:{})},body:JSON.stringify(body),cache:'no-store'});
  if(resp.ok&&binary)return resp.blob();
  let result;try{result=await resp.json()}catch{throw Error('Classroom API is unavailable. Check Azure deployment and app settings, or use local demo.')}
  if(!resp.ok){const error=Error(result.error||'Request failed.');error.status=resp.status;throw error}return result;
}
function showMode(mode){
  if(joinInvite)mode='student';
  $('loginModes').hidden=!!joinInvite;$('loginDemo').hidden=!!joinInvite;$('teacherTab').hidden=!!joinInvite;$('adminTab').hidden=!!joinInvite;
  $('loginIntro').textContent=joinInvite?'Enter your name to join the classroom.':'Join a classroom, sign in as a teacher, or manage the platform.';
  $('credential').readOnly=!!joinInvite;
  state.mode=mode;const student=mode==='student',admin=mode==='admin',register=mode==='register';
  $('studentTab').classList.toggle('active',student);$('teacherTab').classList.toggle('active',!student&&!admin);$('adminTab').classList.toggle('active',admin);
  $('nameLabel').hidden=admin;$('name').hidden=admin;$('name').required=!admin;
  $('nameLabel').textContent=student?'Display name':'Teacher name';$('name').placeholder=student?'Your name':'Your unique teacher name';
  $('credentialLabel').textContent=student?'Classroom code':admin?'Administrator password':'Teacher password';
  $('credential').type=student?'text':'password';$('credential').autocomplete=student?'off':register?'new-password':'current-password';
  $('credential').minLength=register?12:0;$('credential').placeholder=student?'Enter the classroom code':register?'Choose a password (12+ characters)':admin?'Enter administrator password':'Enter teacher password';
  $('credential').value=student?joinInvite:'';
  $('loginButton').textContent=student?'Join classroom':register?'Request teacher account':admin?'Sign in as administrator':'Sign in as teacher';
  $('registerToggle').hidden=student||admin;$('registerToggle').textContent=register?'Already registered? Sign in':'Create teacher account';
  $('loginError').textContent='';$('loginNotice').hidden=true;
}
$('teacherTab').onclick=()=>showMode('teacher');$('studentTab').onclick=()=>showMode('student');$('adminTab').onclick=()=>showMode('admin');
$('registerToggle').onclick=()=>showMode(state.mode==='register'?'teacher':'register');
$('loginForm').onsubmit=async e=>{
  e.preventDefault();$('loginButton').disabled=true;$('loginError').textContent='';$('loginNotice').hidden=true;
  const mode=joinInvite?'student':state.mode;
  try{
    const action={student:'join',teacher:'login',register:'register',admin:'admin-login'}[mode];
    const result=await api(action,{name:$('name').value.trim(),[mode==='student'?'code':'password']:$('credential').value});
    if(mode==='register'){
      state.user=null;state.token='';sessionStorage.removeItem('bootcamp_session');showMode('teacher');
      $('loginNotice').textContent=result.message||'Your account is awaiting administrator approval. Sign in once it has been approved.';
      $('loginNotice').hidden=false;return;
    }
    state.user=result.user;state.token=result.token;sessionStorage.setItem('bootcamp_session',JSON.stringify({user:state.user,token:state.token,invite:joinInvite}));$('credential').value='';
    await enter(result.room?.id);
  }catch(err){$('loginError').textContent=err.message;state.user=null;state.token='';sessionStorage.removeItem('bootcamp_session');$('welcome').hidden=false;$('workspace').hidden=true;$('adminPanel').hidden=true}
  finally{$('loginButton').disabled=false}
};
$('demoButton').onclick=async()=>{if(joinInvite)return;state.demo=true;demoData=localDemo();state.user={name:'Demo teacher',role:'teacher'};try{await enter(DEMO_ROOM)}catch(e){fail(e)}};
function updateRole(){
  document.querySelectorAll('.teacher-only').forEach(el=>el.hidden=!teacher());
  for(const btn of document.querySelectorAll('[data-tool]'))btn.hidden=!teacher()&&btn.dataset.tool!=='pan';
  ['addImage','undo','redo','deleteObject'].forEach(key=>$(key).hidden=!teacher());
  $('viewOnly').hidden=teacher();$('createClass').hidden=!teacher()||state.demo;$('joinCode').hidden=!teacher()||state.demo||!state.room;$('attach').hidden=!teacher()||state.demo;$('chatEnabled').parentElement.parentElement.hidden=!teacher()||state.demo;
  $('displayName').textContent=state.user?.name||'';$('avatar').textContent=(state.user?.name||'?').charAt(0).toUpperCase();$('modeLabel').textContent=state.demo?'Local demo · browser only':'Classroom';
  if(!teacher())board.setTool('pan');
  renderHands();updateFollowButton();
}
async function enter(preferred){
  $('welcome').hidden=true;state.paused=false;state.epoch++;
  if(state.user?.role==='admin'){$('workspace').hidden=true;$('adminPanel').hidden=false;await loadAdmin();startApprovalPolling();return}
  $('adminPanel').hidden=true;$('workspace').hidden=false;updateRole();board.resize();
  if(innerWidth<700)$('chatPanel').hidden=true;
  const result=await api('classes');state.rooms=result.rooms;fillRooms();
  if(state.rooms.length){const room=state.rooms.find(r=>r.id===preferred)||state.rooms[0];await openRoom(room.id)}else{state.room=null;state.boards=[];state.current=null;fillBoards();showEmpty('Create a classroom','Create your first classroom, then share its access code.','Create classroom');sync('No classroom selected');$('message').disabled=true;$('sendMessage').disabled=true;renderMessages()}
}
function fillRooms(){ $('classSelect').replaceChildren();const placeholder=new Option(state.rooms.length?'Select classroom':'No classrooms','');placeholder.disabled=true;$('classSelect').append(placeholder);state.rooms.forEach(r=>$('classSelect').append(new Option(r.title,r.id)));$('classSelect').value=state.room?.id||''}
function fillBoards(){ $('boardSelect').replaceChildren(new Option(state.boards.length?'Select whiteboard':'No whiteboards',''));for(const b of state.boards)$('boardSelect').append(new Option(b.title,b.id));$('boardSelect').value=state.current?.id||'';['newBoard'].forEach(x=>$(x).disabled=!state.room);['saveBoard','exportJson','exportPng','importJson','clearBoard'].forEach(x=>$(x).disabled=!state.current)}
function showEmpty(title,copy,action){$('canvasEmpty').hidden=false;$('emptyTitle').textContent=title;$('emptyText').textContent=copy;$('emptyAction').textContent=action;$('emptyAction').hidden=!teacher();$('emptyAction').onclick=()=>state.room?createBoard():createClass()}
function clearCurrent(){state.current=null;state.revision=0;state.dirty=false;clearTimeout(state.saveTimer);state.saveTimer=null;board.setObjects([]);fillBoards()}
async function guardedSwitch(fn){if(state.switching)return;state.switching=true;try{if(state.dirty||state.saving){await saveNow();if(state.dirty){toast('Board is not saved. Export JSON or save before switching.');return}}await fn()}catch(e){fail(e)}finally{state.switching=false;fillRooms();fillBoards()}}
async function openRoom(roomId){
  clearTimeout(state.pollTimer);state.epoch++;state.room=state.rooms.find(r=>r.id===roomId)||{id:roomId};state.messages=[];state.boards=[];state.followTeacher=true;state.hands=[];state.handRaised=false;state.handVersion++;clearCurrent();fillRooms();renderMessages();sync('Loading classroom');updateRole();
  if(state.pollBusy){for(let i=0;i<40&&state.pollBusy;i++)await new Promise(resolve=>setTimeout(resolve,250))}
  await refresh(true);schedulePoll();
}
const studentPollDelay=1200,teacherPollDelay=3000,saveDelay=300;
const pollDelay=()=>teacher()?teacherPollDelay:studentPollDelay;
function schedulePoll(delay=pollDelay()){clearTimeout(state.pollTimer);if(state.paused||state.demo||!state.room||document.hidden)return;state.pollTimer=setTimeout(async()=>{let next=pollDelay();try{await refresh()}catch(e){fail(e);next=10000;if(e.status===401||e.status===403||e.status===404)state.paused=true}finally{schedulePoll(next)}},state.pollBusy?Math.max(delay,1500):delay)}
async function refresh(force=false){
  if(!state.room||state.pollBusy||state.paused&&!force||state.switching&&!force)return;
  state.pollBusy=true;const epoch=state.epoch,roomId=state.room.id,handVersion=state.handVersion,boardRequest=state.boardRequest;
  try{const data=await api('poll',{roomId,...(!teacher()?{includeScene:true,followTeacher:state.followTeacher,knownBoardId:state.current?.id||null,knownRevision:Number(state.revision)}:{})});if(epoch!==state.epoch||state.room?.id!==roomId||state.switching&&!force||boardRequest!==state.boardRequest)return;
    state.room=data.room;state.boards=data.boards;
    if(handVersion===state.handVersion){if(teacher()){const before=new Set(state.hands.map(h=>h.student_id));state.hands=data.hands||[];const newHands=state.hands.filter(h=>!before.has(h.student_id));if(newHands.length){state.handsOpen=true;toast(newHands.length===1?newHands[0].name+' raised a hand':newHands.length+' students raised their hands')}}else state.handRaised=!!data.handRaised;renderHands()}
    if(state.current&&!state.boards.some(b=>b.id===state.current.id)&&!state.dirty&&!state.saving)clearCurrent();fillBoards();$('chatSubtitle').textContent=state.room.title;$('chatEnabled').checked=!!data.chat_enabled;$('joinCode').hidden=!teacher()||state.demo;$('joinCode').textContent='Code / QR';$('joinCode').disabled=!state.room.code;
    const incoming=data.messages||[];const min=incoming.length?Number(incoming[0].sequence):Infinity;const older=incoming.length>=80?state.messages.filter(m=>Number(m.sequence)<min):[];state.messages=[...older,...incoming];renderMessages();
    $('olderMessages').hidden=state.demo||state.messages.length<80;$('message').disabled=!teacher()&&!data.chat_enabled;$('sendMessage').disabled=$('message').disabled||state.chatSending;$('chatHint').textContent=$('message').disabled?'The teacher has paused student messages.':'Enter to send · Shift+Enter for a new line.';
    const active=state.boards.find(b=>b.id===state.room.active_board_id)||state.boards[0];
    const desired=!teacher()&&state.followTeacher?active:state.boards.find(b=>b.id===state.current?.id)||active;
    if(!desired){showEmpty(teacher()?'Create a whiteboard':'Waiting for the teacher','Select a board when it becomes available.','Create board');sync('No boards yet')}
    else if(!state.current||state.current.id!==desired.id){
      if(!state.switching||force){
        if(!teacher()&&data.snapshot?.board.id===desired.id)applyBoardSnapshot(data.snapshot,false);
        else await openBoard(desired.id,epoch);
      }
    }else if(!teacher()&&Number(desired.revision)!==Number(state.revision)&&!state.switching){
      if(data.snapshot?.board.id===desired.id&&Number(data.snapshot.board.revision)>=Number(state.revision))applyBoardSnapshot(data.snapshot,true);
      else await openBoard(desired.id,epoch,true);
    }
    if(state.current&&!state.dirty&&!state.saving)sync(state.demo?'Saved locally':'Connected · saved');
  }finally{state.pollBusy=false}
}
function applyBoardSnapshot(response,quiet){
  const old=state.current?.id;
  state.current=response.board;state.revision=Number(response.board.revision);state.dirty=false;state.recovering=false;
  board.setObjects(response.objects);
  if((!teacher()&&state.followTeacher)||(old!==response.board.id&&!quiet))board.fit();
  $('canvasEmpty').hidden=true;fillBoards();
}
async function openBoard(boardId,epoch=state.epoch,quiet=false){
  if(!boardId||!state.room)return;const roomId=state.room.id,old=state.current?.id;
  const request=(state.boardRequest||0)+1;state.boardRequest=request;
  const response=await api('board',{roomId,boardId});if(epoch!==state.epoch||roomId!==state.room?.id||request!==state.boardRequest)return;
  if(teacher()&&!state.demo&&!quiet)await api('present-board',{roomId,boardId});
  if(epoch!==state.epoch||roomId!==state.room?.id||request!==state.boardRequest)return;
  applyBoardSnapshot(response,quiet);
  if(teacher()&&!quiet&&!state.demo){try{const draft=JSON.parse(localStorage.getItem(draftKey())||'null');if(draft&&draft.revision===state.revision&&await askDialog({title:'Recover draft',message:'Recover an unsaved local draft for this board?',submit:'Recover'})){board.setObjects(draft.objects);markDirty()}else if(draft&&draft.revision!==state.revision){sync('Older draft found; cloud version loaded','warn');if(await askDialog({title:'Older local draft',message:'A newer cloud revision exists. Download your older local draft as JSON?',submit:'Download'}))download(new Blob([JSON.stringify({format:'bootcamp-whiteboard-v1',title:state.current.title,objects:draft.objects})],{type:'application/json'}),safeName(state.current.title)+'-local-draft.json')}}catch{}}
}
const draftKey=()=>state.current?'bootcamp_wb_draft_'+state.current.id:'';
function markDirty(){
  if(!teacher()||!state.current)return;state.dirty=true;state.generation=(state.generation||0)+1;sync('Unsaved changes','warn');
  if(!state.demo)try{localStorage.setItem(draftKey(),JSON.stringify({revision:state.revision,objects:board.objects}))}catch{toast('Local draft storage is full. Export JSON before leaving.')}
  if(!state.saveTimer&&!state.saving&&!state.paused)state.saveTimer=setTimeout(()=>{state.saveTimer=null;saveNow().catch(fail)},saveDelay);
}
async function saveNow(){
  clearTimeout(state.saveTimer);state.saveTimer=null;if(state.saving){await state.saving;if(state.dirty)return saveNow();return}
  if(!state.current||!state.dirty||!teacher())return;
  const current=state.current.id,gen=state.generation,objects=board.clone(),revision=state.revision,roomId=state.room.id;
  if(new Blob([JSON.stringify(objects)]).size>800000){sync('Board exceeds 800 KB — export JSON','error-state');throw Error('Board is too large to save. Export JSON and split content into smaller boards.')}
  sync('Saving…','warn');
  state.saving=(async()=>{try{const r=await api('save',{roomId,boardId:current,objects,revision});if(state.current?.id!==current)return;state.current=r.board;state.revision=r.board.revision;state.dirty=state.generation!==gen;if(!state.demo){try{if(!state.dirty)localStorage.removeItem(draftKey());else localStorage.setItem(draftKey(),JSON.stringify({revision:state.revision,objects:board.objects}))}catch{}}sync(state.dirty?'Unsaved changes':state.demo?'Saved locally':'Saved to MongoDB',state.dirty?'warn':'');}
    catch(e){state.dirty=true;sync(e.status===409?'Save conflict — export JSON':'Save failed — export or retry','error-state');throw e}finally{state.saving=null}})();
  await state.saving;if(state.dirty&&!state.paused&&!state.saveTimer)state.saveTimer=setTimeout(()=>{state.saveTimer=null;saveNow().catch(fail)},saveDelay)
}
async function createClass(){if(!teacher()||state.demo)return;const title=await askDialog({title:'Create classroom',label:'Classroom name',value:'AI Bootcamp',submit:'Create classroom'});if(!title?.trim())return;await guardedSwitch(async()=>{const r=await api('create',{title:title.trim()});state.rooms.unshift(r.room);await openRoom(r.room.id);toast('Classroom created. Open Code / QR to invite students.')})}
async function createBoard(){if(!teacher()||!state.room)return;const title=await askDialog({title:'Create whiteboard',label:'Whiteboard name',value:'New lesson',submit:'Create board'});if(!title?.trim())return;await guardedSwitch(async()=>{state.boardRequest=(state.boardRequest||0)+1;const r=await api('create-board',{roomId:state.room.id,title:title.trim()});state.boards.unshift(r.board);state.current=r.board;state.revision=0;state.dirty=false;board.setObjects(r.objects);board.reset();$('canvasEmpty').hidden=true;fillBoards();sync('Board created')})}
$('createClass').onclick=createClass;$('newBoard').onclick=createBoard;
$('classSelect').onchange=e=>{const value=e.target.value;guardedSwitch(()=>openRoom(value))};
$('boardSelect').onchange=e=>{const value=e.target.value;if(!teacher()){state.followTeacher=false;updateFollowButton()}guardedSwitch(()=>openBoard(value))};
$('saveBoard').onclick=()=>{state.paused=false;saveNow().then(schedulePoll).catch(fail)};
$('exportJson').onclick=evidenceBackup;$('exportPng').onclick=async()=>{try{download(await board.png(),safeName(state.current?.title)+'.png')}catch(e){fail(e)}};
$('joinCode').onclick=showInvite;
$('signOut').onclick=async()=>{if(!teacher()&&state.handRaised&&state.room&&!state.demo)try{await api('hand',{roomId:state.room.id,raised:false})}catch{}if(state.dirty||state.saving){try{await saveNow()}catch(e){if(!await askDialog({title:'Unsaved changes',message:'Unsaved changes remain. Leave anyway? Download JSON first if needed.',submit:'Leave anyway',danger:true}))return}}clearTimeout(state.pollTimer);clearTimeout(state.saveTimer);state.saveTimer=null;state.epoch++;state.user=null;state.room=null;state.current=null;state.token='';state.demo=false;state.dirty=false;state.paused=false;sessionStorage.removeItem('bootcamp_session');$('workspace').hidden=true;$('adminPanel').hidden=true;$('welcome').hidden=false;if(joinInvite)showMode('student');};
$('toggleChat').onclick=()=>{$('chatPanel').hidden=!$('chatPanel').hidden};$('closeChat').onclick=()=>{$('chatPanel').hidden=true};
$('fullscreen').onclick=()=>{document.body.classList.toggle('present');toast('Presentation mode. Press Escape or tap Exit presentation.');$('exitPresent').hidden=!document.body.classList.contains('present')};
$('exitPresent').onclick=()=>{document.body.classList.remove('present');$('exitPresent').hidden=true};
function textWithLinks(text){const frag=document.createDocumentFragment(),parts=String(text).split(/(https?:\/\/[^\s<>]+)/g);for(const part of parts){if(/^https?:\/\//.test(part)){let url;try{url=new URL(part)}catch{}if(url&&(url.protocol==='http:'||url.protocol==='https:')){const a=document.createElement('a');a.href=url.href;a.textContent=part;a.target='_blank';a.rel='noopener noreferrer';frag.append(a);continue}}frag.append(document.createTextNode(part))}return frag}
const element=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el};
function updateFollowButton(){
  $('followTeacher').hidden=teacher()||!state.room;
  $('followTeacher').textContent=state.followTeacher?'Following teacher':'Follow teacher';
  $('followTeacher').setAttribute('aria-pressed',String(state.followTeacher));
}
$('followTeacher').onclick=async()=>{if(teacher()||!state.room)return;state.followTeacher=!state.followTeacher;updateFollowButton();if(state.followTeacher)try{await refresh(true)}catch(e){fail(e)}};
function renderHands(){
  $('handControls').hidden=!state.room||state.demo;
  $('raiseHand').hidden=teacher()||!state.room||state.demo;
  $('raiseHand').disabled=state.handBusy;
  $('raiseHand').textContent=state.handRaised?'✋ Lower hand':'✋ Raise hand';
  $('raiseHand').setAttribute('aria-pressed',String(state.handRaised));
  $('handNotice').hidden=!teacher()||!state.hands.length||state.demo;
  $('handCount').textContent=state.hands.length+' raised hand'+(state.hands.length===1?'':'s');
  $('handToggle').setAttribute('aria-expanded',String(state.handsOpen));$('handList').hidden=!state.handsOpen;
  const list=$('handList');list.replaceChildren();
  if(teacher())for(const hand of state.hands){const row=element('div','hand-row');row.append(element('span','',hand.name),adminButton('Dismiss',()=>dismissHand(hand)));list.append(row)}
}
$('handToggle').onclick=()=>{state.handsOpen=!state.handsOpen;renderHands()};
$('raiseHand').onclick=async()=>{
  if(state.handBusy||teacher()||!state.room||state.demo)return;
  state.handBusy=true;state.handVersion++;renderHands();
  const roomId=state.room.id,epoch=state.epoch;
  try{const r=await api('hand',{roomId,raised:!state.handRaised});if(epoch!==state.epoch)return;state.handRaised=!!r.raised;toast(r.raised?'Hand raised. Your teacher will be notified.':'Hand lowered.')}
  catch(e){fail(e)}finally{state.handBusy=false;state.handVersion++;renderHands()}
};
async function dismissHand(hand){
  if(!teacher()||!state.room||state.handBusy)return;
  state.handBusy=true;state.handVersion++;const epoch=state.epoch;
  try{await api('dismiss-hand',{roomId:state.room.id,studentId:hand.student_id});if(epoch===state.epoch)state.hands=state.hands.filter(h=>h.student_id!==hand.student_id)}catch(e){fail(e)}finally{state.handBusy=false;state.handVersion++;renderHands()}
}
const manager={teachers:[],rooms:[],boards:[],selected:null,busy:false,pendingOnly:false,pendingCount:0,approvalTimer:null};
function adminStatus(text,error=false){$('adminStatus').textContent=text;$('adminStatus').classList.toggle('error',error)}
function adminButton(text,handler,danger=false){const btn=element('button','secondary'+(danger?' danger':''),text);btn.type='button';btn.onclick=handler;return btn}
const ownerName=room=>manager.teachers.find(t=>t.id===room.teacher_id)?.name||(room.teacher_id==='teacher'?'Legacy classroom · unassigned':'Unassigned teacher');
function adminRow(title,subtitle,actions,selected=false){
  const row=element('div','admin-row'+(selected?' selected':'')),label=element('div','admin-row-label'),buttons=element('div','admin-row-actions');
  label.append(element('strong','',title),element('p','',subtitle));buttons.append(...actions);row.append(label,buttons);return row;
}
const isPending=t=>t.approval_status==='pending';
const isApproved=t=>t.approval_status==='approved';
function updatePendingNotification(count){
  const n=Number(count)||0;manager.pendingCount=n;
  $('pendingCount').textContent=n;$('pendingApprovals').classList.toggle('has-pending',n>0);
  $('pendingApprovals').setAttribute('aria-pressed',String(manager.pendingOnly));
}
function stopApprovalPolling(){clearInterval(manager.approvalTimer);manager.approvalTimer=null}
function startApprovalPolling(){
  stopApprovalPolling();
  manager.approvalTimer=setInterval(async()=>{
    if(state.user?.role!=='admin'||$('adminPanel').hidden||document.hidden||manager.busy)return;
    const session=state.token;
    try{const data=await api('admin-pending');if(state.token===session&&!manager.busy)updatePendingNotification(data.pendingCount)}catch(e){if(e.status===401)stopApprovalPolling()}
  },30000);
}
function renderAdmin(){
  const teacherSearch=$('teacherSearch').value.toLowerCase(),roomSearch=$('roomSearch').value.toLowerCase();
  $('teacherListTitle').textContent=manager.pendingOnly?'Pending teachers':'Teachers';
  const visible=manager.teachers.filter(t=>(!manager.pendingOnly||isPending(t))&&t.name.toLowerCase().includes(teacherSearch));
  $('teacherCount').textContent=visible.length;$('roomCount').textContent=manager.rooms.length;
  $('pendingApprovals').setAttribute('aria-pressed',String(manager.pendingOnly));
  const teachers=$('adminTeachers'),rooms=$('adminRooms');teachers.replaceChildren();rooms.replaceChildren();
  for(const t of visible){
    const count=manager.rooms.filter(r=>r.teacher_id===t.id).length;
    let status,actions;
    if(isPending(t)||t.approval_status==='rejected'){
      status=isPending(t)?'Awaiting approval':'Rejected';
      const approve=adminButton('Approve',()=>reviewTeacher(t,true));approve.className+=' approve-action';
      actions=[approve];
      if(isPending(t))actions.push(adminButton('Reject',()=>reviewTeacher(t,false),true));
      else actions.push(adminButton('Delete',()=>deleteTeacher(t),true));
    }else{
      status=t.active?'Active':'Disabled';
      actions=[adminButton(t.active?'Disable':'Enable',()=>changeTeacher(t)),adminButton('Reset password',()=>resetTeacher(t)),adminButton('Delete',()=>deleteTeacher(t),true)];
    }
    const row=adminRow(t.name,status+' · '+count+' classroom'+(count===1?'':'s'),actions);
    if(isPending(t))row.className+=' pending';
    teachers.append(row);
  }
  if(!teachers.childNodes.length)teachers.append(element('p','muted',manager.pendingOnly?'No matching pending applications.':'No matching teachers.'));
  for(const r of manager.rooms.filter(r=>(r.title+' '+ownerName(r)).toLowerCase().includes(roomSearch)))
    rooms.append(adminRow(r.title,ownerName(r)+(r.deleting?' · Cleanup pending':''),[adminButton('Manage',()=>selectAdminRoom(r.id))],manager.selected===r.id));
  if(!rooms.childNodes.length)rooms.append(element('p','muted','No matching classrooms.'));
  renderAdminRoom();
}
function renderAdminRoom(){
  const room=manager.rooms.find(r=>r.id===manager.selected);$('adminRoomDetail').hidden=!room;if(!room)return;
  $('adminRoomTitle').textContent=room.title;$('adminRoomOwner').textContent=ownerName(room)+(room.deleting?' · Cleanup pending':'');
  const select=$('assignTeacher');select.replaceChildren(new Option('Select active teacher',''));
  manager.teachers.filter(t=>t.active&&isApproved(t)).forEach(t=>select.append(new Option(t.name,t.id)));select.value=manager.teachers.some(t=>t.id===room.teacher_id&&t.active&&isApproved(t))?room.teacher_id:'';
  $('adminAssign').disabled=room.deleting;$('assignTeacher').disabled=room.deleting;
  const boards=$('adminBoards');boards.replaceChildren();
  for(const b of manager.boards)boards.append(adminRow(b.title,b.deleting?'Cleanup pending':'Revision '+b.revision,[
    adminButton('Export JSON',()=>exportAdminBoard(room,b)),
    adminButton('Delete',()=>deleteAdminBoard(room,b),true)
  ]));
  if(!manager.boards.length)boards.append(element('p','muted','No boards in this classroom.'));
}
async function loadAdmin(){
  const data=await api('admin-overview');manager.teachers=data.teachers;manager.rooms=data.rooms;updatePendingNotification(data.pendingCount??manager.teachers.filter(isPending).length);
  if(!manager.rooms.some(r=>r.id===manager.selected)){manager.selected=null;manager.boards=[]}
  let limited=data.limited;
  if(manager.selected){const b=await api('admin-boards',{roomId:manager.selected});manager.boards=b.boards;limited=limited||b.limited}
  renderAdmin();adminStatus(limited?'Showing up to 1,000 records per list.':'Administration data loaded.');
}
async function adminRun(fn,success){
  if(manager.busy)return;manager.busy=true;
  $('adminPanel').setAttribute('aria-busy','true');adminStatus('Working…');
  try{await fn();await loadAdmin();if(success)adminStatus(success)}catch(e){adminStatus(e.message,true);if(e.status===401){stopApprovalPolling();sessionStorage.removeItem('bootcamp_session');state.token='';state.user=null;$('adminPanel').hidden=true;$('welcome').hidden=false;showMode('admin');$('loginError').textContent=e.message}}finally{manager.busy=false;$('adminPanel').removeAttribute('aria-busy')}
}
async function selectAdminRoom(id){
  if(manager.busy)return;manager.busy=true;adminStatus('Loading whiteboards…');
  try{const result=await api('admin-boards',{roomId:id});manager.selected=id;manager.boards=result.boards;renderAdmin();adminStatus(result.limited?'Showing up to 1,000 boards.':'Classroom selected.')}catch(e){adminStatus(e.message,true)}finally{manager.busy=false}
}
async function reviewTeacher(t,approve){
  if(!await askDialog({title:approve?'Approve teacher':'Reject teacher',message:approve?'Approve '+t.name+' to sign in and create classrooms?':'Reject the application from '+t.name+'? They will not be able to sign in.',submit:approve?'Approve':'Reject',danger:!approve}))return;
  await adminRun(()=>api(approve?'admin-approve-teacher':'admin-reject-teacher',{teacherId:t.id}),approve?'Teacher approved. They can now sign in.':'Teacher application rejected.');
}
async function changeTeacher(t){
  if(!await askDialog({title:t.active?'Disable teacher':'Enable teacher',message:t.active?'Disable '+t.name+' and revoke their current sessions? Their classrooms are preserved.':'Restore teacher sign-in for '+t.name+'?',submit:t.active?'Disable':'Enable',danger:t.active}))return;
  await adminRun(()=>api('admin-teacher-status',{teacherId:t.id,active:!t.active}),'Teacher access updated.');
}
async function resetTeacher(t){
  const password=await askDialog({title:'Reset teacher password',message:'Set a new password for '+t.name+'. Share it with the teacher privately.',label:'New password (12+ characters)',password:true,submit:'Reset'});
  if(!password)return;await adminRun(()=>api('admin-reset-password',{teacherId:t.id,password}),'Password reset; old sessions revoked.');
}
async function deleteTeacher(t){
  if(!await askDialog({title:'Delete teacher',message:'Permanently delete '+t.name+'? Classrooms must be reassigned or deleted first.',submit:'Delete teacher',danger:true}))return;
  await adminRun(()=>api('admin-delete-teacher',{teacherId:t.id}),'Teacher account deleted.');
}
async function deleteAdminBoard(r,b){
  if(!await askDialog({title:'Delete whiteboard',message:'Permanently delete “'+b.title+'” and its saved drawing data? Export a backup first if needed.',submit:'Delete board',danger:true}))return;
  await adminRun(()=>api('admin-delete-board',{roomId:r.id,boardId:b.id}),'Whiteboard deleted.');
}
async function exportAdminBoard(r,b){
  await adminRun(async()=>{const data=await api('admin-export-board',{roomId:r.id,boardId:b.id});download(new Blob([JSON.stringify({format:'bootcamp-whiteboard-v1',title:data.board.title,objects:data.objects},null,2)],{type:'application/json'}),safeName(data.board.title)+'.json')},'Board backup exported.');
}
$('adminDeleteRoom').onclick=async()=>{
  const r=manager.rooms.find(r=>r.id===manager.selected);if(!r)return;
  if(!await askDialog({title:'Delete classroom',message:'Permanently delete “'+r.title+'”, including all boards, chat messages and attachments? This cannot be undone.',submit:'Delete classroom',danger:true}))return;
  await adminRun(()=>api('admin-delete-class',{roomId:r.id}),'Classroom and associated content deleted.');
};
$('adminAssign').onclick=async()=>{
  const r=manager.rooms.find(r=>r.id===manager.selected),teacherId=$('assignTeacher').value,t=manager.teachers.find(x=>x.id===teacherId);if(!r||!t||r.teacher_id===teacherId)return;
  if(!await askDialog({title:'Assign classroom',message:'Transfer “'+r.title+'” to '+t.name+'? The previous teacher will lose access.',submit:'Assign'}))return;
  await adminRun(()=>api('admin-assign-class',{roomId:r.id,teacherId}),'Classroom ownership updated.');
};
$('pendingApprovals').onclick=()=>{if(manager.busy)return;manager.pendingOnly=!manager.pendingOnly;$('teacherSearch').value='';return adminRun(async()=>{},manager.pendingOnly?'Showing pending teacher applications.':'Showing all teachers.')};
$('adminRefresh').onclick=()=>adminRun(async()=>{},'Administration data refreshed.');
$('teacherSearch').oninput=renderAdmin;$('roomSearch').oninput=renderAdmin;
$('adminSignOut').onclick=()=>{if(manager.busy)return;stopApprovalPolling();manager.pendingOnly=false;manager.pendingCount=0;state.user=null;state.token='';sessionStorage.removeItem('bootcamp_session');manager.selected=null;manager.teachers=[];manager.rooms=[];manager.boards=[];$('adminPanel').hidden=true;$('welcome').hidden=false;showMode('admin')};
let lastRendered='';
function renderMessages(){
  const signature=state.messages.map(m=>m.message_id).join('|')+':'+teacher();if(signature===lastRendered&&$('messages').childNodes.length)return;lastRendered=signature;
  const container=$('messages'),scroll=$('chatScroll'),nearBottom=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<90;container.replaceChildren();
  if(!state.messages.length){container.append(element('div','chat-empty','No messages yet. Share an announcement, link or code snippet with the class.'));return}
  for(const m of state.messages){
    const card=element('article','message-card'),av=element('div','message-avatar '+(m.sender_role==='teacher'?'teacher':''),(m.display_name||'?').charAt(0).toUpperCase()),body=element('div','message-body'),meta=element('div','message-meta');meta.append(element('strong','',m.display_name));if(m.sender_role==='teacher')meta.append(element('span','role-tag','Teacher'));meta.append(element('span','',new Date(m.created_at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})));body.append(meta);
    if(m.kind==='file'){const button=element('button','file-card','↓ '+m.attachment_name);button.onclick=async()=>{try{download(await api('download',{roomId:state.room.id,messageId:m.message_id},true),m.attachment_name)}catch(e){fail(e)}};body.append(button)}
    else if(m.kind==='code'){body.append(element('pre','',m.body));const copy=element('button','message-action','Copy code');copy.onclick=()=>navigator.clipboard.writeText(m.body).then(()=>toast('Code copied.')).catch(()=>toast('Clipboard unavailable.'));body.append(copy)}
    else{const p=element('div','message-text');p.append(textWithLinks(m.body));body.append(p)}
    if(teacher()){const del=element('button','message-action','Delete');del.onclick=async()=>{if(!await askDialog({title:'Delete message',message:'Remove this message from the classroom?',submit:'Delete',danger:true}))return;try{await api('delete-message',{roomId:state.room.id,messageId:m.message_id});state.messages=state.messages.filter(x=>x.message_id!==m.message_id);renderMessages();await refresh()}catch(e){fail(e)}};body.append(del)}
    card.append(av,body);container.append(card);
  }
  if(nearBottom)scroll.scrollTop=scroll.scrollHeight;
}
$('olderMessages').onclick=async()=>{try{const first=state.messages[0];if(!first)return;const oldHeight=$('chatScroll').scrollHeight;const result=await api('older',{roomId:state.room.id,before:Number(first.sequence)});state.messages=[...result.messages,...state.messages];renderMessages();$('chatScroll').scrollTop=$('chatScroll').scrollHeight-oldHeight;$('olderMessages').hidden=result.messages.length<80}catch(e){fail(e)}};
$('messageForm').onsubmit=async e=>{e.preventDefault();const text=$('message').value.trim();if(!text||!state.room||state.chatSending||$('message').disabled)return;state.chatSending=true;$('sendMessage').disabled=true;try{await api('message',{roomId:state.room.id,kind:state.codeMode?'code':'text',text});$('message').value='';await refresh();$('chatScroll').scrollTop=$('chatScroll').scrollHeight}catch(e){fail(e)}finally{state.chatSending=false;$('sendMessage').disabled=$('message').disabled}};
$('message').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!e.repeat&&!state.chatSending&&!$('message').disabled)$('messageForm').requestSubmit()}});
$('codeMode').onclick=()=>{state.codeMode=!state.codeMode;$('codeMode').classList.toggle('active',state.codeMode);$('codeMode').setAttribute('aria-pressed',String(state.codeMode));$('message').placeholder=state.codeMode?'Paste your code…':'Message the class…'};
$('chatEnabled').onchange=async()=>{try{await api('settings',{roomId:state.room.id,enabled:$('chatEnabled').checked});await refresh()}catch(e){fail(e);$('chatEnabled').checked=!$('chatEnabled').checked}};
$('attach').onclick=()=>$('attachInput').click();$('attachInput').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f||!state.room)return;if(f.size>5*1024*1024){toast('Attachment limit is 5 MB. Share a link for larger files.');return}try{toast('Uploading attachment…');const base64=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=reject;r.readAsDataURL(f)});await api('upload',{roomId:state.room.id,name:f.name,base64});await refresh();toast('File shared.')}catch(err){fail(err)}};
document.querySelectorAll('[data-tool]').forEach(b=>b.onclick=()=>board.setTool(b.dataset.tool));
$('strokeColor').oninput=e=>board.color=e.target.value;$('strokeWidth').onchange=e=>board.stroke=Number(e.target.value);document.querySelectorAll('[data-color]').forEach(b=>b.onclick=()=>{board.color=b.dataset.color;$('strokeColor').value=board.color});
$('undo').onclick=()=>board.undo();$('redo').onclick=()=>board.redo();$('deleteObject').onclick=()=>board.remove();$('clearBoard').onclick=async()=>{if(await askDialog({title:'Clear whiteboard',message:'Clear all objects? You can undo this change.',submit:'Clear board',danger:true}))board.clear()};
$('zoomOut').onclick=()=>board.setZoom(board.zoom/1.2);$('zoomIn').onclick=()=>board.setZoom(board.zoom*1.2);$('zoomReset').onclick=()=>board.reset();$('fit').onclick=()=>board.fit();
$('addImage').onclick=()=>$('imageInput').click();$('imageInput').onchange=async e=>{const f=e.target.files[0];e.target.value='';try{if(f)await board.addImage(f)}catch(err){fail(err)}};
$('importJson').onclick=()=>$('jsonInput').click();$('jsonInput').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;try{if(f.size>2_000_000)throw Error('JSON file is too large.');const data=JSON.parse(await f.text());if(data.format!=='bootcamp-whiteboard-v1'||!Array.isArray(data.objects)||data.objects.length>1500)throw Error('Invalid Bootcamp whiteboard file.');if(data.objects.some(o=>!o||typeof o.id!=='string'||!['pen','rect','ellipse','arrow','text','sticky','image','code'].includes(o.type)||![o.x,o.y,o.w,o.h,o.stroke].every(n=>Number.isFinite(n))||!/^#[0-9a-f]{6}$/i.test(o.color)||o.type==='image'&&!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(o.src||'')||o.type==='pen'&&(!Array.isArray(o.points)||o.points.length>12000||o.points.some(p=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)))||['text','sticky','code'].includes(o.type)&&typeof o.text!=='string'))throw Error('Invalid board objects.');if(!board.objects.length||await askDialog({title:'Import whiteboard',message:'Replace current objects with this imported board?',submit:'Replace',danger:true}))board.import(data.objects)}catch(err){fail(err)}};
document.addEventListener('keydown',e=>{if(document.querySelector('dialog[open]'))return;if(e.key==='Escape'){document.body.classList.remove('present');$('exitPresent').hidden=true;return}if($('workspace').hidden||['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)||$('textDialog').open)return;if(e.code==='Space'){e.preventDefault();board.space=true;return}if(!editable())return;const key=e.key.toLowerCase();if((e.ctrlKey||e.metaKey)&&key==='z'){e.preventDefault();e.shiftKey?board.redo():board.undo();return}if((e.ctrlKey||e.metaKey)&&key==='y'){e.preventDefault();board.redo();return}if((e.ctrlKey||e.metaKey)&&key==='s'){e.preventDefault();saveNow().catch(fail);return}if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();board.remove();return}const map={v:'select',p:'pen',r:'rect',o:'ellipse',a:'arrow',t:'text',n:'sticky',e:'eraser',h:'pan'};if(map[key])board.setTool(map[key])});
document.addEventListener('keyup',e=>{if(e.code==='Space')board.space=false});window.addEventListener('blur',()=>board.space=false);
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(state.pollTimer);else if(state.room&&!state.paused&&!state.demo){refresh().catch(fail);schedulePoll()}});
window.addEventListener('beforeunload',e=>{if(state.dirty){e.preventDefault();e.returnValue=''}});
showMode('student');if(joinInvite)$('name').focus();window.addEventListener('hashchange',()=>{if(inviteCodeFromUrl()!==joinInvite)location.reload()});
try{const saved=JSON.parse(sessionStorage.getItem('bootcamp_session')||'null');if(saved?.token&&saved.user&&(!joinInvite||saved.user.role==='student'&&saved.invite===joinInvite)){state.token=saved.token;state.user=saved.user;enter(saved.user.roomId).catch(e=>{state.user=null;state.token='';sessionStorage.removeItem('bootcamp_session');$('workspace').hidden=true;$('welcome').hidden=false;$('loginError').textContent=e.message})}}catch{}
