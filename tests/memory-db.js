'use strict';
const {T,AppError}=require('../api/src/core');
function memoryDB(){
  const tables={ [T.rooms]:[],[T.boards]:[],[T.messages]:[],[T.teachers]:[],[T.hands]:[] },docs=new Map(),media=new Map();let seq=0;
  const match=(row,where)=>Object.entries(where).every(([k,v])=>v&&typeof v==='object'?('lt'in v?row[k]<v.lt:'ne'in v?row[k]!==v.ne:false):row[k]===v);
  return {tables,docs,media,
    async count(t,where={}){return tables[t].filter(r=>match(r,where)).length},
    async select(t,where={},opts={}){const rows=tables[t].filter(r=>match(r,where));const k=opts.orderBy;if(k)rows.sort((a,b)=>(a[k]===b[k]?0:a[k]>b[k]?1:-1)*(opts.order==='desc'?-1:1));return structuredClone(rows.slice(0,opts.limit||100))},
    async insert(t,row){const data=structuredClone(row);if(t===T.teachers&&tables[t].some(x=>x.name_key===row.name_key))throw new AppError(409,'Teacher name already registered.');if(t===T.messages)data.sequence=++seq;tables[t].push(data);return {success:true}},
    async update(t,where,set){let n=0;for(const row of tables[t])if(match(row,where)){Object.assign(row,structuredClone(set));n++}return n},
    async remove(t,where){tables[t]=tables[t].filter(row=>!match(row,where));return {success:true}},
    async setHand(roomId,studentId,name,raised){tables[T.hands]=tables[T.hands].filter(x=>x.classroom_id!==roomId||x.student_id!==studentId);if(raised)tables[T.hands].push({classroom_id:roomId,student_id:studentId,name,raised_at:new Date()})},
    async purgeBoard(roomId,boardId){for(const [id,b] of docs)if(b.board_id===boardId)docs.delete(id);tables[T.boards]=tables[T.boards].filter(b=>b.id!==boardId||b.classroom_id!==roomId)},
    async purgeRoom(roomId){const ids=tables[T.boards].filter(b=>b.classroom_id===roomId).map(b=>b.id);for(const [id,b] of docs)if(ids.includes(b.board_id)||b.classroom_id===roomId)docs.delete(id);for(const name of media.keys())if(name.startsWith('bootcamp_wb_'+roomId+'_'))media.delete(name);for(const table of [T.boards,T.messages,T.hands])tables[table]=tables[table].filter(x=>x.classroom_id!==roomId);tables[T.rooms]=tables[T.rooms].filter(x=>x.id!==roomId)},
    async removeMedia(name){media.delete(name)},
    async putScene(id,data){docs.set(id,structuredClone(data));return {success:true}},async getScene(id){return structuredClone(docs.get(id)||null)},async removeScene(id){docs.delete(id)},
    async putMedia(name,type,b64){media.set(name,Buffer.from(b64,'base64'));return {success:true}},async getMedia(name){return media.get(name)}
  }
}
module.exports={memoryDB}
