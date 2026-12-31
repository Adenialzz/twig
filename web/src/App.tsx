import {storageKey as scopedKey} from './libraryScope';
import {bindDesktop,lastRoute,rememberRoute} from './desktop';
import {ReaderTabs} from './reader/ReaderTabs';
import {lazy,Suspense,useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {api,errorMessage,isAbort} from './api';
import {buildLibrary,typeFilters} from './library';
import {href,navigate,useRoute} from './route';
import {Home} from './reader/Home';
import {LibraryPage} from './reader/Reader';
import {CommandPalette} from './CommandPalette';
import {BrandMark,Icon,type IconName} from './Icon';
import {useTheme,type Theme} from './theme';
import type {Draft,Library,LibraryData,PendingMessage,Route} from './types';

const NoteForm = lazy(() => import('./reader/NoteForm').then(m => ({default: m.NoteForm})));
const Journal = lazy(() => import('./reader/Journal').then(m => ({default: m.Journal})));
const RecentAnnotations = lazy(() => import('./reader/RecentAnnotations').then(m => ({default: m.RecentAnnotations})));
const Graph = lazy(() => import('./graph/Graph').then(m => ({default: m.Graph})));
const AgentPage = lazy(() => import('./agent/AgentPage').then(m => ({default: m.AgentPage})));

const draftKey = (route: Route) => route.thread || `new:${route.context || ''}`;

function AgentRoute({library, route, refresh, store, moduleSwitch, headerActions}: {
  library: Library; route: Route; refresh: () => Promise<void>; store: Map<string, Draft>;
  moduleSwitch: ReactNode; headerActions: ReactNode;
}) {
  const key = draftKey(route);
  const [, setTick] = useState(0);
  const draft = store.get(key) || {text: ''};
  const updateDraft = useCallback((change: Partial<Draft>) => {
    const prev = store.get(key) || {text: ''};
    store.set(key, {...prev, ...change});
    setTick(n => n + 1);
  }, [key, store]);
  const acceptMessage = useCallback((threadId: string, pending: PendingMessage) => {
    const prev = store.get(key) || {text: ''};
    store.set(key, {...prev, pending: undefined});
    const target = store.get(threadId) || {text: ''};
    store.set(threadId, {...target, pending: {...pending, status: 'accepted'}});
    setTick(n => n + 1);
  }, [key, store]);
  function selectProject(workspace:string){
    if(window.wikiDesktop)localStorage.setItem(scopedKey('wiki.desktop.project'),workspace);
    const previous=store.get('new:')??{text:''};
    store.set('new:',{...previous,workspace,skills:[]});
    setTick(n=>n+1);
  }
  const onDeleted=useCallback((id:string)=>{
    store.delete(id);
    const params=new URLSearchParams(location.search);
    if(location.pathname==='/agent'&&params.get('thread')===id)navigate({page:'agent'},true);
  },[store]);
  return <AgentPage onDeleted={onDeleted} onProject={selectProject} library={library} route={route} draft={draft} onDraft={updateDraft} onAccepted={acceptMessage} refresh={refresh} moduleSwitch={moduleSwitch} headerActions={headerActions}/>;
}

const themes:{value:Theme;label:string;icon:IconName}[]=[{value:'system',label:'跟随系统',icon:'system'},{value:'light',label:'浅色',icon:'sun'},{value:'dark',label:'深色',icon:'moon'}];
export function App({initial}:{initial?:LibraryData}={}) {
  const route=useRoute();
  const [sidebar,setSidebar]=useState<Route>(route);
  const inAgent=route.page==='agent';
  const lastPage=useRef({wiki:lastRoute('wiki'),agent:lastRoute('agent')});
  const currentHref=href(route);
  useEffect(()=>{
    const section=inAgent?'agent':'wiki';
    lastPage.current[section]=currentHref;
    rememberRoute(section,currentHref);
  },[inAgent,currentHref]);
  const [library,setLibrary]=useState<Library|undefined>(()=>initial&&buildLibrary(initial)),[libraryVersion,setLibraryVersion]=useState(0),[error,setError]=useState(''),[palette,setPalette]=useState(false);
  const [immersive,setImmersive]=useState(false),[chromeHidden,setChromeHidden]=useState(false);
  const [theme,setTheme]=useTheme();
  const [drafts]=useState(()=>{
    const store=new Map<string,Draft>();
    const workspace=window.wikiDesktop&&localStorage.getItem(scopedKey('wiki.desktop.project'));
    if(workspace)store.set('new:',{text:'',workspace});
    return store;
  });
  useEffect(()=>bindDesktop(drafts,()=>setPalette(true)),[drafts]);
  useEffect(()=>{
    function ask(event:Event){
      const {key,quote}=(event as CustomEvent<{key:string;quote:string}>).detail;
      const context=key.startsWith('doc:')?key.split(':')[1]:undefined;
      const target={page:'agent',context};
      const id=draftKey(target);
      const draft=drafts.get(id)??{text:''};
      drafts.set(id,{...draft,workspace:'Wiki',text:draft.text+'\n来自 '+key+'\n> '+quote.replaceAll('\n','\n> ')+'\n'});
      navigate(target);
    }
    window.addEventListener('wiki-ask',ask);
    return ()=>window.removeEventListener('wiki-ask',ask);
  },[]);
  const main=useRef<HTMLElement>(null);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const data=await api<LibraryData>('/api/library',undefined,signal);
    if(!signal?.aborted){setLibrary(buildLibrary(data));setLibraryVersion(v=>v+1);setError('');}
  },[]);
  useEffect(()=>{
    if(initial)return;
    const abort=new AbortController();void refresh(abort.signal).catch(error=>{if(!isAbort(error))setError(errorMessage(error));});
    return ()=>abort.abort();
  },[initial,refresh]);
  const updateDocumentTime=useCallback((docId:string, updatedAt:string)=>{
    setLibrary(current=>current&&({...current,documents:current.documents.map(doc=>
      doc.doc_id===docId?{...doc,updated_at:updatedAt}:doc)}));
  },[]);
  const home=!Object.keys(route).length;
  const breadcrumb=route.page==='journal'?'随笔':home?'总览':route.page==='source-edit'?'编辑原文':route.page==='note-new'?'记一篇笔记':route.page==='annotations'?'批注与阅读笔记':route.page==='graph'?'关系图谱':route.page==='agent'?'工作台':library?.topics.find(t=>t.slug===route.topic)?.name||route.collection||(route.type&&typeFilters[route.type])||'全部资料';
  const title=route.doc?library?.documents.find(d=>d.doc_id===route.doc)?.title:route.path?.split('/').pop()?.replace(/\.md$/,'');
  useEffect(()=>{document.title=(home?'知识书房':title||breadcrumb)+' · Agent Wiki';},[home,title,breadcrumb]);
  const libraryView=!!library&&!home&&!['journal','graph','agent','annotations','note-new','source-edit'].includes(route.page||'');
  const libraryReading=libraryView&&!!(route.doc||route.path||(route.topic&&!route.list));
  const journalReading=!!library&&route.page==='journal'&&!!route.doc;
  const readingActive=libraryReading||(journalReading&&route.mode!=='new');
  const mobileReading=libraryReading||journalReading;
  const immersiveOn=immersive&&readingActive;
  useEffect(()=>{
    if(!readingActive){setImmersive(false);setChromeHidden(false);}
  },[readingActive]);
  useEffect(()=>{
    const keyboard=(event:KeyboardEvent)=>{
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){event.preventDefault();setPalette(open=>!open);return;}
      const editing=['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName||'')||(document.activeElement as HTMLElement)?.isContentEditable;
      if(event.key==='Escape'&&immersiveOn&&!editing&&!event.defaultPrevented&&!event.isComposing){
        if(!document.querySelector('dialog[open],[aria-modal="true"],.annotations-panel,.annotation-toolbar,.summary-window,[popover]:popover-open')){
          event.preventDefault();
          setImmersive(false);
          return;
        }
      }
      if(event.key.toLowerCase()==='f'&&readingActive&&!editing&&!event.defaultPrevented&&!event.repeat&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey&&!event.isComposing){
        if(!document.querySelector('dialog[open],[aria-modal="true"]')){
          event.preventDefault();
          setImmersive(value=>!value);
          return;
        }
      }
      if(event.key==='/'&&!editing&&!event.defaultPrevented&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.isComposing){
        if(inAgent){
          const input=document.querySelector<HTMLTextAreaElement>('#agent-text:enabled');
          if(!input||event.repeat||document.querySelector('dialog[open],[aria-modal="true"]'))return;
          event.preventDefault();
          const end=input.value.length;
          const token=/\S$/.test(input.value)?' /':'/';
          if(end+token.length>input.maxLength)return;
          input.focus();
          input.setRangeText(token,end,end,'end');
          input.dispatchEvent(new Event('input',{bubbles:true}));
          return;
        }
        event.preventDefault();
        const search=document.getElementById('search');
        if(search)search.focus();else setPalette(true);
      }
    };
    window.addEventListener('keydown',keyboard);return()=>window.removeEventListener('keydown',keyboard);
  },[inAgent,readingActive,immersiveOn]);
  const currentTheme=themes.find(item=>item.value===theme)!;
  const nextTheme=themes[(themes.indexOf(currentTheme)+1)%themes.length];
  const scoped=!!(sidebar.topic||sidebar.collection);
  const inReader=libraryView||route.page==='journal';
  const isExternal=sidebar.type==='external_resource'||(sidebar.type||'').startsWith('resource:');
  type RailItem={title:string;target:Route;icon:IconName;active:boolean};
  const railPrimary:RailItem[]=[
    {title:'关系图谱',target:{page:'graph'},icon:'graph',active:route.page==='graph'},
    {title:'外部资料',target:{page:'library',type:'external_resource'},icon:'library',active:inReader&&sidebar.page!=='journal'&&!scoped&&isExternal},
    {title:'专题文章',target:{page:'library',type:'article'},icon:'file',active:inReader&&sidebar.page!=='journal'&&!scoped&&sidebar.type==='article'},
  ];
  const railPersonal:RailItem[]=[
    {title:'笔记',target:{page:'library',type:'user_note'},icon:'note',active:inReader&&sidebar.page!=='journal'&&!scoped&&sidebar.type==='user_note'},
    {title:'随笔',target:{page:'journal'},icon:'journal',active:inReader&&sidebar.page==='journal'},
    {title:'批注与阅读笔记',target:{page:'annotations'},icon:'underline',active:route.page==='annotations'},
  ];
  function railLink(item:RailItem){
    const opensList=item.target.page==='library'||item.target.page==='journal';
    return <a key={item.title} className={'icon-button rail-item'+(item.active?' active':'')}
      aria-label={item.title} data-label={item.title} aria-current={item.active?'page':undefined}
      href={href(item.target)} onClick={opensList?()=>setCollapsed(false):undefined}><Icon name={item.icon}/></a>;
  }
  const moduleSwitch=<nav className="module-switch" aria-label="模块切换">
    <a href={inAgent?lastPage.current.wiki:currentHref} aria-current={!inAgent?'page':undefined}><Icon name="library" size={15}/>Wiki</a>
    <a href={inAgent?currentHref:lastPage.current.agent} aria-current={inAgent?'page':undefined}><Icon name="agent" size={15}/>工作台</a>
  </nav>;
  const headerActions=<>
    {library?.requires_login&&<form method="post" action="/logout"><button className="ghost-button">退出登录</button></form>}
    <button className="icon-button" aria-label={`主题：${currentTheme.label}`} data-label={`主题：${currentTheme.label}`} title={`主题：${currentTheme.label}`} onClick={()=>setTheme(nextTheme.value)}><Icon name={currentTheme.icon}/></button>
  </>;
  const [collapsed,setCollapsed]=useState(()=>localStorage.getItem('sspace.listCollapsed')==='true');
  useEffect(()=>{localStorage.setItem('sspace.listCollapsed',String(collapsed));},[collapsed]);
  const [tabSlot,setTabSlot]=useState<HTMLDivElement|null>(null);
  const agentFullscreen=inAgent&&!!library;
  const mainClass=[agentFullscreen&&'workbench',immersiveOn&&'immersive',mobileReading&&'mobile-reading',chromeHidden&&'chrome-hidden'].filter(Boolean).join(' ')||undefined;
  return <><a className="skip-link" href="#main" onClick={event=>{event.preventDefault();main.current?.focus();}}>跳到正文</a>
    {!agentFullscreen&&!immersiveOn&&<header className={'module-bar'+(mobileReading?' mobile-reading':'')+(chromeHidden?' chrome-hidden':'')}>
      {moduleSwitch}
      {(libraryView||route.page==='journal')&&<div className="module-tabs" ref={setTabSlot}/>}
      <div className="module-actions">{headerActions}</div>
    </header>}
    {!inAgent&&!immersiveOn&&<nav className={'nav-rail'+(mobileReading?' mobile-reading':'')} aria-label="快捷导航">
      <a className={'rail-brand'+(home?' active':'')} href="/" aria-label="知识总览" aria-current={home?'page':undefined} data-label="知识总览"><span className="brand-mark" aria-hidden="true"><BrandMark/></span></a>
      <button className="icon-button rail-item" aria-label="快速跳转" data-label="快速跳转（⌘K）" onClick={()=>setPalette(true)}><Icon name="search"/></button>
      <div className="rail-sep" aria-hidden="true"/>
      <div className="rail-group">
        {railPrimary.map(railLink)}
        <div className="rail-sep" aria-hidden="true"/>
        {railPersonal.map(railLink)}
      </div>
      <div className="rail-footer">
        <a className={'icon-button rail-item'+(route.page==='note-new'?' active':'')} aria-label="记一篇笔记" data-label="记一篇笔记" aria-current={route.page==='note-new'?'page':undefined} href={href({page:'note-new'})}><Icon name="plus"/></a>
      </div>
    </nav>}
    <main className={mainClass} ref={main} id="main" tabIndex={-1}><div id="workspace">
      {!library ? error?<div className="empty error"><h2>知识库加载失败</h2><p>{error}</p><button onClick={()=>void refresh().catch(error=>setError(errorMessage(error)))}>重试</button></div>:<div className="loading">正在打开你的知识书房…</div>
        : <Suspense fallback={<div className="loading">正在加载页面…</div>}>{home?<Home library={library}/>:['note-new','source-edit'].includes(route.page||'')?<NoteForm route={route} key={route.page+':'+(route.doc||'')} refresh={refresh} library={library} docId={route.page==='source-edit'?route.doc:undefined}/>:route.page==='annotations'?<RecentAnnotations library={library}/>:route.page==='graph'?<Graph library={library} route={route}/>:route.page==='agent'?<AgentRoute library={library} route={route} refresh={refresh} store={drafts} moduleSwitch={moduleSwitch} headerActions={headerActions}/>:<ReaderTabs collapsed={collapsed} setCollapsed={setCollapsed} tabSlot={tabSlot} onSidebar={setSidebar} immersive={immersiveOn} library={library} route={route} render={route=>
          route.page==='journal'?<Journal anchor={route.anchor} id={route.doc} library={library} newEntry={route.mode==='new'} immersive={immersiveOn} onImmersiveChange={setImmersive} onChromeHiddenChange={setChromeHidden}/>:<LibraryPage library={library} libraryVersion={libraryVersion} route={route} onDocumentUpdated={updateDocumentTime} immersive={immersiveOn} onImmersiveChange={setImmersive} onChromeHiddenChange={setChromeHidden}/>
        }/>}</Suspense>}
    </div></main>
    {palette&&library&&<CommandPalette library={library} onClose={()=>setPalette(false)}/>}
  </>;
}
