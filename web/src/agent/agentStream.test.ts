import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {AgentState} from '../types';
import {applyDelta,watchAgent} from './agentStream';

function snapshot():AgentState{
  return {revision:4,stream_id:'boot1',connected:true,active:['a'],requests:[],
    sessions:[{id:'a',title:'A',state:'running',updated_at:2},{id:'b',title:'B',state:'running',updated_at:1}],
    thread:{id:'a',turns:[{id:'1',status:'inProgress',items:[
      {id:'m',type:'agentMessage',text:'你'},
      {id:'p',type:'plan',text:''},
      {id:'c',type:'commandExecution',command:'echo',status:'inProgress'}
    ]}]}};
}
const op={thread_id:'a',turn:'1',item:'m',field:'text' as const,text:'好'};
const change={base:4,revision:5,updated:{a:3},appends:[op]};

it('merges batched output without changing the React snapshot',()=>{
  const prev=snapshot();
  const next=applyDelta(prev,{base:4,revision:9,updated:{a:3,b:4},appends:[
    op,{...op,text:'！'},{...op,item:'p',text:'计划'},{...op,item:'c',field:'aggregatedOutput',text:'stdout'}
  ]});
  expect(next.thread?.turns[0].items).toMatchObject([{text:'你好！'},{text:'计划'},{aggregatedOutput:'stdout'}]);
  expect(next.sessions.map(s=>s.id)).toEqual(['b','a']);
  expect(prev).toEqual(snapshot());
  expect(applyDelta(prev,{...change,appends:[],updated:{b:4}}).thread).toBe(prev.thread);
});

it('rejects stale or cross-thread changes',()=>{
  for(const patch of [{base:3},{revision:4},{appends:[{...op,thread_id:'b'}]},{appends:[{...op,item:'deleted'}]}]){
    expect(()=>applyDelta(snapshot(),{...change,...patch})).toThrow();
  }
});

class Stream extends EventTarget{
  static instances:Stream[]=[];
  onerror?:()=>void;
  close=vi.fn();
  constructor(readonly url:string){super();Stream.instances.push(this);}
  send(type:string,data:unknown){this.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(data)}));}
}
const get=vi.fn();
beforeEach(()=>{
  vi.useFakeTimers();
  get.mockReset().mockResolvedValueOnce(Response.json(snapshot()));
  Stream.instances=[];
  vi.stubGlobal('EventSource',Stream);
  vi.stubGlobal('fetch',get);
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

it('closes on navigation and ignores late events',async()=>{
  const abort=new AbortController(), publish=vi.fn();
  const done=watchAgent('a',abort.signal,publish);
  await vi.advanceTimersByTimeAsync(0);
  const [stream]=Stream.instances;
  expect(stream.url).toBe('/api/agent/events?thread_id=a&after=4&stream_id=boot1');
  stream.send('delta',change);
  expect(publish.mock.lastCall?.[0].thread.turns[0].items[0].text).toBe('你好');
  stream.send('state',{...snapshot(),revision:6});
  abort.abort();
  stream.send('state',{...snapshot(),revision:7});
  await done;
  expect(stream.close).toHaveBeenCalledOnce();
  expect(publish.mock.lastCall?.[0].revision).toBe(6);
  expect(get).toHaveBeenCalledOnce();
});

it.each(['error','gap','timeout'])('resyncs before polling and retries SSE after %s',async reason=>{
  const abort=new AbortController(), publish=vi.fn();
  const fresh={...snapshot(),stream_id:'boot2',revision:0};
  get.mockRejectedValueOnce(new TypeError('restarting')).mockResolvedValueOnce(Response.json(fresh))
    .mockImplementationOnce(()=>new Promise(resolve=>setTimeout(()=>resolve(Response.json(fresh)),31000)));
  const done=watchAgent('a',abort.signal,publish);
  await vi.advanceTimersByTimeAsync(0);
  const [stream]=Stream.instances;
  if(reason==='error')stream.onerror?.();
  if(reason==='gap')stream.send('delta',{...change,base:1});
  if(reason==='timeout'){
    await vi.advanceTimersByTimeAsync(30000);
    stream.send('ping',{});
    await vi.advanceTimersByTimeAsync(6000);
    expect(stream.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(29000);
  }
  await vi.advanceTimersByTimeAsync(600);
  expect(stream.close).toHaveBeenCalledOnce();
  const path='/api/agent/state?thread_id=a';
  expect(get.mock.calls.map(([url])=>url)).toEqual([path,path,path,path+'&after=0']);
  expect(publish.mock.lastCall?.[0]).toEqual(fresh);
  await vi.advanceTimersByTimeAsync(31000);
  expect(Stream.instances[1].url).toContain('after=0&stream_id=boot2');
  abort.abort();
  await done;
});

it('passes deletion to the existing 404 handler immediately',async()=>{
  get.mockResolvedValueOnce(Response.json({error:'已删除'},{status:404}));
  const done=watchAgent('a',new AbortController().signal,vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  Stream.instances[0].send('reset',{status:404});
  await expect(done).rejects.toMatchObject({status:404});
  expect(get).toHaveBeenCalledTimes(2);
});

it.each(['server','browser'])('supports a legacy %s with long polling',async legacy=>{
  const state=snapshot(), abort=new AbortController();
  if(legacy==='server')delete state.stream_id;
  else vi.stubGlobal('EventSource',undefined);
  get.mockReset().mockResolvedValueOnce(Response.json(state)).mockResolvedValueOnce(Response.json({...state,revision:5}));
  await watchAgent('a',abort.signal,next=>{if(next.revision===5)abort.abort();});
  expect(get.mock.calls[1][0]).toBe('/api/agent/state?thread_id=a&after=4');
  expect(Stream.instances).toHaveLength(0);
});
