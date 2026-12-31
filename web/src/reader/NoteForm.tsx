import {storageKey as scopedKey} from '../libraryScope';
import {newUuid} from '../uuid';
import {handleEditorKeys,useEditorShortcuts} from './finishOnEscape';
import {useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {ApiError,api,errorMessage,isAbort} from '../api';
import {canLeave,navigate,useLeaveGuard} from '../route';
import {EditorPage} from './EditorPage';
import {ReadingShell} from './ReadingShell';
import {type MarkdownEditorHandle} from './MarkdownEditor';
import {useAutosave} from './useAutosave';
import type {Library,Route} from '../types';

const empty={title:'',content:'',collections:[] as string[]};
type Draft=typeof empty;
type Source={title:string;body:string;revision:string;source:string;collections?:string[]};
type SavedNote={doc_id:string;title:string;source:string;revision:string;collections?:string[]};
type Recovery=Draft&{draftId?:string;saved?:Draft;document?:SavedNote;creation?:Draft};
const sameList=(a:string[]=[],b:string[]=[])=>a.length===b.length&&a.every((v,i)=>v===b[i]);
export function NoteForm({refresh,library,docId,route}: {refresh:()=>Promise<void>;library?:Library;docId?:string;route?:Route}) {
  const editing=!!docId;
  const [recovery]=useState<Recovery>(()=>{
    if(editing)return empty;
    const stored=JSON.parse(sessionStorage.getItem(scopedKey('wiki.noteDraft'))||'null');
    if(stored)return {...empty,...stored,collections:Array.isArray(stored.collections)?stored.collections:[]};
    return {...empty,collections:route?.collection?[route.collection]:[]};
  });
  const initial={title:recovery.title,content:recovery.content,collections:recovery.collections};
  const form=useRef(initial),note=useRef(recovery.document),creation=useRef(recovery.creation);
  const needsRefresh=useRef(!!recovery.document),completing=useRef(false);
  const draftId=useRef(recovery.draftId||newUuid());
  const input=useRef<MarkdownEditorHandle>(null);
  const [title,setTitle]=useState(initial.title),[collections,setCollections]=useState<string[]>(initial.collections),[collectionInput,setCollectionInput]=useState(''),[ready,setReady]=useState(!editing);
  const [loadError,setLoadError]=useState(''),[actionError,setActionError]=useState('');
  const [finishing,setFinishing]=useState(false),[leaving,setLeaving]=useState(false);
  const [refreshFailed,setRefreshFailed]=useState(false);
  const [pending,setPending]=useState(false);
  const editor=useAutosave(initial,save,ready&&!finishing&&!leaving&&(!!form.current.content.trim()||!!note.current),recovery.saved||empty);
  const dirty=editor.dirty||pending||!!creation.current||title.trim()!==(editor.draft.title||note.current?.title||'')||!sameList(collections,editor.draft.collections);
  const leaveState=useRef({dirty,busy:editor.busy});leaveState.current={dirty,busy:editor.busy};
  useLeaveGuard(!leaving&&dirty,!leaving&&(editor.busy||finishing));
  useEffect(()=>{
    if(!docId)return;
    const abort=new AbortController();
    api<Source>(`/api/source?doc_id=${encodeURIComponent(docId)}`,undefined,abort.signal)
      .then(source=>{
        if(abort.signal.aborted)return;
        note.current={...source,doc_id:docId};form.current={title:source.title,content:source.body,collections:source.collections||[]};
        setTitle(source.title);setCollections(form.current.collections);editor.reset(form.current);setReady(true);
      }).catch(error=>{if(!isAbort(error))setLoadError(errorMessage(error));});
    return ()=>abort.abort();
  },[docId]);
  useEffect(()=>{if(!editing&&!leaving)cache();},[title,collections,editor.draft,editor.saved,leaving]);
  useEffect(()=>()=>{
    // 已保存后直接切换导航，也结束这一篇；未保存草稿仍可在当前标签页恢复。
    if(!editing&&note.current&&!leaveState.current.dirty&&!leaveState.current.busy)sessionStorage.removeItem(scopedKey('wiki.noteDraft'));
  },[editing]);
  function cache(saved=editor.saved){
    if(!editing)sessionStorage.setItem(scopedKey('wiki.noteDraft'),JSON.stringify({...form.current,draftId:draftId.current,saved,document:note.current,creation:creation.current}));
  }
  function changeContent(content:string){
    form.current={...form.current,content};editor.change({...editor.current(),content});
  }
  function updateCollections(next:string[]){
    form.current={...form.current,collections:next};
    setCollections(next);
    editor.change({...editor.current(),collections:next});
  }
  function addCollection(raw=collectionInput){
    const name=raw.trim();
    if(!name)return true;
    if(name.length>60||/[\r\n,\[\]]/.test(name)){setActionError('资料集名称须为单行非空文本，最多 60 字，不能包含逗号或方括号。');return false;}
    setActionError('');
    setCollectionInput('');
    if(!form.current.collections.includes(name))updateCollections([...form.current.collections,name]);
    return true;
  }
  function removeCollection(name:string){
    updateCollections(form.current.collections.filter(item=>item!==name));
  }
  function commitTitle(){
    const value=form.current.title.trim();
    if(editing&&!value){setActionError('标题不能为空。');return false;}
    if(!value&&note.current){form.current={...form.current,title:note.current.title};setTitle(note.current.title);}
    setActionError('');
    if(value!==(editor.current().title||note.current?.title||''))editor.change({...editor.current(),title:value});
    return true;
  }
  async function save(draft:Draft){
    let metadataChanged=false;
    if(!note.current){
      if(!creation.current&&!draft.content.trim())throw new ApiError('请填写正文后创建笔记。',400);
      creation.current ||= draft;
      cache();
      const first=creation.current;
      note.current=await api<SavedNote>('/api/notes',{draft_id:draftId.current,title:first.title,content:first.content,collections:first.collections});
      creation.current=undefined;metadataChanged=true;
      if(!form.current.title.trim()){
        form.current={...form.current,title:note.current.title};setTitle(note.current.title);
      }
      cache(first);
      // 重试首次创建时，先确认原来的记录，再保存其间继续输入的内容。
      if(first.title!==draft.title||first.content!==draft.content||!sameList(first.collections,draft.collections))await updateSource(draft);
    }else{
      metadataChanged=(!!draft.title&&draft.title!==note.current.title)||!sameList(draft.collections,note.current.collections||[]);
      await updateSource(draft);
    }
    cache(draft);
    needsRefresh.current=true;
    if(metadataChanged&&!completing.current){
      try{await refreshLibrary();}
      catch(error){setRefreshFailed(true);setActionError('内容已保存，刷新失败：'+errorMessage(error));}
    }
  }
  async function updateSource(draft:Draft){
    const current=note.current!;
    const source=await api<Source>('/api/source',{doc_id:current.doc_id,revision:current.revision,title:draft.title||current.title,body:draft.content,collections:draft.collections});
    note.current={...source,doc_id:current.doc_id};
  }
  async function saveNow(){
    if(completing.current||!ready||finishing)return;
    if(input.current?.commit()===false)return;
    if(!addCollection())return;
    if(!form.current.content.trim()&&!note.current&&!editor.busy&&!creation.current){
      if(form.current.title.trim())setActionError('请填写正文后保存。');
      return;
    }
    if(!commitTitle())return;
    await editor.flush(!!creation.current);
  }
  useEditorShortcuts(ready&&!finishing&&!leaving,saveNow,finish);
  async function refreshLibrary(){
    if(!needsRefresh.current)return;
    await refresh();needsRefresh.current=false;setRefreshFailed(false);
  }
  function leave(showSaved=true){
    flushSync(()=>setLeaving(true));
    if(!editing)sessionStorage.removeItem(scopedKey('wiki.noteDraft'));
    const id=note.current?.doc_id;
    navigate(id?{...(editing?route:{}),page:'library',doc:id,view:'source',saved:showSaved?'1':'',...(!editing?{type:'user_note'}:{})}:{page:'library'});
  }
  async function finish(){
    if(completing.current||!ready)return;
    if(input.current?.commit()===false)return;
    if(!addCollection())return;
    if(!form.current.content.trim()&&!note.current&&!editor.busy&&!creation.current){
      if(!form.current.title.trim()){leave();return;}
      setActionError('请填写正文后完成。');return;
    }
    if(!commitTitle())return;
    completing.current=true;setFinishing(true);setActionError('');
    try{
      if(!await editor.flush(!!creation.current))return;
      await refreshLibrary();leave();
    }catch(error){setRefreshFailed(true);setActionError('内容已保存，刷新失败：'+errorMessage(error));}
    finally{completing.current=false;setFinishing(false);}
  }
  async function discard(){
    if(!window.confirm('确定放弃未保存的修改？已经自动保存的内容会保留。'))return;
    input.current?.cancelEdit();
    completing.current=true;setFinishing(true);
    editor.reset(editor.saved);
    form.current={...editor.saved,title:editor.saved.title||note.current?.title||'',collections:editor.saved.collections||[]};setTitle(form.current.title);setCollections(form.current.collections);setCollectionInput('');
    if(!note.current){creation.current=undefined;draftId.current=newUuid();}
    try{await refresh();leave(false);}
    catch(error){setActionError('刷新失败：'+errorMessage(error));}
    finally{completing.current=false;setFinishing(false);}
  }
  function goBack(){
    if(!canLeave(dirty,editor.busy||finishing))return;
    input.current?.cancelEdit();
    leave(false);
  }
  async function reloadLatest(){
    const id=note.current?.doc_id;
    if(!id||!window.confirm('载入最新版本会丢弃本地未保存的修改，确定继续吗？'))return;
    input.current?.cancelEdit();
    try{
      const source=await api<Source>(`/api/source?doc_id=${encodeURIComponent(id)}`);
      note.current={...source,doc_id:id};
      form.current={title:source.title,content:source.body,collections:source.collections||[]};
      setTitle(source.title);setCollections(form.current.collections);setCollectionInput('');editor.reset(form.current);setPending(false);setActionError('');
      cache(form.current);
    }catch(error){setActionError('读取最新版本失败：'+errorMessage(error));}
  }
  function getCopyText(){
    const current=editor.current();
    const currentTitle=form.current.title.trim();
    return currentTitle&&currentTitle!==note.current?.title?`# ${currentTitle}\n\n${current.content}`:current.content;
  }
  const error=loadError?'读取原文失败：'+loadError:actionError||(editor.error?'自动保存失败：'+editor.error:'');
  const availableCollections=(library?.collections||[]).map(c=>c.name).filter(name=>!collections.includes(name));
  const collectionsField=<div className="note-collections" role="group" aria-label="所属资料集">
    <span className="note-collections-label">资料集</span>
    {collections.map(name=><span key={name} className="note-collection-chip">{name}<button type="button" disabled={!ready||finishing} aria-label={`移除资料集 ${name}`} onClick={()=>removeCollection(name)}>×</button></span>)}
    <input aria-label="添加资料集" list="note-collections-list" disabled={!ready||finishing} value={collectionInput} maxLength={60}
      placeholder="选择或输入新资料集，回车添加"
      onChange={event=>setCollectionInput(event.target.value)}
      onKeyDown={event=>{if(event.nativeEvent.isComposing)return;if(event.key==='Enter'){event.preventDefault();addCollection();}else if(event.key==='Backspace'&&!collectionInput&&collections.length){removeCollection(collections[collections.length-1]);}}}/>
    {collectionInput.trim()&&<button type="button" className="ghost-button note-collection-add" disabled={!ready||finishing} onClick={()=>addCollection()}>添加</button>}
    <datalist id="note-collections-list">{availableCollections.map(name=><option key={name} value={name}/>)}</datalist>
  </div>;
  return <ReadingShell className="note-shell">{tocTarget=><section className="note-page"><EditorPage icon="file" heading={editing?'编辑笔记':'记一篇笔记'} onBack={goBack} onFinish={finish}
    onKeyDown={event=>handleEditorKeys(event,saveNow,finish)} ready={ready} loadingText="正在读取原文…" loadError={loadError}
    titleLabel={editing?'标题':'标题（可选）'} titleSrOnly titleValue={title} titleMaxLength={80}
    titlePlaceholder="给这篇笔记起个标题" titleHint={editing?'标题':'标题可选，留空时取正文首行'}
    onTitleChange={value=>{form.current={...form.current,title:value};setTitle(value);}} onTitleBlur={commitTitle} titleExtra={collectionsField}
    editorRef={input} positionKey={docId??'draft:'+draftId.current} tocTarget={tocTarget} draftPosition={!editing}
    body={editor.draft.content} onBodyChange={changeContent} bodyLabel="正文" bodyPlaceholder="写下此刻想留下的内容，支持 Markdown。"
    library={library} docId={note.current?.doc_id} path={note.current?.source||'source/notes/new.md'} bodyMaxLength={editing?undefined:20000}
    busy={editor.busy} retrying={editor.retrying} conflict={!!note.current&&editor.conflict} dirty={dirty} savedAt={editor.savedAt} error={error} onPendingChange={setPending}
    onRetry={editor.error?()=>{if(input.current?.commit()!==false&&commitTitle())void editor.flush(!!creation.current);}:undefined}
    onReloadLatest={note.current?()=>void reloadLatest():undefined} onGetCopyText={getCopyText}
    canDiscard={!!editor.error&&!editor.retrying&&dirty} onDiscard={()=>void discard()} finishing={finishing}
    finishLabel={finishing?'正在完成…':refreshFailed?'刷新并打开':'完成'}/></section>}</ReadingShell>;
}
