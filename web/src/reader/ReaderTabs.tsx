import {storageKey} from '../libraryScope';
import {tabStorage} from '../desktop';
import {Icon,type IconName} from '../Icon';
import {createContext,Suspense,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal,flushSync} from 'react-dom';
import {CommandPalette} from '../CommandPalette';
import {href,navigate,parseRoute} from '../route';
import type {Library,Route} from '../types';

type Tab={id:number;title?:string;route:Route;loaded?:boolean};
type State={tabs:Tab[];active:number;sidebar:Route};
type Save=()=>Promise<boolean>;
export const ReaderTab=createContext<{active:boolean;setTitle?:(title:string)=>void;register?:(save:Save)=>()=>void}>({active:true});
export const Workspace=createContext<{
  showList:boolean;collapsed:boolean;setCollapsed:React.Dispatch<React.SetStateAction<boolean>>;
  panels:(render:(route:Route,active:boolean)=>ReactNode)=>ReactNode;
}|null>(null);
const storage='wiki.readerTabs.v1';
function isDocument(route:Route){
  return !!(route.doc||route.path||(route.topic&&!route.list));
}
function sidebarFor({page,q,topic,collection,type,sort}:Route):Route{
  return {page:page||'library',q,topic,collection,type,sort,list:'1'};
}
function restore(route:Route):State{
  let saved:State|null=null;
  try{saved=JSON.parse(tabStorage().getItem(storageKey(storage))||'null');}catch{/* Ignore damaged tab state. */}
  const tabs=Array.isArray(saved?.tabs)?saved.tabs.filter(t=>t?.route&&isDocument(t.route)):[];
  const active=tabs.find(t=>t.id===saved?.active)?.id||tabs[0]?.id||0;
  return {tabs,active,sidebar:saved?.sidebar||sidebarFor(route)};
}
function tabLabel({route,title}:Tab,library:Library):{name:string;kind:string;icon:IconName}{
  if(route.page==='journal')return {name:title||(route.mode==='new'?'新随笔':route.doc?'未命名':'列表'),kind:'随笔',icon:'journal'};
  const name=library.documents.find(d=>d.doc_id===route.doc)?.title||route.path?.split('/').pop()
    ||library.topics.find(t=>t.slug===route.topic)?.name||route.collection||'资料列表';
  if(!route.doc)return {name,kind:'',icon:route.path?'file':route.topic?'graph':'library'};
  if(route.view==='reading-note')return {name,kind:'阅读笔记',icon:'note'};
  if(route.view==='translation')return {name,kind:'译文',icon:'translation'};
  if(route.view==='source')return {name,kind:'原文',icon:'file'};
  return {name,kind:'卡片',icon:'card'};
}

