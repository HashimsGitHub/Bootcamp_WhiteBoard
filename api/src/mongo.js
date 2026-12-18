'use strict';
const {T,COLLECTION,AppError,MAX_FILE}=require('./core');
const NAMES=Object.freeze({...T,scenes:COLLECTION,media:'attachments',counters:'counters'});
const COLLECTIONS=new Set(Object.values(NAMES));
const fail=(status,message)=>{throw new AppError(status,message)};
function mongoFilter(where){
  const result={};
  for(const [key,value] of Object.entries(where||{})){
    if(!/^[a-z_][a-z0-9_]*$/i.test(key))fail(400,'Invalid database filter.');
    if(value!==null&&typeof value==='object'){
      if(Array.isArray(value)||Object.keys(value).length!==1||!('lt'in value||'ne'in value))fail(400,'Invalid database filter.');
      result[key]='lt'in value?{$lt:value.lt}:{$ne:value.ne};
    }else result[key]=value;
  }
  return result;
}
function makeMongoAdapter(db){
  function collection(name){if(!COLLECTIONS.has(name))fail(400,'Unknown collection.');return db.collection(name)}
  async function operation(fn){
    try{return await fn()}catch(e){
      if(e instanceof AppError)throw e;
      // Do not expose provider errors, credentials, hosts, or connection strings.
      if(e?.code===11000)fail(409,'A matching record already exists. Please retry.');
      fail(503,'MongoDB operation failed. Check Atlas connectivity and database access.');
    }
  }
  return {
    async count(table,where={}){return operation(()=>collection(table).countDocuments(mongoFilter(where)))},
    async select(table,where={},options={}){return operation(async()=>{
      let cursor=collection(table).find(mongoFilter(where),{projection:{_id:0}});
      if(options.orderBy)cursor=cursor.sort({[options.orderBy]:options.order==='desc'?-1:1});
      return cursor.limit(Math.min(1000,Math.max(1,options.limit||100))).toArray();
    })},
    async insert(table,row){return operation(async()=>{
      let doc={...row};
      if(table===T.messages){
        const counter=await collection(NAMES.counters).findOneAndUpdate({_id:'message_sequence'},{$inc:{value:1}},{upsert:true,returnDocument:'after',includeResultMetadata:false});
        if(!counter||!Number.isSafeInteger(counter.value))fail(503,'Could not allocate message sequence.');
        doc.sequence=counter.value;
      }
      await collection(table).insertOne(doc);
      return {success:true};
    })},
    async update(table,where,set){return operation(async()=>{
      if(!Object.keys(where||{}).length)fail(400,'Update filter required.');
      const r=await collection(table).updateOne(mongoFilter(where),{$set:set});return r.matchedCount;
    })},
    async remove(table,where){return operation(async()=>{
      if(!Object.keys(where||{}).length)fail(400,'Delete filter required.');
      await collection(table).deleteOne(mongoFilter(where));return {success:true};
    })},
    async setHand(roomId,studentId,name,raised){return operation(async()=>{
      const filter={classroom_id:roomId,student_id:studentId};
      if(!raised){await collection(T.hands).deleteOne(filter);return;}
      const at=new Date();
      await collection(T.hands).updateOne(filter,{$set:{name,raised_at:at,expires_at:new Date(at.getTime()+2*3600_000)}},{upsert:true});
    })},
    async purgeBoard(roomId,boardId){return operation(async()=>{
      await collection(NAMES.scenes).deleteMany({board_id:boardId});
      await collection(T.boards).deleteOne({id:boardId,classroom_id:roomId});
    })},
    async purgeRoom(roomId){return operation(async()=>{
      const boards=await collection(T.boards).find({classroom_id:roomId},{projection:{_id:0,id:1}}).toArray();
      // Legacy scenes did not store classroom_id; clean them via their board IDs too.
      if(boards.length)await collection(NAMES.scenes).deleteMany({board_id:{$in:boards.map(b=>b.id)}});
      await collection(NAMES.scenes).deleteMany({classroom_id:roomId});
      await collection(T.messages).deleteMany({classroom_id:roomId});
      await collection(T.hands).deleteMany({classroom_id:roomId});
      // Attachment filenames historically embed the classroom UUID, including orphaned files.
      await collection(NAMES.media).deleteMany({_id:new RegExp('^bootcamp_wb_'+roomId+'_')});
      await collection(T.boards).deleteMany({classroom_id:roomId});
      await collection(T.rooms).deleteOne({id:roomId});
    })},
    async removeMedia(filename){return operation(()=>collection(NAMES.media).deleteOne({_id:filename}))},
    async getScene(docId){return operation(()=>collection(NAMES.scenes).findOne({_id:docId},{projection:{_id:0}}))},
    async putScene(docId,data){return operation(async()=>{await collection(NAMES.scenes).insertOne({...data,_id:docId});return {success:true}})},
    async removeScene(docId){return operation(()=>collection(NAMES.scenes).deleteOne({_id:docId}))},
    async putMedia(filename,contentType,base64){return operation(async()=>{
      const bytes=Buffer.from(base64,'base64');if(bytes.length>MAX_FILE)fail(413,'File exceeds the application limit.');
      await collection(NAMES.media).insertOne({_id:filename,contentType,content:bytes,created_at:new Date()});return {success:true};
    })},
    async getMedia(filename){return operation(async()=>{
      const doc=await collection(NAMES.media).findOne({_id:filename});
      if(!doc)fail(404,'Attachment not found.');
      const bytes=Buffer.isBuffer(doc.content)?doc.content:Buffer.from(doc.content.value());
      if(bytes.length>MAX_FILE)fail(413,'File exceeds the application limit.');
      return bytes;
    })},
  };
}
async function ensureIndexes(db){
  // Version 2.0 allowed open registration. Move previously unreviewed accounts into the
  // approval queue without deleting account credentials, classroom ownership, or content.
  await db.collection(T.teachers).updateMany({approval_status:{$exists:false}},{$set:{approval_status:'pending',active:false}});
  await Promise.all([
    db.collection(T.rooms).createIndexes([{key:{id:1},unique:true},{key:{join_code_hash:1},unique:true},{key:{created_at:-1}},{key:{teacher_id:1,created_at:-1}}]),
    db.collection(T.boards).createIndexes([{key:{id:1},unique:true},{key:{classroom_id:1,updated_at:-1}}]),
    db.collection(T.messages).createIndexes([{key:{message_id:1},unique:true},{key:{sequence:1},unique:true},{key:{classroom_id:1,sequence:-1}}]),
    db.collection(T.teachers).createIndexes([{key:{id:1},unique:true},{key:{name_key:1},unique:true},{key:{created_at:-1}},{key:{approval_status:1,created_at:-1}}]),
    db.collection(T.hands).createIndexes([{key:{classroom_id:1,student_id:1},unique:true},{key:{classroom_id:1,raised_at:1}},{key:{expires_at:1},expireAfterSeconds:0}]),
    db.collection(NAMES.scenes).createIndexes([{key:{board_id:1}},{key:{classroom_id:1}}])
  ]);
}
let cached;
async function connectMongo(uri,dbName='bootcamp_whiteboard',ClientOverride){
  if(typeof uri!=='string'||!/^mongodb(?:\+srv)?:\/\//.test(uri))fail(503,'MONGODB_URI is not configured. Add the connection string in Azure environment variables.');
  if(!/^[A-Za-z0-9_-]{1,63}$/.test(dbName))fail(503,'MONGODB_DB is invalid.');
  if(!cached){
    const promise=(async()=>{
      const Client=ClientOverride||require('mongodb').MongoClient;
      const client=new Client(uri,{
        maxPoolSize:8,minPoolSize:0,maxConnecting:2,maxIdleTimeMS:60000,
        serverSelectionTimeoutMS:10000,connectTimeoutMS:10000,waitQueueTimeoutMS:5000,
        retryReads:true,retryWrites:true,promoteBuffers:true
      });
      try{
        await client.connect();
        const db=client.db(dbName);
        await ensureIndexes(db);
        return makeMongoAdapter(db);
      }catch{
        await client.close().catch(()=>{});
        fail(503,'Cannot connect to MongoDB Atlas. Check MongoDB credentials, cluster status, database privileges and Atlas Network Access.');
      }
    })();
    cached=promise;
    promise.catch(()=>{if(cached===promise)cached=null});
  }
  return cached;
}
module.exports={makeMongoAdapter,connectMongo,mongoFilter,NAMES,ensureIndexes};
