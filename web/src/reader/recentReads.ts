import {storageKey as scopedKey} from '../libraryScope';
export const viewNames={'':'知识卡片',source:'原文',translation:'中文译文','reading-note':'阅读笔记'};
type RecentRead={doc_id:string;view:keyof typeof viewNames;at:string};
const key='wiki.recentReads';
export function recentReads():RecentRead[]{
  try {
    const rows=JSON.parse(localStorage.getItem(scopedKey(key))||'[]');
    return Array.isArray(rows)?rows.filter(row=>row&&typeof row.doc_id==='string'&&Object.hasOwn(viewNames,row.view)&&Number.isFinite(Date.parse(row.at))):[];
  } catch {return [];}
}
export function recordRead(doc_id:string,view:RecentRead['view']){
  const rows=[{doc_id,view,at:new Date().toISOString()},...recentReads().filter(row=>row.doc_id!==doc_id)];
  try {localStorage.setItem(scopedKey(key),JSON.stringify(rows.slice(0,20)));} catch {/* Storage is optional. */}
}
export function readingProgress(read:RecentRead){
  if(read.view==='reading-note')return '';
  try {
    const fraction=JSON.parse(localStorage.getItem(scopedKey('wiki.readingPosition.doc:'+read.doc_id+':'+(read.view||'card')))||'null')?.fraction;
    return !Number.isFinite(fraction)||fraction<=0?'':fraction>=0.95?'已读完':Math.round(fraction*100)+'%';
  } catch {return '';}
}
