import {references} from './references';
import {useSearch} from '../useSearch';
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {api,errorMessage,isAbort} from '../api';
import type {Draft,Skill,Runtime,Library,WorkspaceDirEntry} from '../types';

export function SkillInput({runtime="codex",workspace="Wiki",draft,onDraft,disabled,waiting,onSend,onSteer,library,footer}: {
  runtime?:Runtime;workspace?:string;draft:Draft;onDraft:(change:Partial<Draft>)=>void;disabled:boolean;waiting:boolean;onSend:()=>void;onSteer?:()=>void;library?:Library;footer?:ReactNode;
}) {
  const baseLabel=runtime==='agy'?'技能与命令':'技能';
  const input=useRef<HTMLTextAreaElement>(null),pendingCursor=useRef<number|null>(null);
  const [cursor,setCursor]=useState(0),[focused,setFocused]=useState(false),[dismissed,setDismissed]=useState(false);
  const [skills,setSkills]=useState<Skill[]>(),[error,setError]=useState(''),[warning,setWarning]=useState('');
  const [index,setIndex]=useState(0),[attempt,setAttempt]=useState(0);
  const match=draft.text.slice(0,cursor).match(/(?:^|\s)(@)([^@【\n]*)$/)??draft.text.slice(0,cursor).match(/(?:^|\s)(\/)([^\s/]*)$/);
  const refs=match?.[1]==='@';
  const label=refs?'引用':baseLabel;
  const open=focused&&!disabled&&!dismissed&&!!match&&(refs||!match[2].includes('/'));
  const query=match?.[2]||'';
  const wiki=refs&&open&&workspace==='Wiki'?library:undefined;
  const term=refs&&open?query.trim():'';
  const [debounced,setDebounced]=useState('');
  useEffect(()=>{
    if(!term){setDebounced('');return;}
    const timer=setTimeout(()=>setDebounced(term),150);
    return ()=>clearTimeout(timer);
  },[term]);
  const pending=term!==debounced;
  const search=useSearch(wiki,{q:wiki&&!pending&&!term.includes('/')?term:''});
  const [files,setFiles]=useState<{workspace:string;term:string;entries:WorkspaceDirEntry[]}>();
  const entries=files?.workspace===workspace&&files.term===term?files.entries:undefined;
  const options=refs?references(term,wiki,entries??[],search.hits)
    :(skills??[]).filter(skill=>(skill.name+' '+skill.description).toLowerCase().includes(query.toLowerCase()));
  const current=Math.min(index,Math.max(0,options.length-1));
  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();setSkills(undefined);setError('');setWarning('');
    if(refs){
      if(pending)return;
      const params=new URLSearchParams({workspace,...(term?{q:term}:{})});
      api<{entries:WorkspaceDirEntry[]}>('/api/agent/files?'+params,undefined,abort.signal)
        .then(r=>{if(!abort.signal.aborted)setFiles({workspace,term,entries:r.entries});})
        .catch(e=>{if(!isAbort(e))setWarning(errorMessage(e));});
      return ()=>abort.abort();
    }
    const params=new URLSearchParams();
    if(workspace!=='Wiki')params.set('workspace',workspace);
    if(runtime!=='codex')params.set('runtime',runtime);
    api<{skills:Skill[];errors:unknown[]}>('/api/agent/skills'+(params.size?'?'+params:''),undefined,abort.signal)
      .then(result=>{if(!abort.signal.aborted){setSkills(result.skills);if(result.errors.length)setWarning('部分技能加载失败，当前仅显示可用技能。');}})
      .catch(error=>{if(!isAbort(error))setError(errorMessage(error));});
    return()=>abort.abort();
  },[open,attempt,workspace,runtime,refs,term,pending]);
  useEffect(()=>{setIndex(0);},[query]);
  useEffect(()=>{if(open)document.getElementById('skill-option-'+current)?.scrollIntoView({block:'nearest'});},[current,open]);
  useLayoutEffect(()=>{
    if(pendingCursor.current===null)return;
    const position=pendingCursor.current;pendingCursor.current=null;
    input.current?.focus();input.current?.setSelectionRange(position,position);setCursor(position);
  },[draft.text]);
  function choose(skill:Skill){
    const start=match?cursor-match[2].length-1:cursor;
    const space=start&&!/\s/.test(draft.text[start-1])?' ':'';
    if(refs){
      const dir=skill.description==='目录';
      const token=dir?'@'+skill.path+'/':'@【'+(skill.description==='文件'?'文件 '+skill.path:skill.path+' · '+skill.name)+'】 ';
      pendingCursor.current=start+token.length;
      onDraft({text:draft.text.slice(0,start)+token+draft.text.slice(cursor)});
      setDismissed(!dir);
      return;
    }
    const token=space+'/'+skill.name+' ';
    pendingCursor.current=start+token.length;
    onDraft({text:draft.text.slice(0,start)+token+draft.text.slice(cursor),skills:[...(draft.skills||[]).filter(item=>item.name!==skill.name),skill]});
    setDismissed(true);
  }

  return <div className="skill-input"><label htmlFor="agent-text">你想做什么？</label>
    <textarea ref={input} id="agent-text" rows={2} maxLength={60000} required
      placeholder={waiting?'请先回答上方问题，或处理待确认的操作。':'直接说明需求，输入 / 选择'+baseLabel+'，@ 引用…'} value={draft.text} disabled={disabled}
      aria-autocomplete="list" aria-controls={open?'skill-options':undefined} aria-activedescendant={open&&options.length?'skill-option-'+current:undefined}
      onFocus={()=>setFocused(true)} onBlur={()=>{setFocused(false);setDismissed(false);}}
      onSelect={event=>setCursor(event.currentTarget.selectionStart)}
      onChange={event=>{onDraft({text:event.target.value});setCursor(event.target.selectionStart);setDismissed(false);}}
      onKeyDown={event=>{
        if(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return;
        if(open&&event.key==='Escape'){event.preventDefault();event.stopPropagation();setDismissed(true);return;}
        if(open&&options.length&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey){
          if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();setIndex((current+(event.key==='ArrowDown'?1:-1)+options.length)%options.length);return;}
          if(event.key==='Enter'||event.key==='Tab'){event.preventDefault();choose(options[current]);return;}
        }
        if(open&&refs&&!options.length&&event.key==='Enter'&&!event.shiftKey){event.preventDefault();return;}
        if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();if(onSteer&&(event.metaKey||event.ctrlKey))onSteer();else onSend();}
      }}/>
    {footer&&<div className="agent-composer-footer">{footer}</div>}
    {open&&<div className="skill-menu"><div className="agent-subtle">选择{label} · ↑ ↓ 移动 · Enter / Tab 选择 · Esc 关闭</div>
      {error?<div role="alert">{label}加载失败：{error} <button type="button" onMouseDown={event=>event.preventDefault()} onClick={()=>setAttempt(value=>value+1)}>重试</button></div>:(!refs&&!skills||refs&&(pending||search.loading||!entries&&!warning))?<p role="status">正在读取{label}…</p>:!options.length?<p role="status">没有匹配的{label}</p>:null}
      {(warning||search.error)&&<p role="status">{warning||search.error}</p>}
      <div id="skill-options" role="listbox" aria-label={'可用'+label}>{options.map((skill,i)=><div key={skill.path||skill.name} id={'skill-option-'+i} role="option" aria-selected={i===current}
        className={'skill-option'+(i===current?' selected':'')} onMouseDown={event=>event.preventDefault()} onClick={()=>choose(skill)}>
        <strong>{refs?'@':'/'}{'positions' in skill&&Array.isArray(skill.positions)?<Highlight name={skill.name} positions={skill.positions}/>:skill.name}</strong><span>{skill.description}</span>
        {!refs&&options.filter(item=>item.name===skill.name).length>1&&<small>{skill.path}</small>}
      </div>)}</div>
    </div>}
  </div>;
}


function Highlight({name,positions}:{name:string;positions:number[]}){
  const selected=new Set(positions);
  return name.split('').map((c,i)=>selected.has(i)?<mark key={i}>{c}</mark>:c);
}