export function ReaderTabs({route,library,render,immersive,onSidebar,tabSlot,collapsed,setCollapsed}:{collapsed:boolean;setCollapsed:React.Dispatch<React.SetStateAction<boolean>>;tabSlot?:HTMLElement|null;route:Route;library:Library;render:(route:Route)=>ReactNode;immersive?:boolean;onSidebar?:(route:Route)=>void}){
  const [state,setState]=useState(()=>restore(route));
  const [palette,setPalette]=useState(false);
  const reading=isDocument(route);
  const sidebar=reading?state.sidebar:sidebarFor(route);
  const active=state.active||(reading?1:0);
  const tabs=state.tabs.map(t=>t.id===active?{...t,route:reading?route:t.route,
    title:!reading||t.route.doc===route.doc?t.title:undefined,loaded:true}:t);
  if(!tabs.length&&reading)tabs.push({id:active,route,loaded:true});
  const selected=tabs.find(t=>t.id===active)?.route;
  const sidebarKey=href(sidebar);
  useLayoutEffect(()=>{onSidebar?.(sidebar);},[sidebarKey,onSidebar]);
  useLayoutEffect(()=>{
    setState({tabs,active,sidebar});
    // 桌面上筛选只更新左栏，地址栏继续指向正在阅读的文档。
    if(!reading&&selected&&window.matchMedia?.('(min-width: 761px)').matches){
      history.replaceState(history.state,'',href(selected));
      window.dispatchEvent(new Event('reader-tab'));
    }
  },[href(route)]);
  const saves=useRef(new Map<number,Save>());
  const drag=useRef<number|null>(null);
  const strip=useRef<HTMLDivElement>(null);
  const latest=useRef({tabs,active});
  useLayoutEffect(()=>{
    latest.current={tabs,active};
    tabStorage().setItem(storageKey(storage),JSON.stringify({active,sidebar,tabs:tabs.map(({id,route,title})=>({id,route,title}))}));
  });
  useLayoutEffect(()=>{strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});},[active,tabSlot]);
  function select(next:Tab[],id:number){
    const target=next.find(t=>t.id===id);
    flushSync(()=>{
      setState({tabs:next,active:id,sidebar});
      history.replaceState(history.state,'',href(target?.route||sidebar));
      window.dispatchEvent(new Event('reader-tab'));
    });
  }
  function open(next:Route){
    const id=Math.max(0,...tabs.map(t=>t.id))+1;
    select([...tabs,{id,route:next}],id);
  }
  async function close(id:number){
    const original=latest.current.tabs.find(t=>t.id===id);
    const save=saves.current.get(id);
    if(save&&!await save()){
      const {tabs,active}=latest.current;
      if(strip.current&&active!==id&&tabs.some(t=>t.id===id))select(tabs,id);
      return;
    }
    const current=latest.current;
    const index=current.tabs.findIndex(t=>t.id===id);
    if(!original||index<0||!strip.current||href(current.tabs[index].route)!==href(original.route))return;
    const rest=current.tabs.filter(t=>t.id!==id);
    if(!rest.length)select([],0);
    else select(rest,current.active===id?rest[Math.min(index,rest.length-1)].id:current.active);
  }
  useEffect(()=>{
    function keys(e:KeyboardEvent){
      if(!tabs.length||e.defaultPrevented||e.isComposing||!e.altKey||e.shiftKey||document.querySelector('dialog[open]'))return;
      if(!e.metaKey&&!e.ctrlKey&&e.code==='KeyW'){
        e.preventDefault();if(!e.repeat)void close(active);
      }else if((e.metaKey||e.ctrlKey)&&['ArrowLeft','ArrowRight'].includes(e.key)){
        e.preventDefault();
        const i=tabs.findIndex(t=>t.id===active);
        select(tabs,tabs[(i+(e.key==='ArrowLeft'?-1:1)+tabs.length)%tabs.length].id);
      }
    }
    window.addEventListener('keydown',keys);
    return ()=>window.removeEventListener('keydown',keys);
  });
  useEffect(()=>{
    function follow(e:MouseEvent){
      if(!(e.metaKey||e.ctrlKey)||e.shiftKey||e.altKey||e.button!==0)return;
      if((e.target as Element).closest('dialog'))return;
      const link=(e.target as Element).closest('a')?.getAttribute('href');
      const next=link && parseRoute(link);
      if(!next)return;
      if(next.page?!['library','journal'].includes(next.page):!(next.doc||next.path||next.topic))return;
      e.preventDefault();
      e.stopPropagation();
      if(isDocument(next))open(next);else{setCollapsed(false);navigate(next);}
    }
    document.addEventListener('click',follow,true);
    return ()=>document.removeEventListener('click',follow,true);
  });
  function group(journal:boolean){
    const showList=(sidebar.page==='journal')===journal;
    if(!showList&&!tabs.some(t=>t.loaded&&(t.route.page==='journal')===journal))return null;
    const doc=(selected?.page==='journal')===journal?selected?.doc:undefined;
    const listRoute:Route={...(showList?sidebar:{page:journal?'journal':'library',list:'1'}),doc};
    return <Workspace.Provider value={{showList,collapsed,setCollapsed,panels:pane=>
      tabs.map(t=>t.loaded&&(t.route.page==='journal')===journal&&<ReaderTab.Provider key={t.id} value={{active:t.id===active,setTitle:title=>{
        if(t.title===title)return;
        setState(current=>({...current,tabs:current.tabs.map(item=>item.id===t.id?{...item,title,route:t.route}:item)}));
      },register:save=>{
        saves.current.set(t.id,save);
        return ()=>{saves.current.delete(t.id);};
      }}}>
        <div className="reader-panel" role="tabpanel" hidden={t.id!==active}><Suspense fallback={<div className="loading">正在加载页面…</div>}>{pane(t.route,t.id===active)}</Suspense></div>
      </ReaderTab.Provider>)
    }}><Suspense fallback={null}>{render(listRoute)}</Suspense></Workspace.Provider>;
  }
  const tabBar=(
    <div className="reader-tabs" ref={strip} role="tablist" aria-label="打开的资料">
      {tabs.map(t=>{
        const {name,kind,icon}=tabLabel(t,library);
        const title=kind?kind+' · '+name:name;
        return <div key={t.id} className="reader-tab" draggable onDragStart={e=>{drag.current=t.id;e.dataTransfer.setData('text/plain',title);}}
          onDragEnd={()=>{drag.current=null;}} onDragOver={e=>e.preventDefault()} onDrop={e=>{
            e.preventDefault();
            const item=tabs.find(x=>x.id===drag.current);
            if(!item)return;
            const next=tabs.filter(x=>x!==item);
            next.splice(tabs.indexOf(t),0,item);
            setState({tabs:next,active,sidebar});
          }}>
          <button role="tab" aria-label={title} aria-selected={active===t.id} title={title} onClick={()=>select(tabs,t.id)}>
            <Icon name={icon} size={15}/><span>{name}</span>
          </button>
          <button className="tab-close" aria-label={'关闭 '+title} title="关闭标签页（⌥W）" onClick={()=>void close(t.id)}><Icon name="close" size={14}/></button>
        </div>;
      })}
      {collapsed&&!tabs.length&&<button aria-label="展开资料列表" onClick={()=>setCollapsed(false)}><Icon name="sidebar"/></button>}
      <button aria-label="新建标签页" onClick={()=>setPalette(true)}><Icon name="plus"/></button>
    </div>
  );
  return <div className={'library tab-workspace'+(reading?' has-reading':'')+(collapsed?' list-collapsed':'')+(immersive?' immersive':'')}>
    <div className="reading-layout">
    {group(false)}
    {group(true)}
    {tabSlot?createPortal(tabBar,tabSlot):tabBar}
    {!tabs.length&&<div className="reader-empty"><div className="empty"><Icon name="library" size={32}/><h2>从左侧选择文档</h2><button onClick={()=>setPalette(true)}>搜索资料</button></div></div>}
    {palette&&<CommandPalette library={library} onClose={()=>setPalette(false)} onSelect={next=>isDocument(next)?open(next):navigate(next)}/>}
    </div>
  </div>;
}
