import {storageKey as scopedKey} from './libraryScope';
import {bindDesktop,lastRoute,rememberRoute} from './desktop';
import {ReaderTabs} from './reader/ReaderTabs';
import {lazy,Suspense,useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {api,errorMessage,isAbort} from './api';
import {buildLibrary,typeFilters} from './library';
import {currentRoute,href,isReading,navigate,useRoute} from './route';
import {CreateDialog} from './CreateDialog';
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

function AgentRoute({library, route, refresh, store, wikiLink, headerActions}: {
  library: Library; route: Route; refresh: () => Promise<void>; store: Map<string, Draft>;
  wikiLink: ReactNode; headerActions: ReactNode;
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
    const current=currentRoute();
    if(current.page==='agent'&&current.thread===id)navigate({page:'agent'},true);
  },[store]);
  return <AgentPage onDeleted={onDeleted} onProject={selectProject} library={library} route={route} draft={draft} onDraft={updateDraft} onAccepted={acceptMessage} refresh={refresh} wikiLink={wikiLink} headerActions={headerActions}/>;
}

const themes:{value:Theme;label:string;icon:IconName}[]=[{value:'system',label:'跟随系统',icon:'system'},{value:'light',label:'浅色',icon:'sun'},{value:'dark',label:'深色',icon:'moon'}];
export function App({initial}:{initial?:LibraryData}={}) {
  const route=useRoute();
  const [sidebar,setSidebar]=useState<Route>(route);
  const [collapsed,setCollapsed]=useState(true);
  const [desktop,setDesktop]=useState(()=>window.matchMedia?.('(min-width: 761px)').matches??true);
  useEffect(()=>{
    const media=window.matchMedia?.('(min-width: 761px)');
    if(!media)return;
    const sync=()=>setDesktop(media.matches);
    media.addEventListener('change',sync);
    return ()=>media.removeEventListener('change',sync);
  },[]);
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
  const [createOpen,setCreateOpen]=useState(false);
  const [theme,setTheme]=useTheme();
  const [drafts]=useState(()=>{
    const store=new Map<string,Draft>();
    const workspace=window.wikiDesktop&&localStorage.getItem(scopedKey('wiki.desktop.project'));
    if(workspace)store.set('new:',{text:'',workspace});
    return store;
  });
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
  useEffect(()=>bindDesktop(drafts,()=>setPalette(true),()=>{
    void refresh().catch(error=>window.alert('刷新知识库失败：'+errorMessage(error)));
  }),[drafts,refresh]);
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
  useEffect(()=>{document.title=(home?'知识书房':title||breadcrumb)+' · twig';},[home,title,breadcrumb]);
  const libraryView=!!library&&(route.page==='library'||route.page==='topic');
  const libraryReading=libraryView&&isReading(route);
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
        const homeSearch=document.getElementById('home-search');
        const search=homeSearch&&!homeSearch.closest('[inert]')?homeSearch:document.getElementById('search');
        if(search&&!immersiveOn&&desktop&&search.closest('.document-list')){
          setCollapsed(false);
          requestAnimationFrame(()=>search.focus());
        }else if(search&&!immersiveOn&&!mobileReading)search.focus();
        else setPalette(true);
      }
    };
    window.addEventListener('keydown',keyboard);return()=>window.removeEventListener('keydown',keyboard);
  },[inAgent,readingActive,immersiveOn,desktop,mobileReading]);
  const currentTheme=themes.find(item=>item.value===theme)!;
  const nextTheme=themes[(themes.indexOf(currentTheme)+1)%themes.length];
  const inReader=libraryView||route.page==='journal';
  const isExternal=sidebar.type==='external_resource'||(sidebar.type||'').startsWith('resource:');
  type RailItem={title:string;target:Route;icon:IconName;active:boolean};
  const railLists:RailItem[]=[
    {title:'外部资料',target:{page:'library',type:'external_resource'},icon:'library',active:inReader&&sidebar.page!=='journal'&&isExternal},
    {title:'专题文章',target:{page:'library',type:'article'},icon:'file',active:inReader&&sidebar.page!=='journal'&&sidebar.type==='article'},
    {title:'笔记',target:{page:'library',type:'user_note'},icon:'note',active:inReader&&sidebar.page!=='journal'&&sidebar.type==='user_note'},
    {title:'随笔',target:{page:'journal'},icon:'journal',active:inReader&&sidebar.page==='journal'},
  ];
  const railPages:RailItem[]=[
    {title:'关系图谱',target:{page:'graph'},icon:'graph',active:route.page==='graph'},
    {title:'批注与阅读笔记',target:{page:'annotations'},icon:'underline',active:route.page==='annotations'},
  ];
  function railLink(item:RailItem,opensList=false){
    const expanded=opensList&&item.active&&!collapsed;
    return <a key={item.title} className={'icon-button rail-item'+(item.active?' active':'')}
      aria-label={item.title} data-label={item.title}
      aria-current={item.active?'page':undefined} aria-expanded={opensList?expanded:undefined}
      aria-controls={opensList&&item.active?'reader-list':undefined}
      href={href(item.target)} onClick={opensList?event=>{
        if(event.defaultPrevented||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
        // 同一入口只切换浮层，不重新导航到未筛选的列表。
        if(item.active)event.preventDefault();
        setCollapsed(expanded);
      }:undefined}><Icon name={item.icon}/></a>;
  }
  const wikiLink=<a className="icon-button" href={lastPage.current.wiki} aria-label="返回 Wiki" title="返回 Wiki">
    <Icon name="back" size={18}/>
  </a>;
  const createButton=<button type="button" className="icon-button rail-item" aria-label="新建" data-label="新建"
    aria-haspopup="dialog" onClick={()=>setCreateOpen(true)}><Icon name="plus"/></button>;
  const wikiRail=desktop&&!inAgent;
  const themeLabel=wikiRail?`切换到${nextTheme.label}`:`主题：${currentTheme.label}`;
  const themeButton=<button type="button" className={wikiRail?'icon-button rail-item':'icon-button'}
    aria-label={themeLabel} data-label={themeLabel} title={wikiRail?undefined:themeLabel}
    aria-description={wikiRail?`当前主题为${currentTheme.label}`:undefined}
    onClick={()=>setTheme(nextTheme.value)}><Icon name={currentTheme.icon}/></button>;
  const logout=library?.requires_login&&<form method="post" action="/logout">
    {wikiRail?<button className="icon-button rail-item" aria-label="退出登录" data-label="退出登录"><Icon name="logout"/></button>
      :<button className="ghost-button">退出登录</button>}
  </form>;
  const headerActions=<>{logout}{themeButton}</>;
  const [tabSlot,setTabSlot]=useState<HTMLDivElement|null>(null);
  const agentFullscreen=inAgent&&!!library;
  const mainClass=[agentFullscreen&&'workbench',immersiveOn&&'immersive',mobileReading&&'mobile-reading',chromeHidden&&'chrome-hidden'].filter(Boolean).join(' ')||undefined;
  return <><a className="skip-link" href="#main" onClick={event=>{event.preventDefault();main.current?.focus();}}>跳到正文</a>
    {!wikiRail&&!agentFullscreen&&!immersiveOn&&<header className={'module-bar'+(mobileReading?' mobile-reading':'')+(chromeHidden?' chrome-hidden':'')}>
      {inAgent?wikiLink:<nav className="module-switch" aria-label="模块切换">
        <a href={currentHref} aria-current="page">Wiki</a>
        <a href={lastPage.current.agent}>工作台</a>
      </nav>}
      {(libraryView||route.page==='journal')&&<div className="module-tabs" ref={setTabSlot}/>}
      <div className="module-actions">{headerActions}</div>
    </header>}
    {!inAgent&&!immersiveOn&&<nav className={'nav-rail'+(mobileReading?' mobile-reading':'')} aria-label="快捷导航">
      <a className={'rail-brand'+(home?' active':'')} href="/" aria-label="知识总览" aria-current={home?'page':undefined} data-label="知识总览"><span className="brand-mark" aria-hidden="true"><BrandMark/></span></a>
      <div className="rail-group">
        {desktop&&createButton}
        <button className="icon-button rail-item" aria-label="搜索资料" data-label="搜索资料（⌘K）" onClick={()=>setPalette(true)}><Icon name="search"/></button>
      </div>
      <div className="rail-sep" aria-hidden="true"/>
      <div className="rail-group" role="group" aria-label="资料与随笔">
        {railLists.map(item=>railLink(item,desktop))}
      </div>
      <div className="rail-sep" aria-hidden="true"/>
      <div className="rail-group" role="group" aria-label="独立页面">
        {railPages.map(item=>railLink(item))}
      </div>
      <div className="rail-footer">{desktop?<>
        <a className="icon-button rail-item" href={lastPage.current.agent} aria-label="工作台" data-label="工作台"><Icon name="agent" size={18}/></a>
        {themeButton}
        {logout}
      </>:createButton}</div>
    </nav>}
    <main className={mainClass} ref={main} id="main" tabIndex={-1}><div id="workspace">
      {!library ? error?<div className="empty error"><h2>知识库加载失败</h2><p>{error}</p><button onClick={()=>void refresh().catch(error=>setError(errorMessage(error)))}>重试</button></div>:<div className="loading">正在打开你的知识书房…</div>
        : <Suspense fallback={<div className="loading">正在加载页面…</div>}>{home?<Home library={library}/>:['note-new','source-edit'].includes(route.page||'')?<NoteForm route={route} key={route.page+':'+(route.doc||'')} refresh={refresh} library={library} docId={route.page==='source-edit'?route.doc:undefined}/>:route.page==='annotations'?<RecentAnnotations library={library}/>:route.page==='graph'?<Graph library={library} route={route}/>:route.page==='agent'?<AgentRoute library={library} route={route} refresh={refresh} store={drafts} wikiLink={wikiLink} headerActions={headerActions}/>:<ReaderTabs desktop={desktop} collapsed={collapsed} setCollapsed={setCollapsed} tabSlot={tabSlot} onSidebar={setSidebar} immersive={immersiveOn} library={library} route={route} render={route=>
          route.page==='journal'?<Journal anchor={route.anchor} id={route.doc} library={library} newEntry={route.mode==='new'} immersive={immersiveOn} onImmersiveChange={setImmersive} onChromeHiddenChange={setChromeHidden}/>:<LibraryPage library={library} libraryVersion={libraryVersion} route={route} onDocumentUpdated={updateDocumentTime} immersive={immersiveOn} onImmersiveChange={setImmersive} onChromeHiddenChange={setChromeHidden}/>
        }/>}</Suspense>}
    </div></main>
    {createOpen&&<CreateDialog onClose={()=>setCreateOpen(false)} refresh={refresh} library={library}/>}
    {palette&&library&&<CommandPalette library={library} onClose={()=>setPalette(false)} onSelect={next=>{
      if(!isReading(next))setCollapsed(false);
      navigate(next);
    }}/>}
  </>;
}
