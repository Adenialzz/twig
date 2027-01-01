import {storageKey as scopedKey} from './libraryScope';
import {href,parseRoute,hasPendingEdits} from './route';
import type {Draft} from './types';

declare global {
  interface Window {
    wikiDesktop?:boolean;
    wikiQuitState?:()=> 'ready'|'dirty'|'draft';
  }
}

// The app has one persistent window. Browser tabs must retain independent state.
export const tabStorage=()=>window.wikiDesktop?localStorage:sessionStorage;
type Section='wiki'|'journal'|'agent';
const routeKey=(section:Section)=>scopedKey('wiki.desktop.'+section);

export function lastRoute(section:Section){
  const fallback=section==='wiki'?'/':'/'+section;
  if(!window.wikiDesktop)return fallback;
  const path=localStorage.getItem(routeKey(section));
  if(!path)return fallback;
  try{
    const route=parseRoute(path);
    if(!route||(route.page==='agent'||route.page==='journal'?route.page:'wiki')!==section)return fallback;
    if(route.mode==='new'||['note-new','source-edit'].includes(route.page||''))return fallback;
    return href(route);
  }catch{return fallback;}
}

export function rememberRoute(section:Section,path:string){
  if(!window.wikiDesktop)return;
  localStorage.setItem(scopedKey('wiki.desktop.active'),section);
  localStorage.setItem(routeKey(section),path);
}

export function restoreDesktop(){
  if(!window.wikiDesktop||location.pathname!=='/'||location.search||location.hash)return;
  const active=localStorage.getItem(scopedKey('wiki.desktop.active'));
  const section=active==='agent'||active==='journal'?active:'wiki';
  history.replaceState(null,'',lastRoute(section));
}

export function bindDesktop(drafts:Map<string,Draft>,search:()=>void,refresh:()=>void){
  if(!window.wikiDesktop)return;
  window.wikiQuitState=()=>{
    window.dispatchEvent(new Event('wiki-save-position'));
    if(hasPendingEdits())return 'dirty';
    for(const draft of drafts.values()){
      if(draft.pending?.status==='sending')return 'dirty';
      if(draft.text.trim()||draft.reviews?.length)return 'draft';
    }
    if([...document.querySelectorAll<HTMLTextAreaElement>('.annotation-compose textarea')].some(el=>el.value.trim()))return 'draft';
    return 'ready';
  };
  window.addEventListener('wiki-desktop-search',search);
  window.addEventListener('wiki-desktop-refresh',refresh);
  return ()=>{
    delete window.wikiQuitState;
    window.removeEventListener('wiki-desktop-search',search);
    window.removeEventListener('wiki-desktop-refresh',refresh);
  };
}
