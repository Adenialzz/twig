import {storageKey} from '../libraryScope';
import {ListHeader} from './ListHeader';
import {ReaderTab,Workspace,useListPosition} from './ReaderTabs';
import {newUuid} from '../uuid';
import {handleEditorKeys,useEditorShortcuts} from './finishOnEscape';
import {useCallback,useContext,useLayoutEffect,useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {ReaderBar} from './ReaderBar';
import {ReadingShell} from './ReadingShell';
import {useReadingPosition} from './useReadingPosition';
import {useReadingChrome} from './useReadingChrome';
import {api,errorMessage,isAbort} from '../api';
import {Markdown} from '../Markdown';
import {canLeave,href,navigate,useLeaveGuard} from '../route';
import {Icon} from '../Icon';
import type {Library} from '../types';
import {EditorPage} from './EditorPage';
import {type MarkdownEditorHandle} from './MarkdownEditor';
import {useAutosave} from './useAutosave';

type Entry={title:string;body:string;revision:string};
type Row={id:string;title:string;preview:string;modified:number};
const list={page:'journal'};

function formatModified(seconds:number){
  const d=new Date(seconds*1000);
  const pad=(n:number)=>String(n).padStart(2,'0');
  return `${d.getFullYear()}.${pad(d.getMonth()+1)}.${pad(d.getDate())}`;
}

export function Journal({id,library,newEntry,anchor,immersive=false,onImmersiveChange,onChromeHiddenChange}:{anchor?:string;id?:string;library:Library;newEntry:boolean;immersive?:boolean;onImmersiveChange?:(value:boolean)=>void;onChromeHiddenChange?:(hidden:boolean)=>void}){
  const workspace=useContext(Workspace);
  const active=workspace?.showList??true;
  const [query,setQuery]=useState('');
  const key=storageKey('wiki.journalOrder');
  const [order,setOrder]=useState<{sort:string;pinned:string[];ids:string[]}>(()=>JSON.parse(localStorage.getItem(key)||'null')??{sort:'updated',pinned:[],ids:[]});
  const {sort,pinned,ids}=order;
  function arrange(change:Partial<typeof order>){
    const next={...order,...change};
    setOrder(next);
    localStorage.setItem(key,JSON.stringify(next));
  }
  const [entries,setEntries]=useState<Row[]>([]),[listReady,setListReady]=useState(false),[listError,setListError]=useState('');
  const [localCollapsed,setLocalCollapsed]=useState(false);
  const listCollapsed=workspace?.collapsed??localCollapsed;
  const setListCollapsed=workspace?.setCollapsed??setLocalCollapsed;
  const listRequest=useRef(0);
  const loadList=useCallback(async(signal?:AbortSignal)=>{
    const seq=++listRequest.current;
    try{
      const result=await api<Row[]>(query?'/api/journal?q='+encodeURIComponent(query):'/api/journal',undefined,signal);
      if(!signal?.aborted&&seq===listRequest.current){setEntries(result);setListError('');setListReady(true);}
    }catch(reason){
      if(!isAbort(reason)&&seq===listRequest.current){setListError(errorMessage(reason));setListReady(true);}
    }
  },[query]);
  useEffect(()=>{
    const abort=new AbortController();
    if(active)void loadList(abort.signal);
    return ()=>abort.abort();
  },[active,loadList]);
  const rank=new Map(ids.map((id,i)=>[id,i]));
  const rows=[...entries].sort((a,b)=>Number(pinned.includes(b.id))-Number(pinned.includes(a.id))||
    (sort==='manual'?(rank.get(a.id)??ids.length)-(rank.get(b.id)??ids.length):
      sort==='title'?(a.title||a.preview).localeCompare(b.title||b.preview,'zh-CN'):0));
  function move(from:number,to:number){
    const ids=rows.map(row=>row.id);
    ids.splice(to,0,...ids.splice(from,1));
    arrange({ids});
  }
  const index=rows.findIndex(row=>row.id===id);
  const prev=index>0?rows[index-1]:undefined,next=id&&index>=0?rows[index+1]:undefined;
  const listRef=useListPosition(listCollapsed,id,index);
  useEffect(()=>{
    if(!active)return;
    const onKey=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing||event.metaKey||event.ctrlKey||event.altKey||(event.target as HTMLElement).closest('input,textarea,select,[contenteditable]'))return;
      if(event.key==='j'&&next)navigate({...list,doc:next.id});
      else if(event.key==='k'&&prev)navigate({...list,doc:prev.id});
      else if(!workspace&&event.key===']'&&!event.repeat&&!immersive&&!document.querySelector('dialog[open]'))setListCollapsed(collapsed=>!collapsed);
    };
    document.addEventListener('keydown',onKey);
    return ()=>document.removeEventListener('keydown',onKey);
  },[active,next,prev,immersive]);
  const createEntry=()=>navigate({...list,doc:newUuid(),mode:'new'});
  const directory=(
      <section ref={listRef} className="document-list" id={workspace?'reader-list':undefined} hidden={workspace?.collapsed} aria-label="随笔列表">
        <ListHeader journal title="随笔" count={rows.length} query={query} onSearch={value=>setQuery(value.trim())}
          scope={<button className="ghost-button journal-create" onClick={createEntry}><Icon name="plus"/>新建随笔</button>}
          onCollapse={workspace?undefined:()=>setListCollapsed(true)} sort={sort} onSort={sort=>arrange({sort})}/>
        <div id={active?'document-directory':undefined}>
          {listError&&<div className="empty error" role="alert"><p>读取列表失败：{listError}</p><button onClick={()=>void loadList()}>重试</button></div>}
          {!listError&&!listReady&&<div className="loading" role="status">正在读取随笔…</div>}
          {!listError&&listReady&&!rows.length&&query&&<div className="empty"><h2>没有找到随笔</h2><button onClick={()=>setQuery('')}>查看全部随笔</button></div>}
          {!listError&&listReady&&!rows.length&&!query&&<div className="empty"><h2>还没有随笔</h2><p>随笔自动保存，不进知识库。</p></div>}
          {rows.map((row,i)=>{
            const fixed=pinned.includes(row.id);
            const label=(fixed?'取消置顶':'置顶')+' '+(row.title||row.preview||'无标题随笔');
            return <div key={row.id} className="journal-row"><a className={'document-item'+(id===row.id?' active':'')} aria-current={id===row.id?'page':undefined} href={href({...list,doc:row.id})}>
            <h3>{row.title||row.preview||'无标题随笔'}</h3>
            {row.title&&row.preview&&<p>{row.preview}</p>}
            <div className="item-meta">更新 {formatModified(row.modified)}</div>
          </a>
            <div className="journal-order">
              <button className="icon-button" aria-label={label} title={label} aria-pressed={fixed}
                onClick={()=>arrange({pinned:fixed?pinned.filter(id=>id!==row.id):[...pinned,row.id]})}><Icon name="pin" size={15}/></button>
              {sort==='manual'&&!query&&[-1,1].map(step=><button key={step} className="icon-button" aria-label={step<0?'上移':'下移'}
                disabled={!rows[i+step]||pinned.includes(rows[i+step].id)!==fixed} onClick={()=>move(i,i+step)}>
                <Icon name="arrowDown" size={14}/></button>)}
            </div>
          </div>})}
        </div>
      </section>
  );
  const pane=(id:string,newEntry:boolean,anchor?:string)=>
    <JournalPane key={id} id={id} library={library} newEntry={newEntry} anchor={anchor} listCollapsed={!workspace&&listCollapsed} onExpandList={()=>setListCollapsed(false)} onSaved={()=>void loadList()} immersive={immersive} onImmersiveChange={onImmersiveChange} onChromeHiddenChange={onChromeHiddenChange}/>;
  if(workspace)return <>{active&&directory}{workspace.panels(tab=>pane(tab.doc!,tab.mode==='new',tab.anchor))}</>;
  return <div className={'library'+(id?' has-reading':'')+(listCollapsed?' list-collapsed':'')+(immersive?' immersive':'')}>
    <div className="reading-layout">
      {directory}
      {id?pane(id,newEntry,anchor)
        :<ReadingShell>{()=><section className="reader" aria-label="随笔阅读区域">
          <div className="reader-empty"><div className="empty"><Icon name="journal" size={32}/><h2>从一篇随笔开始</h2><p>在左侧选择一篇随笔，<br/>或随手写下此刻想记的事。</p><div className="journal-empty-actions"><button onClick={createEntry}>写随笔</button>{listCollapsed&&<button onClick={()=>setListCollapsed(false)}>展开随笔列表</button>}</div></div></div>
        </section>}</ReadingShell>}
    </div>
  </div>;
}

