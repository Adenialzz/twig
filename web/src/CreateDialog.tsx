import {newUuid} from './uuid';
import {lazy,Suspense,useLayoutEffect,useRef,useState} from 'react';
import {api,errorMessage} from './api';
import {Icon} from './Icon';
import {currentRoute,navigate} from './route';
import type {Library} from './types';

const NoteForm=lazy(()=>import('./reader/NoteForm').then(module=>({default:module.NoteForm})));
const tabs=[
  {key:'note',label:'记一篇笔记',icon:'note'},
  {key:'external',label:'收录外部资料',icon:'link'},
] as const;

export function CreateDialog({onClose,refresh,library}:{onClose:()=>void;refresh:()=>Promise<void>;library?:Library}){
  const dialog=useRef<HTMLDialogElement>(null),input=useRef<HTMLInputElement>(null);
  const [active,setActive]=useState<'note'|'external'>('external');
  const [noteOpened,setNoteOpened]=useState(false);
  const [link,setLink]=useState(''),[instructions,setInstructions]=useState<string>();
  const [sending,setSending]=useState(false),[error,setError]=useState('');
  const [submitted,setSubmitted]=useState<string>();
  useLayoutEffect(()=>{
    const el=dialog.current!;
    if(el.showModal)el.showModal();
    else el.setAttribute('open','');
    input.current?.focus();
    return ()=>el.close?.();
  },[]);

  function selectTab(key:typeof active){
    if(sending)return;
    if(key==='note')setNoteOpened(true);
    setActive(key);
  }
  function openThread(id:string){
    navigate({page:'agent',thread:id});
    // 离开编辑页时可能被未保存的草稿拦住。重试跳转时不能再次提交。
    if(currentRoute().thread===id)onClose();
    else setSubmitted(id);
  }
  async function submit(){
    if(submitted){openThread(submitted);return;}
    const url=link.trim();
    if(sending||!url)return;
    try{
      if(!/^https?:\/\/\S+$/i.test(url)||!new URL(url).hostname)throw new Error();
    }catch{
      setError('请粘贴以 https:// 或 http:// 开头的完整链接。');
      input.current?.focus();
      return;
    }
    const detail=instructions?.trim();
    const text='请收录外部资料 '+url+(detail?'\n'+detail:'');
    if(text.length>60000){setError('链接和说明过长，请缩短后再试。');return;}
    const saved=localStorage.getItem('wiki.runtime');
    const runtime=saved==='dsh'||saved==='agy'?saved:'codex';
    setSending(true);
    setError('');
    try{
      const {thread_id}=await api<{thread_id:string}>('/api/agent/send',{workspace:'Wiki',runtime,text});
      setSending(false);
      openThread(thread_id);
    }catch(reason){
      setSending(false);
      setError(errorMessage(reason));
    }
  }
  return <dialog className="intake-dialog" ref={dialog} aria-label="新建或收录"
    onCancel={event=>{event.preventDefault();if(!sending)onClose();}}
    onKeyDown={event=>{
      event.stopPropagation();
      if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();if(!sending)onClose();}
    }}
    onClick={event=>{if(event.target===event.currentTarget&&!sending)onClose();}}>
    <div className="create-body">
      {!submitted&&<div className="create-actions"><div className="create-options" role="tablist" aria-label="新建类型" onKeyDown={event=>{
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
        event.preventDefault();
        const next=event.key==='Home'?'note':event.key==='End'?'external':active==='note'?'external':'note';
        selectTab(next);
        document.getElementById('create-tab-'+next)?.focus();
      }}>
        {tabs.map(({key,label,icon})=><button key={key} type="button" role="tab" id={'create-tab-'+key}
          aria-selected={active===key} aria-controls={'create-panel-'+key} tabIndex={active===key?0:-1}
          disabled={sending} onClick={event=>{
            const tab=event.currentTarget;
            selectTab(key);
            requestAnimationFrame(()=>{
              if(document.activeElement===tab||document.activeElement===document.body)
                dialog.current?.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) [data-entry]')?.focus();
            });
          }}><Icon name={icon} size={16}/>{label}</button>)}
      </div>
        <button type="button" className="ghost-button" disabled={sending} onClick={()=>{
          const doc=newUuid();
          navigate({page:'journal',doc,mode:'new'});
          if(currentRoute().doc===doc)onClose();
        }}><Icon name="journal" size={16}/>写随笔</button>
      </div>}
      <div role="tabpanel" id="create-panel-note" aria-labelledby="create-tab-note" hidden={active!=='note'}>
        {noteOpened&&<Suspense fallback={<p role="status">正在打开笔记…</p>}>
          <NoteForm refresh={refresh} library={library} quick={{onClose,onBusy:setSending}}/>
        </Suspense>}
      </div>
      <div role={submitted?undefined:'tabpanel'} id="create-panel-external" aria-labelledby={submitted?undefined:'create-tab-external'} hidden={active!=='external'}>
        <form noValidate onSubmit={event=>{event.preventDefault();void submit();}}>
          {submitted?<p role="status">已提交收录。当前页面有未保存的修改，稍后可以在工作台查看这次会话。</p>:<>
            <p>粘贴网页、论文或仓库链接。</p>
            <label className="searchbox">
              <Icon name="link"/>
              <input ref={input} data-entry type="url" aria-label="资料链接" placeholder="https://…" autoComplete="off" spellCheck={false}
                value={link} onChange={event=>{setLink(event.target.value);setError('');}} required readOnly={sending}/>
            </label>
            {instructions!==undefined&&<textarea autoFocus rows={2} aria-label="补充说明" placeholder="例如，重点整理实验方法"
              value={instructions} onChange={event=>{setInstructions(event.target.value);setError('');}} readOnly={sending}/>}
            {error&&<div className="error" role="alert">{error}</div>}
          </>}
          <footer>
            {!submitted&&instructions===undefined&&<button type="button" className="intake-extra" disabled={sending} onClick={()=>setInstructions('')}>
              <Icon name="plus" size={14}/>补充说明
            </button>}
            <button type="button" className="ghost-button" disabled={sending} onClick={onClose}>{submitted?'留在此页':'取消'}</button>
            <button type="submit" className="ghost-button intake-submit" disabled={sending||!link.trim()}>{submitted?'打开会话':sending?'提交中…':'收录'}</button>
          </footer>
        </form>
      </div>
    </div>
  </dialog>;
}
