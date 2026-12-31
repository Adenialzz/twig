import {useEffect,useState} from 'react';
import {api,errorMessage,isAbort} from './api';
import type {Library,Route} from './types';

export interface SearchHit {doc_id:string;score:number;snippet:string;highlights:[number,number][]}
const EMPTY:SearchHit[]=[];
export function useSearch(library:Library|undefined,route:Route) {
  const q=(route.q||'').trim();
  const params=new URLSearchParams({q,topic:route.topic||'',type:route.type||'',collection:route.collection||''});
  const key=params.toString();
  const [state,setState]=useState<{key:string;library:Library|undefined;hits:SearchHit[];error:string}>();
  useEffect(()=>{
    if(!q)return;
    const abort=new AbortController();
    void api<{results:SearchHit[]}>('/api/search?'+key,undefined,abort.signal)
      .then(data=>{if(!abort.signal.aborted)setState({key,library,hits:data.results,error:''});})
      .catch(error=>{if(!isAbort(error))setState({key,library,hits:[],error:errorMessage(error)});});
    return ()=>abort.abort();
  },[key,q,library]);
  const current=state?.key===key&&state.library===library?state:undefined;
  return {hits:current?.hits||EMPTY,loading:!!q&&!current,error:q?current?.error||'':''};
}
