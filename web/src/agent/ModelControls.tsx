import {Icon} from '../Icon';
import {useEffect,useState} from 'react';
import {api,errorMessage,isAbort} from '../api';
import type {Draft,ModelOption,Runtime} from '../types';

const effortNames:Record<string,string>={off:'Off',none:'None',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'XHigh',max:'Max'};

// agy 将档位编码在模型 ID 中。仅合并名称与 ID 的档位后缀一致的选项。
function agyChoices(models:ModelOption[],model?:string){
  const families=new Map<string,ModelOption>();
  let current=model,level;
  for(const item of models){
    const suffix=item.name.match(/ \((\w+)\)$/)?.[1].toLowerCase();
    if(!suffix||!Object.hasOwn(effortNames,suffix)||!item.model.endsWith('-'+suffix)){
      families.set(item.model,item);
      continue;
    }
    const family=item.model.slice(0,-suffix.length-1);
    if(item.model===model){current=family;level=suffix;}
    const group=families.get(family);
    if(group?.efforts)group.efforts.push(suffix);
    else families.set(family,{...item,model:family,name:item.name.replace(/ \(\w+\)$/,''),efforts:[suffix],default_effort:suffix});
  }
  return {choices:[...families.values()],current,level};
}

export function ModelControls({runtime,version,effort,model,fast,disabled,onDraft}: {
  runtime:Runtime;version:number;effort?:string;model?:string;fast:boolean;disabled:boolean;onDraft:(change:Partial<Draft>)=>void;
}) {
  const [models,setModels]=useState<ModelOption[]>(),[error,setError]=useState(''),[refreshing,setRefreshing]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();setError('');
    api<{models:ModelOption[]}>('/api/agent/models'+(runtime==='codex'?'':'?runtime='+runtime),undefined,abort.signal)
      .then(result=>{if(!abort.signal.aborted)setModels(result.models);})
      .catch(error=>{if(!isAbort(error))setError(errorMessage(error));});
    return()=>abort.abort();
  },[version,runtime]);
  async function refresh(){
    setRefreshing(true);setError('');
    try {
      const result=await api<{models:ModelOption[]}>('/api/agent/models/refresh',{runtime});
      setModels(result.models);
    } catch(error){setError(errorMessage(error));}
    finally{setRefreshing(false);}
  }
  const {choices,current,level}=runtime==='agy'?agyChoices(models??[],model):{choices:models??[],current:model,level:effort};
  const selected=choices.find(item=>item.model===current||(!current&&item.selected));
  const efforts=selected?.efforts??[];
  const active=level&&efforts.includes(level)?level:selected?.default_effort;
  function choose(next:ModelOption,value?:string){
    if(runtime==='agy')onDraft({model:value?next.model+'-'+value:next.model});
    else if(runtime==='dsh')onDraft({model:next.model,effort:value});
    else onDraft({model:next.model,effort:value,fast:fast&&!!next.fast_tier});
  }
  return <>
    <label className="model-choice" title={selected?.name??model}><select aria-label="模型" value={selected?.model??current??''} disabled={disabled||(!models&&!error)} onChange={event=>{
      if(event.target.value===':refresh'){
        event.target.value=selected?.model??current??'';
        void refresh();
        return;
      }
      const next=choices.find(item=>item.model===event.target.value);
      if(next)choose(next,runtime!=='dsh'&&active&&next.efforts?.includes(active)?active:next.default_effort);
    }}>
      {!selected&&<option disabled value={current??''}>{!models?(error?'加载失败':'加载中…'):model?'原模型不可用':'本机默认模型'}</option>}
      {choices.map(item=><option key={item.model} value={item.model}>{item.name}</option>)}
      <option value=":refresh" disabled={refreshing}>{refreshing?'正在刷新…':'↻ 刷新模型列表'}</option>
    </select>{refreshing?<span className="model-refresh" role="status" aria-label="正在刷新模型列表"><Icon name="refresh" size={14}/></span>:<Icon name="down" size={14}/>}</label>
    <label className="effort-choice" title="推理强度">
      <select aria-label="推理强度" value={active??''} disabled={disabled||!efforts.length}
        onChange={event=>selected&&choose(selected,event.target.value)}>
        {!active&&<option value="" disabled>{!models?'加载中…':efforts.length?'默认':'不支持'}</option>}
        {efforts.map(value=><option key={value} value={value}>{effortNames[value]??value}</option>)}
      </select><Icon name="down" size={14}/>
    </label>
    <label className="agent-fast" title={selected?.fast_tier?'Fast 加速会增加用量':models?'此模型未提供 Fast':'正在读取模型能力'}>
      <input type="checkbox" aria-label="Fast" checked={runtime==='codex'&&fast} disabled={disabled||runtime!=='codex'||(!selected?.fast_tier&&!fast)} onChange={event=>onDraft({fast:event.target.checked})}/><Icon name="bolt" size={15}/> Fast
    </label>
    {error&&<span role="alert">{models?'刷新失败，仍显示上次的模型列表':'模型列表加载失败'}：{error}</span>}
  </>;
}
