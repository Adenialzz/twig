import {useCallback,useEffect,useState} from 'react';
import {api,ApiError,errorMessage,isAbort} from '../api';
import {watchAgent} from './agentStream';
import type {AgentState,Runtime} from '../types';

export function useAgent(threadId:string|undefined,preferred:Runtime,onDeleted:(id:string)=>void) {
  const [data,setData]=useState<AgentState>();
  const [error,setError]=useState('');
  const [codexError,setCodexError]=useState('');
  const [attempt,setAttempt]=useState(0);
  const retry=useCallback(()=>setAttempt(value=>value+1),[]);
  useEffect(()=>{
    const abort=new AbortController();
    // 切换会话时保留侧边栏与连接元数据，仅清空旧对话正文，避免整页闪烁
    setData(prev=>prev?{...prev,thread:prev.thread?.id===threadId?prev.thread:undefined,requests:[]}:undefined);
    setError('');
    void watchAgent(threadId,abort.signal,next=>{
      setData(next);
      if(next.connected)setCodexError('');
    }).catch(error=>{
      if(abort.signal.aborted||isAbort(error))return;
      if(threadId&&error instanceof ApiError&&error.status===404)onDeleted(threadId);
      else setError('状态读取失败：'+errorMessage(error));
    });
    return ()=>abort.abort();
  },[threadId,attempt,onDeleted]);
  const runtime=threadId?data?.sessions.find(s=>s.id===threadId)?.runtime??(data?'codex':undefined):preferred;
  useEffect(()=>{
    setCodexError('');
    if(runtime!=='codex')return;
    const abort=new AbortController();
    void api('/api/agent/connect',{},abort.signal).catch(err=>{
      if(!abort.signal.aborted)setCodexError('连接失败：'+errorMessage(err));
    });
    return ()=>abort.abort();
  },[runtime,attempt]);
  const loadingThread=!!threadId&&data?.thread?.id!==threadId;
  return {data,loadingThread,error:error||(runtime==='codex'?codexError:''),retry};
}
