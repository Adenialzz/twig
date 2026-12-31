import {useEffect,useState} from 'react';
import {api,errorMessage,isAbort} from '../api';
import type {Annotation} from './annotations';
type RecentSummary={doc_id:string;excerpt:string;updated_at:string};
type Activity={kind:'annotation';item:RecentAnnotation}|{kind:'summary';item:RecentSummary};
const activityTime=(entry:Activity)=>entry.item.updated_at||(entry.kind==='annotation'?entry.item.created_at:'');
type RecentAnnotation=Annotation & {key:string;created_at:string;updated_at?:string};
export function useRecentActivity(){
  const [items,setItems]=useState<Activity[]>(),[error,setError]=useState(''),[reload,setReload]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();setError('');
    Promise.all([api<RecentAnnotation[]>('/api/annotations/recent',undefined,abort.signal),api<RecentSummary[]>('/api/summaries/recent',undefined,abort.signal)])
      .then(([annotations,summaries])=>setItems([...annotations.map(item=>({kind:'annotation' as const,item})),...summaries.map(item=>({kind:'summary' as const,item}))].sort((a,b)=>Date.parse(activityTime(b))-Date.parse(activityTime(a))))).catch(e=>{if(!isAbort(e))setError(errorMessage(e));});
    return ()=>abort.abort();
  },[reload]);
  return {items,error,reload:()=>setReload(n=>n+1)};
}
