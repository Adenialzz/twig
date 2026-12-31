import {Fragment,Suspense,lazy,memo,useEffect,useRef,useState} from 'react';
import {Icon,type IconName} from '../Icon';
import {Markdown} from '../Markdown';
import {hasOpenUIBlock,splitOpenUIBlocks} from './openuiBlocks';
import type {FileOpenTarget,Library,ThreadItem,Turn} from '../types';

const toolStates:Record<string,string>={inProgress:'执行中',completed:'完成',failed:'失败',declined:'已拒绝',interrupted:'已停止'};
const LazyOpenUI=lazy(()=>import('./openui').then(module=>({default:module.OpenUIRenderer})));

let lastCopyAnnouncement='';

function CopyButton({text,label}:{text:string;label:string}){
  const [status,setStatus]=useState<'idle'|'copied'|'failed'>('idle');
  const [tip,setTip]=useState('');
  const timer=useRef<number>(0);

  useEffect(()=>()=>window.clearTimeout(timer.current),[]);

  async function handleCopy(){
    if(!text.trim())return;
    window.clearTimeout(timer.current);
    let ok=false;
    try{
      await navigator.clipboard.writeText(text);
      ok=true;
    }catch{
      ok=false;
    }
    let message=ok?'已复制':'复制失败';
    if(message===lastCopyAnnouncement)message+='\u00A0';
    lastCopyAnnouncement=message;
    setStatus(ok?'copied':'failed');
    setTip(message);
    timer.current=window.setTimeout(()=>{
      setStatus('idle');
      setTip('');
    },2000);
  }

  return <span className="copy-wrap">
    <button type="button" className="copy-button" aria-label={label} title={label}
      data-copied={status==='copied'?'':undefined} data-failed={status==='failed'?'':undefined}
      onClick={()=>void handleCopy()}>
      <Icon name={status==='copied'?'check':'copy'} size={14}/>
    </button>
    <span className="copy-tip" role="status">{tip}</span>
  </span>;
}

function AssistantBody({text,library,streaming,workspace,onFillPrompt,onOpenFile}: {
  text:string;library:Library;streaming:boolean;workspace?:string;onFillPrompt?:(text:string)=>void;onOpenFile?:(target:FileOpenTarget)=>void;
}) {
  if(!hasOpenUIBlock(text))return <Markdown text={text} library={library} agentWorkspace={workspace} onOpenFile={onOpenFile}/>;
  const segments=splitOpenUIBlocks(text);
  return <>{segments.map((segment,index)=>segment.kind==='markdown'
    ? <Markdown key={`md-${index}`} text={segment.content} library={library} agentWorkspace={workspace} onOpenFile={onOpenFile}/>
    : <Suspense key={`ui-${index}`} fallback={<pre className="openui-loading">{segment.content}</pre>}>
        <LazyOpenUI code={segment.content} isStreaming={streaming&&!segment.closed} wiki={library} onFillPrompt={onFillPrompt}/>
      </Suspense>)}</>;
}

function toolMeta(item:ThreadItem):{icon:IconName;label:string;summary:string;output:string;status:string;exitCode?:number}{
  switch(item.type){
    case 'commandExecution': return {icon:'terminal',label:'执行命令',summary:item.command,output:item.aggregatedOutput||'',status:item.status,exitCode:item.exitCode};
    case 'fileChange': return {icon:'edit',label:'文件修改',summary:item.changes.map(c=>c.path).join('、'),output:item.changes.map(c=>`${c.path}\n${c.diff||''}`).join('\n'),status:item.status};
    case 'mcpToolCall': return {icon:'code',label:'调用工具',summary:`${item.server} / ${item.tool}`,output:JSON.stringify(item.result||item.error||'',null,2),status:item.status};
    case 'webSearch': return {icon:'search',label:'搜索资料',summary:item.query||item.action?.query||'',output:'',status:item.status||''};
    case 'imageView': return {icon:'image',label:'查看图片',summary:'',output:'',status:'completed'};
    case 'contextCompaction': return {icon:'refresh',label:'整理会话上下文',summary:'',output:'',status:'completed'};
    default: return {icon:'code',label:'执行步骤',summary:'',output:'',status:''};
  }
}

function statusKind(status:string,exitCode?:number){
  if(status==='inProgress')return 'running';
  if(status==='failed'||status==='declined'||(exitCode!=null&&exitCode!==0))return 'failed';
  if(status==='interrupted')return 'interrupted';
  if(status==='completed')return 'completed';
  return '';
}

const ToolStep=memo(function ToolStep({item,round,onOpenFile}:{item:ThreadItem;round?:number;onOpenFile?:(target:FileOpenTarget)=>void}){
  const {icon,label,summary,output,status,exitCode}=toolMeta(item);
  const kind=statusKind(status,exitCode);
  return <div className="agent-tool" data-status={kind||undefined}>
    <details>
      <summary>
        <Icon name={icon} size={13}/>
        <span className="tool-label">{label}</span>
        {summary&&<span className="tool-summary">{summary}</span>}
        <small className="tool-state">{toolStates[status]||status}{exitCode!=null?' · 退出码 '+exitCode:''}</small>
      </summary>
      {item.type==='fileChange'&&onOpenFile&&item.changes.length>0&&<div className="tool-file-links">
        {item.changes.map((change,index)=><button type="button" key={change.path+':'+index} className="tool-file-chip"
          onClick={()=>onOpenFile({path:change.path,diff:change.diff,preferDiff:!!change.diff,round})}>
          <Icon name="file" size={12}/>
          <span>{change.path}</span>
          <small>打开</small>
        </button>)}
      </div>}
      {output&&<pre>{output}</pre>}
    </details>
  </div>;
});

