import type {Library,Skill,WorkspaceDirEntry} from '../types';
import type {SearchHit} from '../useSearch';

export interface Reference extends Skill {rank:number; positions:number[]}

function match(value:string,q:string){
  const text=value.toLowerCase();
  const at=text.indexOf(q);
  if(at>=0)return {rank:text===q?0:at===0?1:2,positions:Array.from({length:q.length},(_,i)=>at+i)};
  const words=q.split(/\s+/);
  if(words.every(w=>text.includes(w)))return {rank:3,positions:words.flatMap(w=>Array.from({length:w.length},(_,i)=>text.indexOf(w)+i))};
  const positions:number[]=[];
  let cursor=0;
  for(const c of words.join('')){
    const i=text.indexOf(c,cursor);
    if(i<0)return;
    positions.push(i);
    cursor=i+1;
  }
  return {rank:4,positions};
}

export function references(query:string,wiki:Library|undefined,entries:WorkspaceDirEntry[],hits:SearchHit[]){
  const q=query.trim().toLowerCase();
  const results:Reference[]=[];
  function add(name:string,path:string,description:string,alias?:string){
    let result=match(name,q);
    if(alias&&q){
      const other=match(alias,q);
      if(other&&(!result||other.rank<result.rank)){
        const offset=name.lastIndexOf(alias);
        result={rank:other.rank,positions:offset<0?[]:other.positions.map(i=>i+offset)};
      }
    }
    if(result)results.push({name,path,description,...result});
    return !!result;
  }
  if(wiki){
    const fallback=new Map<string,string>();
    for(const doc of q?wiki.documents:wiki.documents.slice(0,6)){
      if(!add(doc.title,'资料 '+doc.doc_id,'资料'))fallback.set(doc.doc_id,doc.title);
    }
    for(const t of q?wiki.topics:wiki.topics.slice(0,4))add(t.name,'主题 '+t.slug,'主题',t.slug);
    for(const c of q?wiki.collections:wiki.collections.slice(0,4))add(c.name,'资料集 '+c.name,'资料集');
    for(const hit of hits){
      const name=fallback.get(hit.doc_id);
      if(name)results.push({name,path:'资料 '+hit.doc_id,description:'资料 · 正文匹配',rank:5,positions:[]});
    }
  }
  for(const f of entries)add(f.path,f.path,f.kind==='dir'?'目录':'文件',f.name);
  if(q)results.sort((a,b)=>a.rank-b.rank||(a.rank===5?0:a.name.length-b.name.length));
  return results.slice(0,20);
}
