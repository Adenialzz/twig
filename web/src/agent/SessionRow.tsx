import {useEffect,useId,useRef,useState} from 'react';
import {api,errorMessage} from '../api';
import {Icon} from '../Icon';
import {href} from '../route';
import type {Session} from '../types';

type Action='pin'|'unpin'|'rename'|'archive'|'restore'|'delete';

function DeleteSessionDialog({title,saving,error,onCancel,onConfirm}:{
  title:string;saving:boolean;error:string;onCancel:()=>void;onConfirm:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const headingId=useId();
  useEffect(()=>{
    const modal=dialog.current!;
    if(typeof modal.showModal==='function')modal.showModal();
    else modal.setAttribute('open','');
    return ()=>{if(modal.open)modal.close?.();};
  },[]);
  return <dialog ref={dialog} className="confirm-dialog" aria-labelledby={headingId}
    onCancel={event=>{event.preventDefault();if(!saving)onCancel();}}>
    <h1 id={headingId}>删除会话</h1>
    <p>从工作台永久删除「{title}」及其聊天记录？此操作无法撤销。原生 CLI 会话和项目文件会保留。</p>
    {error&&<div className="agent-error" role="alert">{error}</div>}
    <footer>
      <button type="button" autoFocus disabled={saving} onClick={onCancel}>取消</button>
      <button type="button" className="danger" disabled={saving} onClick={onConfirm}>{saving?'正在删除…':'确认删除'}</button>
    </footer>
  </dialog>;
}

const stateDot:Partial<Record<Session['state'],string>>={
  running:'running',
  verifying:'running',
  waiting:'waiting',
  failed:'failed',
};

export function SessionRow({session,current,badge,meta,hint,onOpen,onDeleted}:{
  session:Session;current:boolean;badge:string;meta?:string;hint:string;onOpen:()=>void;onDeleted:(id:string)=>void;
}){
  const [mode,setMode]=useState<'menu'|'rename'|'confirm-delete'>();
  const [title,setTitle]=useState(''),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const row=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),skipBlur=useRef(false);
  const busy=['running','waiting','verifying'].includes(session.state);
  const dot=stateDot[session.state];

  useEffect(()=>{
    if(mode!=='menu')return;
    row.current?.scrollIntoView({block:'nearest'});
    function outside(event:PointerEvent){
      if(!row.current?.contains(event.target as Node))setMode(undefined);
    }
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[mode]);

  function cancelRename(){
    skipBlur.current=true;
    setMode(undefined);setError('');
  }

  function commitRename(){
    if(saving)return;
    const next=title.trim();
    if(!next||next===session.title){cancelRename();return;}
    void change('rename',next);
  }

  async function change(action:Action,nextTitle?:string){
    if(saving)return;
    setSaving(true);setError('');
    try{
      await api('/api/agent/sessions',{thread_id:session.id,action,title:action==='rename'?(nextTitle??title.trim()):undefined});
      setMode(undefined);
      if(action==='delete')onDeleted(session.id);
    }catch(e){setError(errorMessage(e));}
    finally{setSaving(false);}
  }

  return <div ref={row} className={'session-row'+(current?' active':'')+(mode==='menu'?' menu-open':'')} onKeyDown={event=>{
    if(event.key==='Escape'&&!event.nativeEvent.isComposing&&!saving&&mode!=='confirm-delete'){
      cancelRename();trigger.current?.focus();
    }
  }}>
    {mode==='rename'?<form onSubmit={event=>{event.preventDefault();commitRename();}}
      onBlur={event=>{
        if(skipBlur.current||saving)return;
        if(event.currentTarget.contains(event.relatedTarget as Node))return;
        commitRename();
      }}>
      <input aria-label="会话名称" autoFocus onFocus={event=>event.target.select()} value={title}
        onChange={event=>setTitle(event.target.value)} disabled={saving}/>
      <button aria-label="保存名称" disabled={saving||!title.trim()}><Icon name="check"/></button>
      <button aria-label="取消改名" type="button" disabled={saving} onMouseDown={event=>event.preventDefault()} onClick={cancelRename}><Icon name="close"/></button>
    </form>:<>
      <a className="agent-history-item" aria-current={current?'page':undefined} title={hint}
        href={href({page:'agent',thread:session.id})} onClick={()=>{setMode(undefined);onOpen();}}>
        <span className="session-title-line">
          {session.unread&&<i className="session-unread" aria-label="未读"/>}
          {dot&&<i className={'session-dot '+dot} aria-hidden="true"/>}
          <span className="session-title-text">{session.title}</span>
          <span className="session-runtime">{badge}</span>
        </span>
        {meta&&<small className="session-meta">{meta}</small>}
      </a>
      <button ref={trigger} className="session-more" aria-label={'会话操作 '+session.title}
        aria-expanded={mode==='menu'} disabled={saving} onClick={()=>{setMode(mode==='menu'?undefined:'menu');setError('');}}>
        <Icon name="more" size={16}/>
      </button>
      {mode==='menu'&&<div className="session-menu" role="group" aria-label="会话操作">
        <button disabled={saving} onClick={()=>void change(session.pinned?'unpin':'pin')}>{session.pinned?'取消置顶':'置顶'}</button>
        <button disabled={saving} onClick={()=>{skipBlur.current=false;setTitle(session.title);setMode('rename');}}><Icon name="edit" size={14}/>重命名</button>
        <button disabled={saving||busy} onClick={()=>void change(session.archived?'restore':'archive')}>
          <Icon name={session.archived?'undo':'archive'} size={14}/>{session.archived?'取消归档':'归档'}
        </button>
        <button className="session-delete" disabled={saving||busy} onClick={()=>{setError('');setMode('confirm-delete');}}><Icon name="trash" size={14}/>删除</button>
      </div>}
    </>}
    {mode==='confirm-delete'&&<DeleteSessionDialog title={session.title} saving={saving} error={error}
      onCancel={()=>{setMode(undefined);setError('');}} onConfirm={()=>void change('delete')}/>}
    {error&&mode!=='confirm-delete'&&<small role="alert">{error}</small>}
  </div>;
}
