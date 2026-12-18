'use strict';
const {T}=require('../api/src/core');
function memoryDB(){
  const tables={ [T.rooms]:[],[T.boards]:[],[T.messages]:[] },docs=new Map(),media=new Map();let seq=0;
  const match=(row,where)=>Object.entries(where).every(([k,v])=>typeof v==='object'?('lt'in v?row[k]<v.lt:'gte'in v?row[k]>=v.gte:false):row[k]===v);
  return {tables,docs,
    async select(t,where={},opts={}){const rows=tables[t].filter(r=>match(r,where));const k=opts.orderBy;if(k)rows.sort((a,b)=>(a[k]===b[k]?0:a[k]>b[k]?1:-1)*(opts.order==='desc'?-1:1));return structuredClone(rows.slice(0,opts.limit||100))},
    async insert(t,row){const data=structuredClone(row);if(t===T.messages)data.sequence=++seq;tables[t].push(data);return {success:true}},
    async update(t,where,set){let n=0;for(const row of tables[t])if(match(row,where)){Object.assign(row,structuredClone(set));n++}return n},
    async remove(t,where){tables[t]=tables[t].filter(row=>!match(row,where));return {success:true}},
    async putScene(id,data){docs.set(id,structuredClone(data));return {success:true}},async getScene(id){return structuredClone(docs.get(id)||null)},async removeScene(id){docs.delete(id)},
    async putMedia(name,type,b64){media.set(name,Buffer.from(b64,'base64'));return {success:true}},async getMedia(name){return media.get(name)}
  }
}
module.exports={memoryDB}
