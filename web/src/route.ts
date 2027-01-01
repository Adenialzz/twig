import {useEffect,useSyncExternalStore} from 'react';
import {resourceTypeNames} from './library';
import type {Route} from './types';

const views=new Map([['source','source'],['translation','zh'],['reading-note','note']]);
const lists=new Map([
  ['','library'],['user_note','notes'],['article','articles'],['external_resource','resources'],
  ...Object.keys(resourceTypeNames).map(kind=>['resource:'+kind,'resources/'+kind] as const),
]);
const byPath=(paths:Map<string,string>)=>new Map([...paths].map(([key,path])=>[path,key]));
const viewByPath=byPath(views),typeByPath=byPath(lists);
const segment=/^[\w-]+$/;
// 主题标识来自 Markdown 文件名，可以包含中文和空格。
const topicSlug=/^(?!\.{1,2}$)[^/\\\0]+$/;
export const isReaderPage=({page}:Route)=>page==='library'||page==='topic'||page==='journal';
export const isReading=({page,doc,path}:Route)=>!!(doc||path||page==='topic');

function url(path:string,query:Route){
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value)params.set(key,value);
  return path+(params.size?'?'+params:'');
}

export function href(route:Route={}){
  const {page,doc,view,topic,thread,q,collection,type,sort,path,anchor,annotation}=route;
  switch(page){
    case 'agent':return thread&&segment.test(thread)?'/agent/'+thread:url('/agent',{context:route.context});
    case 'journal':return doc&&segment.test(doc)?url('/journal/'+doc,{mode:route.mode,anchor}):'/journal';
    case 'graph':return url('/graph',{q,topic,collection,node:route.node});
    case 'annotations':return '/annotations';
    case 'note-new':return url('/note-new',{collection});
    case 'topic':return topic&&topicSlug.test(topic)?url('/topic/'+encodeURIComponent(topic),{anchor,annotation}):'/library';
  }
  if(doc&&segment.test(doc)){
    const base='/doc/'+doc;
    if(page==='source-edit')return base+'/edit';
    const suffix=views.get(view||'');
    return url(suffix?base+'/'+suffix:base,{anchor,annotation});
  }
  if(path)return url('/library',{path,anchor,annotation});
  if(page!=='library')return '/';
  const defaultSort=q?.trim()?'relevance':'updated';
  return url('/'+(lists.get(type||'')||'library'),{q,topic,collection,sort:sort===defaultSort?undefined:sort});
}

export function parseRoute(link:string):Route|undefined{
  if(!link.startsWith('/')||link.startsWith('//'))return;
  const {pathname,searchParams}=new URL(link,location.origin);
  const page=pathname.slice(1);
  // 每个页面只读取自己使用的查询参数，页面、资源和版本由路径决定。
  function query(...keys:(keyof Route)[]):Route{
    const values:Route={};
    for(const key of keys){
      const value=searchParams.get(key);
      if(value)values[key]=value;
    }
    return values;
  }
  switch(page){
    case '':return {};
    case 'agent':return {page,...query('context')};
    case 'graph':return {page,...query('q','topic','collection','node')};
    case 'journal':case 'annotations':return {page};
    case 'note-new':return {page,...query('collection')};
    case 'library':if(searchParams.get('path'))return {page,...query('path','anchor','annotation')};
  }
  const type=typeByPath.get(page);
  if(type!==undefined)return {page:'library',...(type&&{type}),...query('q','topic','collection','sort')};
  if(page.startsWith('topic/')){
    let topic;
    try{topic=decodeURIComponent(page.slice('topic/'.length));}catch{return;}
    if(topicSlug.test(topic))return {page:'topic',topic,...query('anchor','annotation')};
    return;
  }
  const match=/^(doc|journal|agent)\/([\w-]+)(?:\/([\w-]+))?$/.exec(page);
  if(!match)return;
  const [,section,id,suffix]=match;
  if(section==='doc'){
    if(suffix==='edit')return {page:'source-edit',doc:id};
    const view=viewByPath.get(suffix);
    if(suffix&&!view)return;
    return {page:'library',doc:id,...(view&&{view}),...query('anchor','annotation')};
  }
  if(suffix)return;
  if(section==='agent')return {page:section,thread:id};
  return {page:'journal',doc:id,...query('mode','anchor')};
}

const current=()=>location.pathname+location.search;
export const currentRoute=()=>parseRoute(current())??{};

// 保存提示和新笔记的初始列表只属于当前历史记录。
function routeState({doc,type,saved}:Route){
  return doc&&(type||saved)?{twig:{type,saved}}:null;
}

export function replaceRoute(route:Route,path=href(route)){
  history.replaceState(routeState(route),'',path);
}

export function navigate(route: Route, replace = false) {
  const next=href(route);
  if(!replace && current()===next)return;
  if(replace)replaceRoute(route,next);
  else history.pushState(routeState(route),'',next);
  window.dispatchEvent(new Event('route-change'));
}
function follow(event:MouseEvent){
  if(event.defaultPrevented||event.button||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  const link=event.target instanceof Element && event.target.closest('a');
  if(!link||link.target||link.hasAttribute('download'))return;
  const route=parseRoute(link.getAttribute('href')||'');
  if(!route)return;
  event.preventDefault();
  navigate(route);
}
export function canLeave(dirty:boolean,busy=false){
  return !busy&&(!dirty||window.confirm('内容尚未保存，确定放弃修改并离开吗？'));
}
const leaveGuards=new Set<(leavingReader:boolean)=>boolean>();
export const hasPendingEdits=()=>leaveGuards.size>0;
export function useLeaveGuard(dirty:boolean,busy=false,active=true) {
  useEffect(()=>{
    if(!dirty&&!busy)return;
    const guard=(leavingReader:boolean)=>(!active&&!leavingReader)||canLeave(true,busy);
    leaveGuards.add(guard);
    const unload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',unload);
    return ()=>{leaveGuards.delete(guard);window.removeEventListener('beforeunload',unload);};
  },[dirty,busy,active]);
}
const subscribe = (listener: () => void) => {
  let previous=current(),previousState=history.state;
  const switched=()=>{previous=current();previousState=history.state;listener();};
  const changed=()=>{
    const next=currentRoute();
    const leavingReader=!isReaderPage(next)||(next.page==='journal')!==(parseRoute(previous)?.page==='journal');
    const listOnly=!leavingReader&&!isReading(next)&&isReaderPage(parseRoute(previous)??{});
    if(!listOnly&&current()!==previous&&[...leaveGuards].some(guard=>!guard(leavingReader))){
      history.replaceState(previousState,'',previous);return;
    }
    switched();
  };
  document.addEventListener('click',follow);
  window.addEventListener('popstate',changed);
  window.addEventListener('route-change',changed);
  window.addEventListener('reader-tab',switched);
  return ()=>{
    document.removeEventListener('click',follow);
    window.removeEventListener('popstate',changed);
    window.removeEventListener('route-change',changed);
    window.removeEventListener('reader-tab',switched);
  };
};
export function useRoute(): Route {
  const route=parseRoute(useSyncExternalStore(subscribe,current))??{};
  const state=history.state?.twig;
  return route.doc&&state?{...route,type:state.type,saved:state.saved}:route;
}