function JournalPane({id,library,newEntry,anchor,listCollapsed,onExpandList,onSaved,immersive=false,onImmersiveChange,onChromeHiddenChange}:{id:string;library:Library;newEntry:boolean;anchor?:string;listCollapsed:boolean;onExpandList:()=>void;onSaved:()=>void;immersive?:boolean;onImmersiveChange?:(value:boolean)=>void;onChromeHiddenChange?:(hidden:boolean)=>void}){
  const {active,register,setTitle,close}=useContext(ReaderTab);
  const isActive=useRef(active);
  isActive.current=active;
  const [ready,setReady]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const [editing,setEditing]=useState(newEntry||!anchor),[pending,setPending]=useState(false),[finishing,setFinishing]=useState(false);
  const revision=useRef(''),input=useRef<MarkdownEditorHandle>(null);
  const editor=useAutosave({title:'',body:''},async draft=>{
    const result=await api<Entry>('/api/journal',{id,...draft,revision:revision.current});
    revision.current=result.revision;
    onSaved();
  },editing&&ready&&!finishing);
  useLeaveGuard(editing&&(pending||editor.dirty),editor.busy,active);
  const beforeClose=useRef(async()=>true);
  beforeClose.current=async()=>!editing||!ready||(!finishing&&input.current?.commit()!==false&&await editor.flush());
  useLayoutEffect(()=>register?.(()=>beforeClose.current()),[register]);
  const tabTitle=editor.draft.title.trim()||editor.draft.body.trim().slice(0,30);
  useEffect(()=>{if(ready)setTitle?.(tabTitle);},[ready,tabTitle,setTitle]);
  useEffect(()=>{
    const abort=new AbortController();
    async function load(){
      setError('');
      const entry=await api<Entry>('/api/journal?id='+encodeURIComponent(id),undefined,abort.signal);
      if(abort.signal.aborted)return;
      if(!entry.revision&&!newEntry)throw new Error('找不到这篇随笔。');
      revision.current=entry.revision;
      editor.reset({title:entry.title,body:entry.body});
      setReady(true);
    }
    void load().catch(reason=>{if(!isAbort(reason)){setError(errorMessage(reason));setReady(true);}});
    return ()=>abort.abort();
  },[id,attempt]);
  async function saveNow(){
    if(!editing||!ready||finishing)return;
    if(input.current?.commit()===false)return;
    await editor.flush();
  }
  useEditorShortcuts(active&&editing&&ready&&!finishing,saveNow,finish);
  function leaveEmpty(){
    if(close)close();else navigate(list);
  }
  async function finish(){
    if(finishing||input.current?.commit()===false)return;
    setFinishing(true);
    try{
      if(await editor.flush()&&isActive.current){
        flushSync(()=>{setEditing(false);setPending(false);});
        if(!revision.current)leaveEmpty();
        else if(newEntry)navigate({...list,doc:id},true);
      }
    }finally{setFinishing(false);}
  }
  function goBack(){
    if(!canLeave(editor.dirty||pending,editor.busy||finishing))return;
    input.current?.cancelEdit();
    editor.reset(editor.saved);
    const mobile=window.matchMedia?.('(max-width: 760px)').matches;
    flushSync(()=>{setPending(false);setEditing(mobile&&!!revision.current);});
    if(!revision.current)leaveEmpty();
    else if(mobile)navigate(list);
    else if(newEntry)navigate({...list,doc:id},true);
  }
  const [actionError,setActionError]=useState('');
  async function reloadLatest(){
    if(!window.confirm('载入最新版本会丢弃本地未保存的修改，确定继续吗？'))return;
    input.current?.cancelEdit();
    try{
      const entry=await api<Entry>('/api/journal?id='+encodeURIComponent(id));
      revision.current=entry.revision;
      editor.reset({title:entry.title,body:entry.body});
      setPending(false);setActionError('');
    }catch(reason){setActionError('读取最新版本失败：'+errorMessage(reason));}
  }
  function getCopyText(){
    const current=editor.current();
    return current.title.trim()?`# ${current.title.trim()}\n\n${current.body}`:current.body;
  }
  const reader=useRef<HTMLElement>(null),noPane=useRef<HTMLElement>(null),progress=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(active&&editing&&immersive)onImmersiveChange?.(false);},[active,editing,immersive,onImmersiveChange]);
  useReadingPosition(editing?noPane:reader,!editing&&ready?'journal:'+id:undefined,!editing&&ready?editor.saved.body:undefined,anchor);
  const {chromeHidden,onReaderClick}=useReadingChrome(reader,progress,{
    enabled:active&&ready&&!editing&&!error,
    immersive,
    resetKey:id,
    onChromeHiddenChange:active?onChromeHiddenChange:undefined,
  });
  const path='journal/'+id+'.md';
  return <ReadingShell immersive={immersive&&!editing}>{tocTarget=><><section ref={reader} onClick={onReaderClick} className={editing?'reader note-page journal-editor-pane':'reader'+(chromeHidden?' chrome-hidden':'')+(immersive?' is-immersive':'')} aria-label="随笔阅读区域">
    {ready&&!error&&editing?<EditorPage heading={newEntry&&!revision.current?'写随笔':'编辑随笔'} onBack={goBack} onFinish={finish}
      onKeyDown={event=>handleEditorKeys(event,saveNow,finish)}
      titleLabel="随笔标题" titleValue={editor.draft.title} titlePlaceholder="标题（可留空）" titleMaxLength={200}
      onTitleChange={title=>editor.change({...editor.current(),title})}
      editorRef={input} positionKey={path} tocTarget={tocTarget} body={editor.draft.body} onBodyChange={body=>editor.change({...editor.current(),body})}
      bodyLabel="随笔正文" bodyPlaceholder="写下此刻想记的事…" library={library} path={path} bodyMaxLength={200000}
      busy={editor.busy} retrying={editor.retrying} conflict={editor.conflict} dirty={editor.dirty||pending} savedAt={editor.savedAt} error={actionError||editor.error} onPendingChange={setPending}
      onRetry={()=>{if(input.current?.commit()!==false)void editor.flush();}}
      onReloadLatest={reloadLatest} onGetCopyText={getCopyText}
      canDiscard={!!editor.error&&!editor.retrying} onDiscard={()=>{
        if(!window.confirm('确定放弃未保存的修改并重新读取随笔吗？'))return;
        input.current?.cancelEdit();
        editor.reset(editor.saved);
        setPending(false);setActionError('');setReady(false);
        setAttempt(attempt+1);
      }} finishing={finishing} finishLabel={finishing?'正在完成…':'完成'}/>
      :error?<div className="empty error"><h2>暂时无法打开</h2><p>{error}</p><div className="journal-empty-actions"><button onClick={()=>setAttempt(a=>a+1)}>重试读取</button><a className="ghost-button" href={href(list)}>返回随笔列表 →</a></div></div>
      :!ready?<div className="loading">正在读取随笔…</div>
      :<>
        <div className="reading-progress" ref={progress} aria-hidden="true"/>
        <ReaderBar immersive={immersive} onImmersiveChange={onImmersiveChange}
          listName="随笔列表" onExpandList={listCollapsed?onExpandList:undefined} onBack={()=>navigate(list)}
          view={<span className="kicker">随笔</span>}>
          <button type="button" className="icon-button" aria-label="编辑随笔" title="编辑随笔" onClick={()=>setEditing(true)}><Icon name="edit"/></button>
        </ReaderBar>
        <div className="reader-inner">
          <header className="doc-header">
            <div className="doc-kicker"><span className="badge">随笔</span></div>
            <h1>{editor.saved.title||'无标题随笔'}</h1>
          </header>
          <Markdown text={editor.saved.body} path={path} library={library} route={{page:'journal',doc:id}} tocTarget={tocTarget}/>
        </div>
      </>}
  </section>{immersive&&onImmersiveChange&&ready&&!editing&&!error&&<button type="button" className={'ghost-button immersive-exit'+(!chromeHidden?' revealed':'')} aria-label="退出专注阅读" title="退出专注阅读（F / Esc）" onClick={()=>onImmersiveChange(false)}><Icon name="shrink" size={14}/><span>退出专注</span></button>}</>}</ReadingShell>;
}
