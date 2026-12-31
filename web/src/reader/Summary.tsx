import {ReaderTab} from './ReaderTabs';
import {useContext,useLayoutEffect} from 'react';
import {handleEditorKeys,modKey,useEditorShortcuts} from './finishOnEscape';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {api,errorMessage,isAbort} from '../api';
import {Icon} from '../Icon';
import {Markdown} from '../Markdown';
import {useLeaveGuard} from '../route';
import {MarkdownEditor,type MarkdownEditorHandle} from './MarkdownEditor';
import {SummaryWindow} from './SummaryWindow';
import {useAutosave} from './useAutosave';
import type {Library,Route} from '../types';

const isFloatingNoteShortcut=(event:globalThis.KeyboardEvent)=>{
  if(event.repeat||event.isComposing||event.defaultPrevented||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return false;
  if(event.key.toLowerCase()!=='w')return false;
  const blocked='input,textarea,select,[contenteditable],dialog';
  return !(event.target as Element|null)?.closest?.(blocked)&&!(document.activeElement as Element|null)?.closest?.(blocked);
};

type Saved={body:string;revision:string;updated_at?:string};
type OnDocumentUpdated=(docId:string, updatedAt:string)=>void;
export function Summary({docId,library,target,tocTarget,route={},onClose,onDocumentUpdated}: {docId:string;library:Library;target?:HTMLElement|null;tocTarget?:HTMLElement|null;route?:Route;onClose?:()=>void;onDocumentUpdated?:OnDocumentUpdated}) {
  const {active,register}=useContext(ReaderTab);
  const [editing,setEditing]=useState(!!onClose),[ready,setReady]=useState(false);
  const [loadError,setLoadError]=useState(''),[finishing,setFinishing]=useState(false);
  const [pending,setPending]=useState(false),[attempt,setAttempt]=useState(0);
  const revision=useRef(''),input=useRef<MarkdownEditorHandle>(null);
  const editor=useAutosave('',async body=>{
    const result=await api<Saved>('/api/summary',{doc_id:docId,body,revision:revision.current});
    revision.current=result.revision;
    if(result.updated_at)onDocumentUpdated?.(docId,result.updated_at);
  },editing&&ready&&!finishing);
  useLeaveGuard(editing&&(editor.dirty||pending),editing&&editor.busy,active);
  const beforeClose=useRef(async()=>true);
  beforeClose.current=async()=>!editing||!ready||(!finishing&&input.current?.commit()!==false&&await editor.flush());
  useLayoutEffect(()=>register?.(()=>beforeClose.current()),[register]);
  useEffect(()=>{
    const abort=new AbortController();
    setReady(false);setLoadError('');
    api<Saved>(`/api/summary?doc_id=${encodeURIComponent(docId)}`,undefined,abort.signal)
      .then(data=>{if(!abort.signal.aborted){revision.current=data.revision;editor.reset(data.body);setReady(true);}})
      .catch(error=>{if(!isAbort(error))setLoadError(errorMessage(error));});
    return ()=>abort.abort();
  },[docId,attempt]);
  async function saveNow(){
    if(!editing||!ready||finishing)return;
    if(input.current?.commit()===false)return;
    await editor.flush();
  }
  useEditorShortcuts(active&&editing&&ready&&!finishing,saveNow,finish);
  useEffect(()=>{
    if(active&&onClose&&editing&&ready)input.current?.focus('end');
  },[!!onClose,editing,ready]);
  const closeWindow=useRef<()=>void>(undefined);
  closeWindow.current=()=>{if(ready)void finish();else onClose?.();};
  useEffect(()=>{
    if(!active||!onClose)return;
    const onKeyDown=(event:globalThis.KeyboardEvent)=>{
      if(isFloatingNoteShortcut(event)){
        event.preventDefault();
        closeWindow.current?.();
        return;
      }
      if(event.key==='Escape'&&!event.defaultPrevented&&!event.isComposing&&!(event.target as Element|null)?.closest?.('dialog')){
        event.preventDefault();
        closeWindow.current?.();
      }
    };
    window.addEventListener('keydown',onKeyDown);
    return ()=>window.removeEventListener('keydown',onKeyDown);
  },[active,!!onClose]);
  async function finish(){
    if(finishing||input.current?.commit()===false)return;
    setFinishing(true);
    try{if(await editor.flush()){stopEditing();}}
    finally{setFinishing(false);}
  }
  function stopEditing(){
    setPending(false);
    setEditing(false);
    onClose?.();
  }
  const [actionError,setActionError]=useState('');
  async function reloadLatest(){
    if(!window.confirm('载入最新版本会丢弃本地未保存的修改，确定继续吗？'))return;
    input.current?.cancelEdit();
    try{
      const data=await api<Saved>(`/api/summary?doc_id=${encodeURIComponent(docId)}`);
      revision.current=data.revision;
      editor.reset(data.body);
      setPending(false);setActionError('');
    }catch(error){setActionError('读取最新版本失败：'+errorMessage(error));}
  }
  const path=`wiki/summaries/${docId}.md`;
  const editorContent=<section className="reading-note-editor" aria-label="编辑阅读笔记" onKeyDown={event=>{
      event.stopPropagation();
      handleEditorKeys(event,saveNow,finish,!!onClose);
    }}>
      <MarkdownEditor ref={input} value={editor.draft} onChange={editor.change} label="阅读笔记正文" placeholder="用自己的话记下理解与收获，支持 Markdown。"
        path={path} library={library} docId={docId} disabled={finishing} compact={!!onClose} maxLength={200000}
        positionKey={path+(onClose?'.window':'.page')} tocTarget={onClose?undefined:tocTarget}
        previewLabel="预览阅读笔记" error={actionError||(editor.error?'自动保存失败：'+editor.error:'')} retrying={editor.retrying} conflict={editor.conflict}
        onRetry={()=>{if(input.current?.commit()!==false)void editor.flush();}}
        onReloadLatest={reloadLatest} onGetCopyText={()=>editor.current()}
        busy={editor.busy} dirty={editor.dirty||pending} savedAt={editor.savedAt} onPendingChange={setPending}>
        {editor.error&&!editor.retrying&&editor.dirty&&<button type="button" className="ghost-button" disabled={editor.busy||finishing} onClick={()=>{
          if(window.confirm('修改尚未保存，确定放弃未保存修改吗？')){input.current?.cancelEdit();editor.reset(editor.saved);stopEditing();}
        }}>放弃未保存修改</button>}
        <button type="button" className="ghost-button editor-primary" disabled={finishing} title={`完成（${modKey}Enter）`} onClick={()=>void finish()}><Icon name="check" size={15}/>{finishing?'正在保存…':'完成'}</button>
      </MarkdownEditor>
    </section>;
  const content=loadError?<div className="empty error" role="alert"><p>读取阅读笔记失败：{loadError}</p><button onClick={()=>setAttempt(attempt+1)}>重试读取</button></div>
    :!ready?<p role="status">正在读取阅读笔记…</p>
    :editing?editorContent:editor.saved.trim()?<Markdown text={editor.saved} path={path} library={library} route={route} tocTarget={tocTarget}/>:<div className="empty"><h2>还没有阅读笔记</h2><p>记下自己的理解、疑问和收获。</p><button onClick={()=>setEditing(true)}>开始记录</button></div>;
  if(onClose)return <SummaryWindow finishing={finishing} onClose={()=>{if(ready)void finish();else onClose();}}>{content}</SummaryWindow>;
  return <>
    {target&&ready&&!editing&&createPortal(<button className="icon-button" type="button" aria-label="编辑阅读笔记" title="编辑阅读笔记" onClick={()=>setEditing(true)}><Icon name="edit"/></button>,target)}
    {content}
  </>;
}


export function FloatingSummary({docId,library,onDocumentUpdated}:{docId:string;library:Library;onDocumentUpdated?:OnDocumentUpdated}) {
  const {active}=useContext(ReaderTab);
  const [open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  const restoreFocus=useRef(false);
  useEffect(()=>{
    if(!active||open)return;
    const onKeyDown=(event:globalThis.KeyboardEvent)=>{
      if(!isFloatingNoteShortcut(event))return;
      event.preventDefault();
      restoreFocus.current=false;
      setOpen(true);
    };
    window.addEventListener('keydown',onKeyDown);
    return ()=>window.removeEventListener('keydown',onKeyDown);
  },[active,open]);
  return <>
    <button ref={trigger} className="icon-button" type="button" aria-haspopup="dialog" aria-expanded={open}
      title="浮窗编辑阅读笔记（W）"
      aria-label="浮窗编辑阅读笔记"
      onClick={()=>{restoreFocus.current=true;setOpen(true);}}><Icon name="note"/></button>
    {open&&<Summary docId={docId} library={library} onDocumentUpdated={onDocumentUpdated} onClose={()=>{
      setOpen(false);
      if(restoreFocus.current)trigger.current?.focus({preventScroll:true});
      restoreFocus.current=false;
    }}/>}
  </>;
}
