import {api,ApiError} from '../api';
import type {AgentState} from '../types';

interface Append {
  thread_id:string;
  turn:string;
  item:string;
  field:'text'|'aggregatedOutput';
  text:string;
}
interface Delta {
  base:number;
  revision:number;
  updated:Record<string,number>;
  appends:Append[];
}

// Never mutate a snapshot that React may still be rendering. A missing target
// means the local baseline is stale; replace it via GET rather than guessing.
export function applyDelta(state:AgentState,change:Delta):AgentState {
  if(change.base!==state.revision||!Number.isSafeInteger(change.revision)||change.revision<=change.base)
    throw new Error('工作台版本不连续');
  const sessions=state.sessions.map(session=>Object.hasOwn(change.updated,session.id)
    ?{...session,updated_at:change.updated[session.id]}:session).sort((a,b)=>b.updated_at-a.updated_at);
  let thread=state.thread;
  if(change.appends.length){
    if(!thread)throw new Error('缺少会话');
    thread={...thread,turns:[...thread.turns]};
    const copied=new Set<number>();
    for(const op of change.appends){
      const index=thread.turns.findIndex(t=>t.id===op.turn);
      if(op.thread_id!==thread.id||index<0||typeof op.text!=='string')throw new Error('会话或轮次已变化');
      if(!copied.has(index)){
        const turn=thread.turns[index];
        thread.turns[index]={...turn,items:[...turn.items]};
        copied.add(index);
      }
      const items=thread.turns[index].items;
      const i=items.findIndex(item=>item.id===op.item);
      const item=items[i];
      if(op.field==='text'&&(item?.type==='agentMessage'||item?.type==='plan')){
        items[i]={...item,text:(item.text||'')+op.text};
      }else if(op.field==='aggregatedOutput'&&item?.type==='commandExecution'){
        items[i]={...item,aggregatedOutput:(item.aggregatedOutput||'')+op.text};
      }else throw new Error('消息已变化');
    }
  }
  return {...state,thread,sessions,revision:change.revision};
}

const WATCHDOG_MS=35000;
const RETRY_MS=30000;

function delay(ms:number,signal:AbortSignal){
  return new Promise<void>(resolve=>{
    function done(){
      window.clearTimeout(timer);
      signal.removeEventListener('abort',done);
      resolve();
    }
    const timer=window.setTimeout(done,ms);
    signal.addEventListener('abort',done,{once:true});
  });
}

function subscribe(query:URLSearchParams,initial:AgentState,signal:AbortSignal,publish:(state:AgentState)=>void){
  return new Promise<void>(resolve=>{
    let source:EventSource;
    try{source=new EventSource('/api/agent/events?'+query);}
    catch{resolve();return;}
    let state=initial;
    let stopped=false;
    let timer:number;
    const stop=()=>{
      if(stopped)return;
      stopped=true;
      window.clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      source.close();
      resolve();
    };
    const heartbeat=()=>{
      if(stopped)return;
      window.clearTimeout(timer);
      timer=window.setTimeout(stop,WATCHDOG_MS);
    };
    function receive(event:MessageEvent){
      if(stopped)return;
      try{
        const payload=JSON.parse(event.data);
        const next:AgentState=event.type==='delta'?applyDelta(state,payload):payload;
        if(next.stream_id!==state.stream_id||next.thread?.id!==initial.thread?.id||
            !Number.isSafeInteger(next.revision)||next.revision<=state.revision)return stop();
        state=next;
        heartbeat();
        publish(state);
      }catch{stop();}
    }
    signal.addEventListener('abort',stop,{once:true});
    source.addEventListener('state',receive);
    source.addEventListener('delta',receive);
    source.addEventListener('ping',heartbeat);
    source.addEventListener('reset',stop);
    source.onerror=stop;
    heartbeat();
  });
}

export async function watchAgent(threadId:string|undefined,signal:AbortSignal,publish:(state:AgentState)=>void){
  const query=new URLSearchParams();
  if(threadId)query.set('thread_id',threadId);
  let retryAt=0;
  let failures=0;
  while(!signal.aborted){
    let next:AgentState;
    try{
      next=await api<AgentState>('/api/agent/state?'+query,undefined,signal);
    }catch(error){
      if(signal.aborted)return;
      // Give a restarting backend time to come back. Never retry writes,
      // authentication errors, or a deleted session.
      const transient=error instanceof TypeError||error instanceof ApiError&&error.status>=500;
      if(!retryAt||!transient||failures>=4)throw error;
      query.delete('after');
      await delay(500*2**failures++,signal);
      continue;
    }
    failures=0;
    if(signal.aborted)return;
    publish(next);
    if(signal.aborted)return;
    query.set('after',String(next.revision));
    if(next.stream_id&&typeof EventSource!=='undefined'&&Date.now()>=retryAt){
      const streamQuery=new URLSearchParams(query);
      streamQuery.set('stream_id',next.stream_id);
      await subscribe(streamQuery,next,signal,publish);
      // A server restart can reset the revision counter. Always get a new
      // baseline before falling back to long polling or retrying the stream.
      query.delete('after');
      retryAt=Date.now()+RETRY_MS;
    }
  }
}
