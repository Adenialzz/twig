import {useEffect,useSyncExternalStore} from 'react';
import type {Route} from './types';

const pages=['library','journal','annotations','agent','graph','source-edit','note-new'];

export function href(route: Route = {}) {
  const {page, ...query}=route;
  let path=page && pages.includes(page) ? '/'+page : '/';
  if((!page||page==='library') && query.doc && /^[\w-]+$/.test(query.doc)){
    path='/doc/'+query.doc;
    delete query.doc;
  }
  const params=new URLSearchParams();
  Object.entries(query).forEach(([key,value])=>{if(value)params.set(key,value);});
  return path+(params.size?'?'+params:'');
}

export function parseRoute(link:string):Route|undefined{
  if(!link.startsWith('/')||link.startsWith('//'))return;
  const {pathname,searchParams}=new URL(link,location.origin);
  const route:Route=Object.fromEntries(searchParams);
  const page=pathname.slice(1);
  if(!page)return route;
  if(pages.includes(page))return {...route,page};
  if(/^doc\/[\w-]+$/.test(page))return {...route,page:'library',doc:page.slice(4)};
}

export function migrateLegacyLink(){
  if(!['/','/web/index.html','/web/'].includes(location.pathname))return;
  if(location.hash.includes('=')){
    history.replaceState(null,'',href(Object.fromEntries(new URLSearchParams(location.hash.slice(1)))));
  }else if(location.pathname!=='/')history.replaceState(null,'','/'+location.search);
}

const current=()=>location.pathname+location.search;
export function navigate(route: Route, replace = false) {
  const next=href(route);
  if(!replace && current()===next)return;
  if(replace)history.replaceState(null,'',next);
  else history.pushState(null,'',next);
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
  let previous=current();
  const changed=()=>{
    const next=parseRoute(current())!;
    const leavingReader=!Object.keys(next).length||!!next.page&&!['library','journal'].includes(next.page);
    const listOnly=!leavingReader&&!next.doc&&!next.path&&(!next.topic||next.list!==undefined);
    const from=parseRoute(previous)!;
    const inReader=Object.keys(from).length&&['library','journal'].includes(from.page||'library');
    if(!(listOnly&&inReader)&&current()!==previous&&[...leaveGuards].some(guard=>!guard(leavingReader))){
      history.replaceState(null,'',previous);return;
    }
    previous=current();listener();
  };
  const switched=()=>{previous=current();listener();};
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
  return parseRoute(useSyncExternalStore(subscribe,current))!;
}
