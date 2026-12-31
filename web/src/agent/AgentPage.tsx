import {Queue} from './Queue';
import {SessionRow} from './SessionRow';
import {ProjectDialog} from './ProjectDialog';
import {FileViewerPane,type ChangedFileItem} from './FileViewerPane';
import {Icon,BrandMark} from '../Icon';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {api,errorMessage} from '../api';
import {href,navigate} from '../route';
import {Messages} from './Messages';
import {RequestCard} from './Requests';
import {useAgent} from './useAgent';
import {SkillInput} from './SkillInput';
import {ModelControls} from './ModelControls';
import {UsageLimits} from './UsageLimits';
import type {Draft,FileOpenTarget,Library,PendingMessage,Route,Turn,Runtime,Session} from '../types';

const names={codex:'Codex',dsh:'DeepSeek Harness',agy:'Antigravity'};
const shortNames={codex:'Codex',dsh:'DSH',agy:'AGY'};
const statuses={running:'正在执行',waiting:'等待你的回复',verifying:'正在检查本轮改动',completed:'本轮完成',interrupted:'已停止',failed:'执行失败'};

export function AgentPage({onDeleted,onProject,library,route,draft,onDraft,onAccepted,refresh,wikiLink,headerActions}: {
  library:Library;route:Route;draft:Draft;onDraft:(change:Partial<Draft>)=>void;onAccepted:(threadId:string,pending:PendingMessage)=>void;refresh:()=>Promise<void>;
  onDeleted:(id:string)=>void;onProject:(name:string)=>void;wikiLink:ReactNode;headerActions?:ReactNode;
}) {
  const threadId=route.thread;
  const saved=localStorage.getItem('wiki.runtime');
  const preferred=draft.runtime??(saved==='agy'||saved==='dsh'?saved:'codex');
  const {data,loadingThread,error:connectionError,retry}=useAgent(threadId,preferred,onDeleted);
  const [error,setError]=useState(''),[stopping,setStopping]=useState(false);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [sidebarCollapsed,setSidebarCollapsed]=useState(()=>localStorage.getItem('wiki.agentSidebar')==='collapsed');
  const [isMobile,setIsMobile]=useState(()=>typeof window.matchMedia==='function'&&window.matchMedia('(max-width: 760px)').matches);
  const [filter,setFilter]=useState('');
  const [showScrollBottom,setShowScrollBottom]=useState(false);
  const [projectDialog,setProjectDialog]=useState<string>();
  const [filesOpen,setFilesOpen]=useState(false);
  const [filesWidth,setFilesWidth]=useState(()=>{
    const savedWidth=Number(localStorage.getItem('wiki.agentFilesWidth'));
    return Number.isFinite(savedWidth)&&savedWidth>=320&&savedWidth<=960?savedWidth:460;
  });
  const [openRequest,setOpenRequest]=useState<{owner?:string;target:FileOpenTarget;seq:number}|null>(null);
  const openFile=useCallback((target:FileOpenTarget)=>{
    setFilesOpen(true);
    setOpenRequest(prev=>({owner:threadId,target,seq:(prev?.seq??0)+1}));
  },[threadId]);

  useEffect(()=>{
    if(typeof window.matchMedia!=='function')return;
    const mq=window.matchMedia('(max-width: 760px)');
    const sync=()=>setIsMobile(mq.matches);
    sync();
    mq.addEventListener?.('change',sync);
    return ()=>mq.removeEventListener?.('change',sync);
  },[]);

  useEffect(()=>{
    setError('');
    setStopping(false);
    setOpenRequest(null);
    setShowScrollBottom(false);
    follow.current=true;
  },[threadId]);

  useEffect(()=>{
    localStorage.setItem('wiki.agentSidebar',sidebarCollapsed?'collapsed':'open');
  },[sidebarCollapsed]);

  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      const editing=['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName||'')||(document.activeElement as HTMLElement)?.isContentEditable;
      if(event.key==='['&&!editing&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.isComposing&&!document.querySelector('dialog[open],[aria-modal="true"]')){
        event.preventDefault();
        setSidebarCollapsed(value=>!value);
      } else if(event.key===']'&&!editing&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.isComposing&&!document.querySelector('dialog[open],[aria-modal="true"]')){
        event.preventDefault();
        setFilesOpen(value=>!value);
      }
    };
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[]);

  const pending=draft.pending,sending=pending?.status==='sending';
  const pendingBusy=!!pending&&pending.status!=='failed';
  const turns=(loadingThread?undefined:data?.thread?.turns)||[],items=turns.flatMap(t=>t.items);
  const changedFiles=useMemo<ChangedFileItem[]>(()=>{
    return turns.flatMap((turn,index)=>turn.items.flatMap(item=>item.type==='fileChange'
      ?item.changes.map(change=>({...change,round:index+1})):[]));
  },[turns]);
  const newTurn=pending?turns.find(turn=>!pending.previousTurns.includes(turn.id)):undefined;
  const acknowledged=!!newTurn?.items.some(item=>item.type==='userMessage');
  const optimistic:Turn|undefined=pending&&!acknowledged?{id:'pending',status:'inProgress',items:[{id:'pending-user',type:'userMessage',content:[{type:'text',text:pending.text}]}]}:undefined;
  const visibleTurns=optimistic?(newTurn?turns.map(turn=>turn===newTurn?{...turn,items:[...optimistic.items,...turn.items]}:turn):[...turns,optimistic]):turns;
  useEffect(()=>{if(acknowledged&&pending?.status==='accepted')onDraft({pending:undefined});},[acknowledged,pending,onDraft]);

  const record=data?.sessions.find(s=>s.id===threadId);
  const runtime=threadId?record?.runtime??'codex':preferred;
  const codex=runtime==='codex';
  const selection=threadId?record:data?.cli_defaults?.[runtime];
  const ready=codex?data?.connected:data?.installed?.includes(runtime);
  const paused=!!threadId&&!loadingThread&&!!data?.queue?.length&&!data.dispatching&&!data.active?.includes(threadId);
  const busy=!!record&&['running','waiting','verifying'].includes(record.state);
  const workspace=threadId?(record?.workspace??'Wiki'):route.context?'Wiki':draft.workspace??'Wiki';
  const workspaces=data?.workspaces??['Wiki'];
  const serviceTier=record?.service_tier===undefined?data?.service_tier:record.service_tier;
  const context=workspace==='Wiki'&&library.documents.find(doc=>doc.doc_id===route.context);
  const mounted=useRef(true),composer=useRef<HTMLFormElement>(null),transcript=useRef<HTMLDivElement>(null),follow=useRef(true),sendLock=useRef(false);
  const finished=useRef(new Set<string>()),seeded=useRef(false);

  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useLayoutEffect(()=>{
    const pane=transcript.current;
    if(pane&&follow.current){
      pane.scrollTop=pane.scrollHeight;
      setShowScrollBottom(false);
    }
  },[data?.thread,data?.requests,pending]);

  useEffect(()=>{
    if(!data?.sessions)return;
    const initial=!seeded.current;
    seeded.current=true;
    let needed=false;
    for(const session of data.sessions){
      const key=session.id+':'+session.turn_id;
      if(!['running','waiting','verifying'].includes(session.state)&&!finished.current.has(key)){
        finished.current.add(key);
        if(!initial)needed ||= !!session.checks;
      }
    }
    if(needed)void refresh().catch(error=>{if(mounted.current)setError('知识库刷新失败：'+errorMessage(error));});
  },[data?.sessions,refresh]);

  const canSteer=!data?.requests.length&&codex&&record?.state==='running'&&!!record.turn_id;
  const [posting,setPosting]=useState(false);
  useEffect(()=>{
    if(!record?.unread||loadingThread)return;
    const read=()=>{
      if(!document.hidden)void api('/api/agent/sessions',{thread_id:threadId,action:'read',turn_id:record.turn_id})
        .catch(e=>setError(errorMessage(e)));
    };
    read();
    document.addEventListener('visibilitychange',read);
    return ()=>document.removeEventListener('visibilitychange',read);
  },[threadId,record?.unread,record?.turn_id,loadingThread]);

  async function queue(action:string,fields:Record<string,string>={}){
    const submit=action==='add'||action==='steer';
    if(sendLock.current||submit&&!draft.text.trim())return false;
    sendLock.current=true;setPosting(true);setError('');
    try{
      await api('/api/agent/queue',{thread_id:threadId,action,...fields,
        ...(submit?{turn_id:record?.turn_id,text:draft.text,skills:draft.skills}:{})});
      if(submit)onDraft({text:'',skills:[]});
      return true;
    }catch(e){setError(errorMessage(e));return false;}
    finally{sendLock.current=false;setPosting(false);}
  }

  async function send(){
    if(busy){await queue('add');return;}
    if(sendLock.current||paused||pendingBusy||busy||!ready||connectionError||!draft.text.trim())return;
    sendLock.current=true;setError('');follow.current=true;setShowScrollBottom(false);
    const submitted=draft.text;
    const optimisticMessage:PendingMessage={text:submitted,previousTurns:turns.map(turn=>turn.id),status:'sending'};
    onDraft({text:'',skills:[],pending:optimisticMessage});
    try {
      // A navigation does not cancel a mutation that the server may have accepted.
      const result=await api<{thread_id:string}>('/api/agent/send',{thread_id:threadId,...(codex?{}:{runtime}),workspace:threadId||workspace==='Wiki'?undefined:workspace,text:submitted,...(draft.model?{model:draft.model}:{}),...(runtime!=='agy'&&draft.effort?{effort:draft.effort}:{}),...(codex&&draft.fast!==undefined?{fast:draft.fast}:{}),...(draft.skills?.length?{skills:draft.skills}:{}),context_doc:workspace==='Wiki'?route.context:undefined});
      onAccepted(result.thread_id,optimisticMessage);
      if(mounted.current&&threadId!==result.thread_id)navigate({page:'agent',thread:result.thread_id});
    } catch(error){onDraft({text:submitted,skills:draft.skills,pending:{...optimisticMessage,status:'failed',error:errorMessage(error)}});}
    finally{sendLock.current=false;}
  }

  async function stop(){
    setStopping(true);setError('');
    try{await api('/api/agent/stop',{thread_id:threadId,turn_id:record?.turn_id});}
    catch(error){setError(errorMessage(error));}
    finally{setStopping(false);}
  }

  function fillPrompt(text:string){
    onDraft({text});
    requestAnimationFrame(()=>{
      const box=composer.current?.querySelector<HTMLTextAreaElement>('#agent-text');
      if(!box)return;
      box.focus();
      box.setSelectionRange(text.length,text.length);
    });
  }

  function appendContext(value:string){
    fillPrompt((draft.text?draft.text+'\n':'')+value+'\n');
    if(isMobile)setFilesOpen(false);
  }

  function scrollToBottom(){
    const pane=transcript.current;
    if(!pane)return;
    follow.current=true;
    setShowScrollBottom(false);
    pane.scrollTo({top:pane.scrollHeight,behavior:'smooth'});
  }

  function openProject(name:string){
    onProject(name);
    setHistoryOpen(false);
    navigate({page:'agent'});
  }

  const waiting=!!data?.requests.length;
  const keyword=filter.trim().toLowerCase();
  const attention:Session[]=[],pinned:Session[]=[];
  const groups=new Map<string,Session[]>(),archived:Session[]=[];

  function sessionRow(session:Session){
    const rt=session.runtime??'codex';
    const metaParts:string[]=[];
    if(session.archived||session.pinned||session.state==='waiting')metaParts.push(session.workspace??'Wiki');
    if(session.state!=='completed')metaParts.push(statuses[session.state]);
    const hint=[session.title,names[rt],...(session.state==='completed'?[]:[statuses[session.state]])].join(' · ');
    return <SessionRow key={session.id} session={session} current={session.id===threadId}
      badge={shortNames[rt]} meta={metaParts.join(' · ')} hint={hint}
      onOpen={()=>setHistoryOpen(false)} onDeleted={onDeleted}/>;
  }

  for(const session of data?.sessions??[]){
    const ws=session.workspace??'Wiki';
    const matched=!keyword||session.title.toLowerCase().includes(keyword)||ws.toLowerCase().includes(keyword);
    if(!matched)continue;
    if(session.archived){archived.push(session);continue;}
    if(session.state==='waiting'){attention.push(session);continue;}
    if(session.pinned){pinned.push(session);continue;}
    if(!groups.has(ws))groups.set(ws,[]);
    groups.get(ws)!.push(session);
  }
  for(const name of workspaces){
    if(!groups.has(name)&&(!keyword||name.toLowerCase().includes(keyword)))groups.set(name,[]);
  }

  const welcome=!threadId&&!visibleTurns.length&&!connectionError&&!error&&!context;
  const thinking=(busy||pendingBusy)&&!waiting;
  const dotTone=connectionError||record?.state==='failed'||(data&&!ready)?'error':waiting||record?.state==='waiting'?'waiting':busy||pendingBusy?'busy':ready?'connected':'';
  const statusText=(ready?(codex?'已连接':'已安装'):!data?'正在加载…':codex?data.connection_error||'正在连接…':'未安装')
    +(record?.archived?' · 已归档，发送消息后自动恢复':record?' · '+statuses[record.state]:'');

  const linkInHeader=isMobile?!historyOpen:sidebarCollapsed;

  return <div className={'agent-view'+(sidebarCollapsed?' sidebar-collapsed':'')+(filesOpen?' files-open':'')}>
    {historyOpen&&<button className="agent-history-backdrop" aria-label="关闭会话历史" onClick={()=>setHistoryOpen(false)}/>}
    <aside id="agent-history" className={'agent-history'+(historyOpen?' open':'')}>
      <div className="agent-sidebar-top">
        {!linkInHeader&&wikiLink}
        <a className="agent-new-session" href={href({page:'agent'})} onClick={event=>{
          if(!threadId&&pendingBusy){event.preventDefault();return;}
          setHistoryOpen(false);
          if(!threadId)onDraft({text:'',skills:[],pending:undefined});
        }}><Icon name="plus" size={16}/>新建会话</a>
      </div>
      <div className="agent-sidebar-body">
      <div className="agent-sidebar-search">
        <Icon name="search" size={14}/>
        <input type="search" aria-label="筛选会话" placeholder="筛选项目或会话…" value={filter} onChange={event=>setFilter(event.target.value)}/>
        {filter&&<button type="button" className="agent-search-clear" aria-label="清空筛选" onClick={()=>setFilter('')}><Icon name="close" size={13}/></button>}
      </div>
      <div className="agent-sidebar-heading">
        <h2>项目与会话</h2>
        <button type="button" className="project-add" disabled={pendingBusy||!data} onClick={()=>setProjectDialog('')}><Icon name="plus" size={13}/>添加项目</button>
      </div>
      <div id="agent-history-list">
        {([['等待回复',attention],['置顶',pinned]] as const).map(([title,rows])=>rows.length>0&&<details className="session-archive" open key={title}>
          <summary><Icon name="chevron" size={13}/><strong>{title}</strong><small>{rows.length}</small></summary>
          {rows.map(sessionRow)}
        </details>)}
        {[...groups].map(([name,sessions])=><div key={name} className="project-group"><details open>
          <summary><Icon name="chevron" size={13}/><Icon name="project" size={16}/><strong>{name}</strong><small>{workspaces.includes(name)?sessions.length:'已移除'}</small></summary>
          {sessions.length?sessions.map(sessionRow):<p className="project-empty">暂无会话</p>}
        </details>
        <div className="project-group-actions">
          {workspaces.includes(name)&&<button type="button" className="project-start" title={'在 '+name+' 新建会话'} aria-label={'在 '+name+' 新建会话'} disabled={pendingBusy} onClick={()=>openProject(name)}><Icon name="plus" size={14}/></button>}
          {name!=='Wiki'&&workspaces.includes(name)&&<button type="button" className="project-remove" title="移除项目" aria-label={'移除项目 '+name} onClick={()=>setProjectDialog(name)}><Icon name="close" size={14}/></button>}
        </div>
        </div>)}
        {archived.length>0&&<details className="session-archive" open={record?.archived||!!keyword}>
          <summary><Icon name="chevron" size={13}/><Icon name="archive" size={16}/><strong>已归档会话</strong><small>{archived.length}</small></summary>
          {archived.map(sessionRow)}
        </details>}
        {keyword&&!groups.size&&!archived.length&&!attention.length&&!pinned.length&&<p className="agent-empty-filter">没有找到匹配的会话</p>}
      </div>
      </div>
    </aside>

    {projectDialog!==undefined&&<ProjectDialog remove={projectDialog} onClose={()=>setProjectDialog(undefined)} onAdded={openProject}/>}

    <section className={'agent-main'+(welcome?' is-new':'')} aria-label="Agent 对话">
      <header className="agent-header">
        <div className="agent-header-left">
          {linkInHeader&&wikiLink}
          <button type="button" className="agent-sidebar-toggle" aria-label={sidebarCollapsed?'展开侧边栏':'收起侧边栏'} title={(sidebarCollapsed?'展开侧边栏':'收起侧边栏')+' ([)'} aria-expanded={!sidebarCollapsed} aria-controls="agent-history" onClick={()=>setSidebarCollapsed(value=>!value)}>
            <Icon name="sidebar" size={16}/>
          </button>
          <button type="button" className="agent-history-toggle" aria-label="历史" title="会话历史" aria-expanded={historyOpen} aria-controls="agent-history" onClick={()=>setHistoryOpen(!historyOpen)}>
            <Icon name="history" size={15}/><span>历史</span>
          </button>
          <div className="agent-header-identity">
            <span className="agent-header-title" title={record?.title}>{threadId?(record?.title||'正在载入…'):'新建会话'}</span>
            <span className="agent-header-badge" title={workspace}><Icon name="project" size={12}/><span>{threadId&&!record?'…':workspace}</span></span>
            {record?.archived&&<span className="agent-header-badge archived">已归档</span>}
          </div>
        </div>
        <div className="agent-header-right">
          <div className="agent-connection" role="status" title={statusText}>
            <span className={'agent-status-dot'+(dotTone?' '+dotTone:'')}/>
            <span>{statusText}</span>
            {(connectionError||data&&!ready)&&<button type="button" aria-label="重新连接" title="重新连接" onClick={retry}><Icon name="refresh" size={15}/><span>重新连接</span></button>}
          </div>
          <button type="button" className={'agent-files-toggle'+(filesOpen?' active':'')}
            aria-label={filesOpen?'收起文件栏':'打开文件栏'}
            title={(filesOpen?'收起文件栏':'打开文件栏')+' (])'}
            aria-expanded={filesOpen} aria-controls="agent-files-pane"
            onClick={()=>setFilesOpen(value=>!value)}>
            <Icon name="dock" size={15}/>
            <span>文件</span>
            {changedFiles.length>0&&<small className="agent-files-count">{changedFiles.length}</small>}
          </button>
          {headerActions&&<div className="agent-header-actions">{headerActions}</div>}
        </div>
      </header>

      <div className="agent-transcript-wrap">
        <div className="agent-transcript" ref={transcript} onScroll={event=>{
          const pane=event.currentTarget;
          const distance=pane.scrollHeight-pane.scrollTop-pane.clientHeight;
          follow.current=distance<100;
          setShowScrollBottom(distance>140);
        }}>
          <div className="agent-transcript-inner">
            {(error||connectionError)&&<div className="agent-error" role="alert">{error||connectionError}</div>}
            {context&&<div className="agent-context">围绕资料提问：<a href={href({doc:context.doc_id})}>{context.title} ↗</a></div>}
            {loadingThread&&!visibleTurns.length&&!error&&!connectionError&&<div className="agent-loading-thread" role="status"><span className="thinking-dots" aria-hidden="true"><i/><i/><i/></span>正在载入会话…</div>}
            <Messages agent={names[runtime]} workspace={workspace} turns={visibleTurns} library={library} onFillPrompt={fillPrompt} onOpenFile={openFile}/>
            {thinking&&<div className="agent-thinking" role="status">
              <span className="thinking-dots" aria-hidden="true"><i/><i/><i/></span>
              <span>{names[runtime]} {record?.state==='verifying'?'正在检查本轮改动…':'正在思考与执行…'}</span>
            </div>}
            {pending?.status==='failed'&&<div className="agent-error" role="alert">发送失败：{pending.error}。内容已保留，可在输入框重试。</div>}
            {record?.error&&<div className="agent-error">{record.error}</div>}
            {record?.checks&&<details className={'agent-panel '+(record.checks.ok?'ok':'fail')}><summary>执行后结构检查：{record.checks.ok?'通过':'未通过'}（不等于深度核验）</summary><pre>{record.checks.output}</pre></details>}
            {record?.diff&&<details className="agent-panel"><summary>本轮文件差异</summary><pre>{record.diff}</pre></details>}
            {record?.workspace_changes&&<details className="agent-panel"><summary>本轮资料变更</summary><pre>{record.workspace_changes}</pre></details>}
            {data?.requests.map(request=><RequestCard key={String(request.id)} request={request} items={items}/>)}
          </div>
        </div>
        {!welcome&&showScrollBottom&&<button type="button" className="agent-scroll-bottom" aria-label="回到最新消息" onClick={scrollToBottom}><Icon name="arrowDown" size={14}/>回到最新</button>}
      </div>

      <div className="agent-compose-dock">
        {welcome&&<div className="agent-welcome">
          <BrandMark/>
          <h2>今天想做点什么？</h2>
          <p>{workspace==='Wiki'?'在 Wiki 知识库中提问、整理笔记或核验资料':`在项目「${workspace}」中协作阅读、分析或修改代码`}</p>
        </div>}
        {paused&&<div className="agent-subtle">队列已暂停，请先继续发送或移除待发消息。</div>}
        {threadId&&!loadingThread&&<Queue key={threadId} items={data?.queue??[]} busy={busy} dispatching={data?.dispatching} change={queue}/>}
        <form onDragOver={e=>{if(e.dataTransfer.types.includes('application/x-wiki-path'))e.preventDefault();}}
          onDrop={e=>{const path=e.dataTransfer.getData('application/x-wiki-path');if(path){e.preventDefault();appendContext('@【文件 '+path+'】');}}}
          ref={composer} className="agent-composer" onSubmit={event=>{event.preventDefault();void send();}}>
          <SkillInput key={runtime+workspace} runtime={runtime} workspace={workspace} draft={draft} onDraft={onDraft} disabled={sending||posting||waiting} waiting={waiting} library={library} onSteer={canSteer?()=>void queue('steer'):undefined} onSend={()=>composer.current?.requestSubmit()}
            footer={<>
              <div className="agent-composer-tools">
                <div className="agent-composer-env">
                  <div className="context-chip project-chip">
                    {threadId||route.context
                      ? <span className="context-readonly"><Icon name="project" size={13}/>{threadId&&!record?'正在读取工作目录…':workspace}</span>
                      : <label title="工作目录"><Icon name="project" size={13}/><select aria-label="工作目录" value={workspace} disabled={!data||pendingBusy} onChange={event=>onDraft({workspace:event.target.value,skills:[],pending:undefined})}>
                          {!workspaces.includes(workspace)&&<option disabled value={workspace}>{workspace}（已移除）</option>}
                          {workspaces.map(name=><option key={name}>{name}</option>)}
                        </select><Icon name="down" size={12}/></label>}
                  </div>
                  <label className={'context-chip runtime-choice'+(threadId?' locked':'')} title={names[runtime]}>
                    <Icon name="agent" size={13}/>
                    <select aria-label="运行时" value={runtime} disabled={!!threadId||pendingBusy} onChange={event=>{
                      const next=event.target.value as Runtime;
                      localStorage.setItem('wiki.runtime',next);
                      onDraft({runtime:next,model:undefined,effort:undefined,fast:undefined,skills:[],pending:undefined});
                    }}>
                      {Object.entries(names).map(([key,name])=><option key={key} value={key}>{name}</option>)}
                    </select>
                    {!threadId&&<Icon name="down" size={12}/>}
                  </label>
                </div>
                {ready&&data&&<span className="composer-sep" aria-hidden="true"/>}
                <div className="agent-model-controls">
                  {ready&&data&&<ModelControls key={runtime} runtime={runtime} version={data.model_versions?.[runtime]??0} effort={draft.model?draft.effort:selection?.effort??(codex?data.effort:undefined)}
                    model={draft.model??selection?.model??(codex?data.model:undefined)}
                    fast={draft.fast??['priority','fast'].includes(serviceTier??'')} disabled={pendingBusy||busy} onDraft={onDraft}/>}
                </div>
              </div>
              <div className="agent-send-actions">
                {busy&&!waiting&&<button type="submit" disabled={posting||!draft.text.trim()}>排队</button>}
                {canSteer&&<button type="button" title="立即补充 (⌘/Ctrl Enter)" disabled={posting||!draft.text.trim()} onClick={()=>void queue('steer')}>插话</button>}
                {busy
                ? <button type="button" className="agent-stop" title="停止任务" aria-label="停止任务" disabled={stopping||record?.state==='verifying'} onClick={()=>void stop()}/>
                : <button type="submit" className="primary" aria-label={sending?'正在发送…':waiting?'等待你的回复':busy?'任务执行中':'发送'} title="发送 (Enter)" disabled={paused||busy||pendingBusy||!ready||!!connectionError||!draft.text.trim()}><Icon name="send" size={18}/></button>}</div>
            </>}/>
        </form>
        <div className="agent-composer-meta">
          <span className="composer-shortcuts">{busy?'Enter 排队':'Enter 发送'} · Shift+Enter 换行 · / 技能 · @ 引用</span>
          {codex&&data?.connected&&<UsageLimits limits={data.rate_limits} error={data.rate_limits_error}/>}
        </div>
      </div>
    </section>

    <FileViewerPane key={threadId??workspace} notes={draft.reviews} setNotes={reviews=>onDraft({reviews})} onAppend={appendContext} open={filesOpen} workspace={workspace} library={library} changedFiles={changedFiles}
      openRequest={openRequest?.owner===threadId?openRequest:null} width={filesWidth} onWidthChange={setFilesWidth}
      onClose={()=>setFilesOpen(false)} onOpenFile={openFile}/>
  </div>;
}
