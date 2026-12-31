import {storageKey as scopedKey} from '../libraryScope';
import {useEffect, type RefObject} from 'react';

type Position = {fraction:number; index:number; signature:string; offset:number};

function signature(block:Element) {
  const text=block.textContent?.trim() || '';
  return [block.tagName,block.id,text.slice(0,96),text.slice(-48),block.querySelector('img')?.getAttribute('src')].join('|');
}

export function useReadingPosition(ref:RefObject<HTMLElement|null>, key:string|undefined, text:string|undefined, anchor?:string, annotation?:string) {
  useEffect(()=>{
    const pane=ref.current;
    if(!pane)return;
    const scroll=(top:number)=>pane.scrollTo({top,behavior:'instant'});
    const article=pane.querySelector('.prose');
    if(!key || !article || text===undefined){
      scroll(0);
      return;
    }
    const blocks=Array.from(article.children);
    const bar=pane.querySelector('.reader-bar');
    const visibleTop=()=>pane.getBoundingClientRect().top+(bar?.getBoundingClientRect().height||0);
    const extent=()=>Math.max(0,pane.scrollHeight-pane.clientHeight);
    const storageKey=scopedKey('wiki.readingPosition.'+key);
    let saved:Position|null=null;
    try {saved=JSON.parse(localStorage.getItem(storageKey)||'null');} catch {/* Storage can be unavailable. */}
    if(anchor){
      Array.from(article.querySelectorAll('[id]')).find(el=>el.id===anchor)?.scrollIntoView({block:'start'});
    } else if(!annotation){
      let top=0;
      if(saved && Number.isFinite(saved.fraction)){
        top=extent()*saved.fraction;
        const {index,signature:expected,offset}=saved;
        if(expected && Number.isFinite(offset)){
          const original=blocks[index];
          const block=original && signature(original)===expected ? original : blocks.find(el=>signature(el)===expected);
          if(block)top=pane.scrollTop+block.getBoundingClientRect().top-visibleTop()-offset;
        }
      }
      scroll(top);
    }
    let dirty=false;
    let timer:number|undefined;
    function save(){
      window.clearTimeout(timer);
      timer=undefined;
      if(!dirty)return;
      dirty=false;
      const liveBlocks=Array.from(article!.children);
      const edge=visibleTop();
      let low=0,high=liveBlocks.length;
      while(low<high){
        const mid=(low+high)>>>1;
        if(liveBlocks[mid].getBoundingClientRect().bottom<=edge)low=mid+1;
        else high=mid;
      }
      const block=liveBlocks[low];
      const position:Position={fraction:pane!.scrollTop/(extent()||1),index:low,signature:block && pane!.scrollTop>0?signature(block):'',offset:block?block.getBoundingClientRect().top-edge:0};
      try {localStorage.setItem(storageKey,JSON.stringify(position));} catch {/* Reading still works without storage. */}
    }
    const supportsScrollEnd='onscrollend' in window;
    function onScroll(){
      dirty=true;
      if(!supportsScrollEnd){
        window.clearTimeout(timer);
        timer=window.setTimeout(save,160);
      }
    }
    pane.addEventListener('scroll',onScroll,{passive:true});
    if(supportsScrollEnd)pane.addEventListener('scrollend',save,{passive:true});
    window.addEventListener('pagehide',save);
    window.addEventListener('wiki-save-position',save);
    return ()=>{
      pane.removeEventListener('scroll',onScroll);
      if(supportsScrollEnd)pane.removeEventListener('scrollend',save);
      window.removeEventListener('pagehide',save);
      window.removeEventListener('wiki-save-position',save);
      save();
    };
  },[ref,key,text,anchor,annotation]);
}
