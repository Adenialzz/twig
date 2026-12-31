import {useEffect,useSyncExternalStore} from 'react';
import {resourceTypeNames} from './library';
import type {Route} from './types';

const pages=['library','journal','annotations','agent','graph','source-edit','note-new'];
const views=new Map([['source','source'],['translation','zh'],['reading-note','note']]);
const lists=new Map([
  ['user_note','notes'],['article','articles'],['external_resource','resources'],
  ...Object.keys(resourceTypeNames).map(kind=>['resource:'+kind,'resources/'+kind] as const),
]);
const byPath=(paths:Map<string,string>)=>new Map([...paths].map(([key,path])=>[path,key]));
const viewByPath=byPath(views),typeByPath=byPath(lists);
const segment=/^[\w-]+$/;

function url(path:string,query:Route){
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value)params.set(key,value);
  return path+(params.size?'?'+params:'');
}

export function href(route: Route = {}) {
  const {page, ...query}=route;
  const {doc,thread,topic,anchor,annotation}=query;
  const library=!page||page==='library';
  if((library||page==='source-edit')&&doc&&segment.test(doc)){
    if(page==='source-edit')return '/doc/'+doc+'/edit';
    const view=query.summary==='1'?'reading-note':query.view;
    const suffix=views.get(view||'');
    return url('/doc/'+doc+(suffix?'/'+suffix:''),{anchor,annotation});
  }
  if(page==='journal'){
    if(doc&&segment.test(doc))return url('/journal/'+doc,{mode:query.mode,anchor});
    delete query.list;
  }
  if(page==='agent'&&thread&&segment.test(thread))return url('/agent/'+thread,{context:query.context});
  if(library&&!doc&&!query.path){
    if(!page&&!Object.values(query).some(Boolean))return '/';
    if(topic&&!query.list&&segment.test(topic))return url('/topic/'+topic,{anchor,annotation});
    const list=lists.get(query.type||'');
    if(list)delete query.type;
    // /library?topic=... 是已有的主题脉络链接，只有这里需要显式区分列表。
    if(list||!topic)delete query.list;
    if(query.sort===(query.q?.trim()?'relevance':'updated'))delete query.sort;
    return url('/'+(list||'library'),query);
  }
  return url(page&&pages.includes(page)?'/'+page:'/',query);
}

export function parseRoute(link:string):Route|undefined{
  if(!link.startsWith('/')||link.startsWith('//'))return;
  const {pathname,searchParams}=new URL(link,location.origin);
  const route:Route=Object.fromEntries(searchParams);
  const page=pathname.slice(1);
  if(!page)return route;
  if(pages.includes(page))return {...route,page};
  const type=typeByPath.get(page);
  if(type)return {...route,page:'library',type,...(route.topic?{list:'1'}:{})};
  const match=/^(doc|topic|journal|agent)\/([\w-]+)(?:\/([\w-]+))?$/.exec(page);
  if(!match)return;
  const [,section,id,suffix]=match;
  if(suffix){
    if(section!=='doc')return;
    if(suffix==='edit')return {page:'source-edit',doc:id};
    const view=viewByPath.get(suffix);
    if(view)return {page:'library',doc:id,view,anchor:route.anchor,annotation:route.annotation};
    return;
  }
  if(section==='doc')return {...route,page:'library',doc:id};
  if(section==='agent')return {...route,page:section,thread:id};
  if(section==='journal')return {...route,page:section,doc:id};
  return {page:'library',topic:id,anchor:route.anchor,annotation:route.annotation};
}

const current=()=>location.pathname+location.search;
export const currentRoute=()=>parseRoute(current())!;

// 保存提示、浮层操作和旧文档链接附带的筛选只属于当前历史记录。
function routeState({page,doc,q,topic,collection,type,sort,saved,list}:Route){
  if(doc&&page!=='journal'&&(q||topic||collection||type||sort||saved))
    return {twig:{q,topic,collection,type,sort,saved}};
  return list?{twig:{list}}:null;
}

export function replaceRoute(route:Route,path=href(route)){
  history.replaceState(routeState(route),'',path);
}

export function migrateLegacyLink(){
  const entry=['/','/web/index.html','/web/'].includes(location.pathname);
  const hashRoute=entry&&location.hash.includes('=');
  const route=hashRoute?Object.fromEntries(new URLSearchParams(location.hash.slice(1)))
    :parseRoute(entry?'/'+location.search:current());
  if(route&&(hashRoute||href(route)!==current()))replaceRoute(route);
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
    const leavingReader=!Object.keys(next).length||!!next.page&&!['library','journal'].includes(next.page);
    const listOnly=!leavingReader&&!next.doc&&!next.path&&(!next.topic||next.list!==undefined);
    const from=parseRoute(previous)!;
    const inReader=Object.keys(from).length&&['library','journal'].includes(from.page||'library');
    if(!(listOnly&&inReader)&&current()!==previous&&[...leaveGuards].some(guard=>!guard(leavingReader))){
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
  const route=parseRoute(useSyncExternalStore(subscribe,current))!;
  return {...history.state?.twig,...route};
}
