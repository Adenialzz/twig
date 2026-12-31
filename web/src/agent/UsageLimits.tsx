import type {RateLimitSnapshot} from '../types';

function period(minutes:number|null|undefined,fallback:string) {
  if(!minutes)return fallback;
  if(minutes===10080)return '每周';
  if(minutes%1440===0)return `${minutes/1440} 天`;
  if(minutes%60===0)return `${minutes/60} 小时`;
  return `${minutes} 分钟`;
}
export function UsageLimits({limits,error}: {limits?:Record<string,RateLimitSnapshot>;error?:string|null}) {
  const buckets=Object.entries(limits||{});
  const windows=buckets.flatMap(([id,bucket])=>(['primary','secondary'] as const).flatMap(key=>{
    const window=bucket[key];
    if(!window)return [];
    const label=period(window.windowDurationMins,key==='primary'?'短周期':'长周期');
    return [{key:id+key,label:(buckets.length>1?`${bucket.limitName||id} · `:'')+label,
      remaining:Math.max(0,Math.min(100,Math.floor(100-window.usedPercent))),
      reset:window.resetsAt?new Date(window.resetsAt*1000).toLocaleString('zh-CN')+' 重置':'重置时间暂不可用'}];
  }));
  if(!windows.length)return <span className="agent-usage" title={error||'账户未返回周期额度'}>额度暂不可用</span>;
  return <span className="agent-usage" aria-label="账户剩余额度">{windows.map(window=><span key={window.key} className={'agent-usage-window'+(window.remaining<=10?' low':'')} tabIndex={0} title={window.reset}>
    {window.label} 剩余 {window.remaining}%<span className="agent-usage-tooltip" role="tooltip">{window.reset}</span>
  </span>)}</span>;
}
