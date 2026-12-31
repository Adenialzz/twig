import {useLayoutEffect,type RefObject} from 'react';

export function useEditorPosition(
  key:string|undefined,
  scrollRef?:RefObject<HTMLElement|null>,
  draft=false,
){
  useLayoutEffect(()=>{
    const pane=scrollRef?scrollRef.current:document.scrollingElement;
    if(!pane||!key)return;
    const scrollTarget=scrollRef?pane:document;
    const storageKey='wiki.editorPosition.'+key;
    let saved:{page?:number}|null=null;
    try{saved=JSON.parse((draft?sessionStorage:localStorage).getItem(storageKey)||'null');}catch{/* Storage can be unavailable. */}
    const top=saved?.page||0;
    if(pane.scrollTop!==top)pane.scrollTo({top,behavior:'instant'});

    let pending:{page:number}|undefined;
    let timer:number|undefined;
    function flush(){
      window.clearTimeout(timer);
      if(!pending)return;
      try{(draft?sessionStorage:localStorage).setItem(storageKey,JSON.stringify(pending));}catch{/* Editing still works without storage. */}
      pending=undefined;
    }
    function capture(){
      pending={page:pane!.scrollTop};
      window.clearTimeout(timer);
      timer=window.setTimeout(flush,160);
    }
    scrollTarget.addEventListener('scroll',capture,{passive:true});
    window.addEventListener('pagehide',flush);
    return ()=>{
      scrollTarget.removeEventListener('scroll',capture);
      window.removeEventListener('pagehide',flush);
      flush();
    };
  },[key,scrollRef,draft]);
}
