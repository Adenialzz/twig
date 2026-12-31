import {useEffect, useRef, useState} from 'react';
import {Icon} from './Icon';

export function Highlight({text,ranges=[]}: {text:string;ranges?:[number,number][]}) {
  let cursor=0;
  const parts=ranges.map(([start,end],i)=>{const before=text.slice(cursor,start);cursor=end;return <span key={i}>{before}<mark>{text.slice(start,end)}</mark></span>;});
  return <>{parts}{text.slice(cursor)}</>;
}

export function Search({value='',home=false,journal=false,onSearch,onSubmit}: {value?:string;home?:boolean;journal?:boolean;onSearch:(value:string)=>void;onSubmit?:(value:string)=>void}) {
  const [text,setText]=useState(value);
  const input=useRef<HTMLInputElement>(null);
  const timer=useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(()=>{setText(value);},[value]);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  function submit(value: string, immediate=false) {
    clearTimeout(timer.current);
    if(immediate)onSearch(value);
    else timer.current=setTimeout(()=>onSearch(value),200);
  }
  return <div className="searchbox"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg><input ref={input} id={home?'home-search':'search'} type="search" aria-label={journal?'搜索随笔':'搜索知识库'} placeholder={journal?'搜索随笔标题或正文…':home?'搜索资料…':'搜索标题、关键词或卡片内容…'} value={text} autoComplete="off"
    onChange={event=>{setText(event.target.value);if(!(event.nativeEvent as InputEvent).isComposing)submit(event.target.value);}}
    onCompositionEnd={event=>submit(event.currentTarget.value)}
    onKeyDown={event=>{
      if(event.nativeEvent.isComposing)return;
      if(event.key==='Enter'){clearTimeout(timer.current);(onSubmit??onSearch)(text);}
      if(event.key==='Escape'){setText('');submit('',true);}
    }}/>
    {text && <button type="button" className="icon-button search-clear" aria-label="清空搜索" onClick={()=>{setText('');submit('',true);input.current?.focus();}}><Icon name="close" size={14}/></button>}
    {home && !text && <kbd>/</kbd>}</div>;
}
