'use strict';
const {app}=require('@azure/functions');
const {makeApp,sessionAuthorization}=require('./core');
const {connectMongo}=require('./mongo');
let handlerPromise;
function getHandler(){
  if(!handlerPromise){
    handlerPromise=connectMongo(process.env.MONGODB_URI,process.env.MONGODB_DB||'bootcamp_whiteboard')
      .then(db=>makeApp(db,{secret:process.env.SESSION_SECRET,adminPassword:process.env.ADMIN_PASSWORD}))
      .catch(err=>{handlerPromise=null;throw err});
  }
  return handlerPromise;
}
app.http('classroom',{
  route:'classroom/{action}',methods:['POST'],authLevel:'anonymous',
  handler:async(request,context)=>{
    const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    try{
      if(request.params.action==='health')return {jsonBody:{ok:true},headers};
      const handler=await getHandler();
      const length=Number(request.headers.get('content-length')||0);
      if(length>8*1024*1024)return {status:413,jsonBody:{error:'Request is too large.'},headers};
      let body;try{body=await request.json()}catch{return {status:400,jsonBody:{error:'Invalid JSON.'},headers}}
      if(!body||typeof body!=='object'||Array.isArray(body))return {status:400,jsonBody:{error:'Invalid request.'},headers};
      const result=await handler(request.params.action,body,sessionAuthorization(request.headers),(request.headers.get('x-forwarded-for')||'unknown').split(',')[0]);
      if(result.binary)return {body:new Uint8Array(result.binary),headers:{...headers,'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="download"'}};
      return {jsonBody:result,headers};
    }catch(e){
      if(!e.status)context.error('Classroom API unexpected error:',e.name);
      return {status:e.status||500,jsonBody:{error:e.status?e.message:'Unexpected server error.'},headers};
    }
  }
});