function summarizeTools(items:ThreadItem[]){
  const counts=new Map<string,number>();
  for(const item of items){
    const {label}=toolMeta(item);
    counts.set(label,(counts.get(label)||0)+1);
  }
  return [...counts.entries()].map(([label,count])=>`${count} ${label}`).join(' · ');
}

const ToolGroup=memo(function ToolGroup({items,round,onOpenFile}:{items:ThreadItem[];round?:number;onOpenFile?:(target:FileOpenTarget)=>void}){
  const runningItem=items.find(item=>statusKind(toolMeta(item).status,toolMeta(item).exitCode)==='running');
  const hasFailed=items.some(item=>statusKind(toolMeta(item).status,toolMeta(item).exitCode)==='failed');
  const groupStatus=runningItem?'running':hasFailed?'failed':'completed';
  const activeMeta=runningItem?toolMeta(runningItem):undefined;
  const heading=runningItem
    ? `正在执行（${items.length} 步）· ${activeMeta!.label}${activeMeta!.summary?' '+activeMeta!.summary:''}`
    : hasFailed
      ? `执行过程（${items.length} 步 · 有失败）`
      : `已完成 ${items.length} 个步骤`;

  return <details className="agent-tool-group" data-status={groupStatus}>
    <summary>
      <Icon name="chevron" size={13}/>
      <span className={'tool-group-dot '+groupStatus} aria-hidden="true"/>
      <strong className="tool-group-title">{heading}</strong>
      {!runningItem&&<small className="tool-group-meta">{summarizeTools(items)}</small>}
    </summary>
    <div className="agent-tool-group-list">
      {items.map(item=><ToolStep key={item.id} item={item} round={round} onOpenFile={onOpenFile}/>)}
    </div>
  </details>;
});

function isToolItem(item:ThreadItem){
  return item.type!=='reasoning'&&item.type!=='userMessage'&&item.type!=='agentMessage'&&item.type!=='plan';
}

export const Message=memo(function Message({item,library,agent,workspace,round,streaming=false,onFillPrompt,onOpenFile}: {
  agent?:string;workspace?:string;round?:number;item:ThreadItem;library:Library;streaming?:boolean;onFillPrompt?:(text:string)=>void;onOpenFile?:(target:FileOpenTarget)=>void;
}) {
  switch(item.type){
    case 'reasoning': return null;
    case 'userMessage': {
      const text=item.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
      return <div className="agent-message user copyable">
        <div className="agent-message-label">你</div>
        <CopyButton text={text} label="复制你的消息"/>
        <div className="agent-user-bubble"><div className="agent-user-text">{text}</div></div>
      </div>;
    }
    case 'agentMessage': case 'plan': {
      const title=item.type==='plan'?'执行计划':agent??'Codex';
      return <div className="agent-message assistant copyable">
        <div className="agent-message-head">
          <div className="agent-message-label">{title}</div>
          {!streaming&&item.text&&<CopyButton text={item.text} label={'复制'+title+'回复'}/>}
        </div>
        <AssistantBody text={item.text} library={library} streaming={streaming} workspace={workspace} onFillPrompt={onFillPrompt} onOpenFile={onOpenFile}/>
      </div>;
    }
  }
  return <ToolStep item={item} round={round} onOpenFile={onOpenFile}/>;
});

type RenderSegment={kind:'single';item:ThreadItem}|{kind:'tools';key:string;items:ThreadItem[]};

function segmentTurnItems(items:ThreadItem[]):RenderSegment[]{
  const segments:RenderSegment[]=[];
  let bucket:ThreadItem[]=[];
  function flush(){
    if(!bucket.length)return;
    if(bucket.length===1)segments.push({kind:'single',item:bucket[0]});
    else segments.push({kind:'tools',key:'tools-'+bucket[0].id,items:bucket});
    bucket=[];
  }
  for(const item of items){
    if(item.type==='reasoning')continue;
    if(isToolItem(item)){bucket.push(item);continue;}
    flush();
    segments.push({kind:'single',item});
  }
  flush();
  return segments;
}

export function Messages({turns,library,agent,workspace,onFillPrompt,onOpenFile}: {
  agent?:string;workspace?:string;turns:Turn[];library:Library;onFillPrompt?:(text:string)=>void;onOpenFile?:(target:FileOpenTarget)=>void;
}) {
  return <div className="agent-messages" aria-live="off">
    {turns.map((turn,index)=>{
      const segments=segmentTurnItems(turn.items);
      const round=index+1;
      return <Fragment key={turn.id}>
        {segments.map(segment=>segment.kind==='tools'
          ? <ToolGroup key={segment.key} items={segment.items} round={round} onOpenFile={onOpenFile}/>
          : <Message agent={agent} workspace={workspace} key={segment.item.id} item={segment.item} library={library} round={round} streaming={turn.status==='inProgress'} onFillPrompt={onFillPrompt} onOpenFile={onOpenFile}/>)}
        {turn.status==='interrupted'&&<p className="agent-subtle">此轮已停止，已写入的文件不会自动撤销。</p>}
      </Fragment>;
    })}
  </div>;
}
