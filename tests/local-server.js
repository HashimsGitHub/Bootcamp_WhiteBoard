'use strict';
// Local-only HTTP server for integration tests and demo. No EasyDB access.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {makeApp,sessionAuthorization}=require('../api/src/core');const {memoryDB}=require('./memory-db');
const handler=makeApp(memoryDB(),{secret:'local-demo-only-never-deploy-this-secret',adminPassword:'local-demo-admin'});
const root=path.resolve(__dirname,'../web');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json'};
http.createServer(async(req,res)=>{
  try{const u=new URL(req.url,'http://localhost');if(u.pathname.startsWith('/api/classroom/')){
    let raw='';for await(const c of req){raw+=c;if(raw.length>8*1024*1024)throw Error('Request too large')}
    const data=await handler(u.pathname.split('/').pop(),JSON.parse(raw||'{}'),sessionAuthorization(req.headers),'local');
    if(data.binary){res.writeHead(200,{'Content-Type':'application/octet-stream'});return res.end(data.binary)}
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify(data));
  }
  const file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':u.pathname));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end('Not found')}
  res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});fs.createReadStream(file).pipe(res)
  }catch(e){res.writeHead(e.status||500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}))}
}).listen(Number(process.env.PORT)||4173,'127.0.0.1',()=>console.log('Local memory-only test: http://127.0.0.1:4173 — administrator password: local-demo-admin; register a teacher'));
