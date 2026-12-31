import {useEffect,useRef,useState,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {api,errorMessage,isAbort} from '../api';
import {Icon} from '../Icon';
import {paintAnnotations,selectionAnchor,type Anchor,type Annotation} from './annotations';
import './annotations.css';

export function useAnnotations(root:RefObject<HTMLElement|null>,key:string|undefined,html:string,toolbarTarget?:HTMLElement|null,requestedId?:string) {
  const [items,setItems]=useState<Annotation[]>([]),[loaded,setLoaded]=useState(false),[error,setError]=useState('');
  const [selection,setSelection]=useState<{anchor:Anchor;x:number;y:number}>(),[active,setActive]=useState<string[]>([]);
  const [draft,setDraft]=useState(''),[composing,setComposing]=useState(false),[open,setOpen]=useState(false),[busy,setBusy]=useState(false);
  const [positions,setPositions]=useState(new Map<string,number|null>());
  const generation=useRef(0),saving=useRef(false);
  useEffect(()=>{
    const version=++generation.current;
    setItems([]);setLoaded(false);setError('');setSelection(undefined);setActive([]);setDraft('');setOpen(false);setComposing(false);setBusy(false);saving.current=false;
    if(!key)return;
    const abort=new AbortController();
    api<Annotation[]>(`/api/annotations?key=${encodeURIComponent(key)}`,undefined,abort.signal).then(data=>{if(version===generation.current){setItems(data);setLoaded(true);}}).catch(e=>{if(!isAbort(e)&&version===generation.current)setError(errorMessage(e));});
    return ()=>{abort.abort();generation.current++;};
  },[key]);
  useEffect(()=>{
    if(!key||!root.current)return;
    setPositions(paintAnnotations(root.current,items));
  },[key,html,items]);
  useEffect(()=>{
    const article=root.current;
    if(!key||!loaded||!article)return;
    const select=()=>{
      if(saving.current)return;
      const selected=window.getSelection();
      if(!selected?.rangeCount||selected.isCollapsed){if(!composing)setSelection(undefined);return;}
      const range=selected.getRangeAt(0),anchor=selectionAnchor(article,range);
      if(!anchor){if(!composing)setSelection(undefined);return;}
      const rect=range.getBoundingClientRect();
      setSelection({anchor,x:Math.max(8,Math.min(rect.left,window.innerWidth-240)),y:Math.max(8,Math.min(rect.bottom+8,window.innerHeight-65))});
      setActive([]);setDraft('');setComposing(false);
    };
    const click=(event:MouseEvent)=>{
      if(!window.getSelection()?.isCollapsed)return;
      const mark=(event.target as Element).closest<HTMLElement>('mark[data-annotations]');
      if(mark){event.preventDefault();setActive(mark.dataset.annotations!.split(' '));setOpen(true);setSelection(undefined);setDraft('');}
    };
    const dismiss=(event:Event)=>{
      if(event.type==='keydown'&&(event as KeyboardEvent).key!=='Escape')return;
      if(!composing)setSelection(undefined);
    };
    article.addEventListener('mouseup',select);article.addEventListener('keyup',select);article.addEventListener('touchend',select);article.addEventListener('click',click);
    document.addEventListener('keydown',dismiss);document.addEventListener('scroll',dismiss,true);
    return ()=>{article.removeEventListener('mouseup',select);article.removeEventListener('keyup',select);article.removeEventListener('touchend',select);article.removeEventListener('click',click);document.removeEventListener('keydown',dismiss);document.removeEventListener('scroll',dismiss,true);};
  },[key,loaded,composing]);
  async function save(payload:Record<string,unknown>) {
    if(saving.current)return;
    saving.current=true;setBusy(true);setError('');const version=generation.current;
    try {
      const data=await api<Annotation[]>('/api/annotations',{key,...payload});
      if(version!==generation.current)return;
      setItems(data);setActive(ids=>ids.filter(id=>data.some(item=>item.id===id)));setSelection(undefined);setComposing(false);setDraft('');window.getSelection()?.removeAllRanges();
    } catch(e){if(version===generation.current)setError(errorMessage(e));}
    finally{if(version===generation.current){saving.current=false;setBusy(false);}}
  }
  function jump(id:string){
    const mark=[...root.current!.querySelectorAll<HTMLElement>('mark[data-annotations]')].find(m=>m.dataset.annotations!.split(' ').includes(id));
    if(!mark)return;
    for(let parent=mark.parentElement;parent;parent=parent.parentElement)if(parent instanceof HTMLDetailsElement)parent.open=true;
    mark.scrollIntoView({block:'center',behavior:'smooth'});
  }
  useEffect(()=>{
    if(!requestedId||!loaded||!positions.has(requestedId))return;
    setActive([requestedId]);setOpen(true);setComposing(false);
    jump(requestedId);
  },[requestedId,loaded,positions]);
  useEffect(()=>{
    if(!open)return;
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);setComposing(false);}};
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[open]);
  if(!key)return null;
  const ordered=[...items].sort((a,b)=>(positions.get(a.id)??Infinity)-(positions.get(b.id)??Infinity));
  const visible=active.length?ordered.filter(i=>active.includes(i.id)):ordered;
  const toggle=<button type="button" className={toolbarTarget?'icon-button':'annotation-button annotation-toggle'} aria-label={`批注（${items.length}）`} title={`批注（${items.length}）`} aria-expanded={open} onClick={()=>{setOpen(!open);setActive([]);setComposing(false);}}><Icon name="comment"/>{!toolbarTarget&&<span>批注</span>}{items.length>0&&<span className="annotation-count">{items.length}</span>}</button>;
  return <>
    {toolbarTarget?createPortal(toggle,toolbarTarget):toolbarTarget===undefined?<div className="annotations-tools">{toggle}<span className="annotation-hint">{loaded?'选中文字可划线或评论':error?'':'正在读取批注…'}</span></div>:null}
    {error&&!open&&<p role="alert" className="annotation-error">批注操作失败：{error}</p>}
    {selection&&!composing&&<div className="annotation-toolbar" role="toolbar" aria-label="文字批注" style={{left:selection.x,top:selection.y}} onMouseDown={e=>e.preventDefault()}>
      <button className="annotation-button" onClick={()=>window.dispatchEvent(new CustomEvent('wiki-ask',{detail:{key,quote:selection.anchor.quote}}))}><Icon name="agent"/>提问</button>
      <button className="annotation-button" disabled={busy} onClick={()=>void save({action:'create',anchor:selection.anchor})}><Icon name="underline"/>划线</button>
      <button className="annotation-button" disabled={busy} onClick={()=>{setComposing(true);setOpen(true);}}><Icon name="comment"/>评论</button>
      <span className="annotation-toolbar-divider"/>
      <button className="icon-button" aria-label="取消选择" onClick={()=>{setSelection(undefined);setComposing(false);}}><Icon name="close" size={14}/></button>
    </div>}
    {open&&<aside className="annotations-panel" aria-label="阅读批注">
      <div className="annotation-heading"><div><Icon name="comment"/><strong>阅读批注</strong><span className="annotation-count">{items.length}</span></div><button className="icon-button" aria-label="关闭" title="关闭批注" onClick={()=>{setOpen(false);setComposing(false);}}><Icon name="close"/></button></div>
      <div className="annotations-body">
      {error&&<p role="alert" className="annotation-error">批注操作失败：{error}</p>}
      {composing&&selection?<form className="annotation-compose" onSubmit={e=>{e.preventDefault();void save({action:'create',anchor:selection.anchor,text:draft});}}>
        <div className="annotation-label">选中原文</div><blockquote>{selection.anchor.quote}</blockquote>
        <textarea autoFocus aria-label="评论内容" placeholder="写下你的想法…" value={draft} maxLength={20000} onChange={e=>setDraft(e.target.value)}/>
        <div className="annotation-actions"><button className="annotation-button" type="button" onClick={()=>{setComposing(false);setSelection(undefined);setDraft('');}}>取消</button><button className="annotation-button annotation-primary" disabled={busy||!draft.trim()}>保存评论<Icon name="arrow" size={14}/></button></div>
      </form>:<>
        {active.length>0&&<button className="annotation-button annotation-back" onClick={()=>{setActive([]);setDraft('');}}><Icon name="back" size={14}/>查看全部批注</button>}
        {!items.length&&<div className="annotation-empty"><Icon name="underline" size={24}/><strong>留下阅读中的想法</strong><p>暂无批注，选中正文中的文字开始。</p></div>}
        {visible.map(item=><section key={item.id} className="annotation-entry">
          <div className="annotation-entry-heading"><div className="annotation-entry-title"><strong>划线 {ordered.indexOf(item)+1}</strong><span>· {item.comments.length} 条评论</span></div>{positions.get(item.id)!==null&&<button className="annotation-button annotation-locate" onClick={()=>jump(item.id)}>定位原文<Icon name="arrow" size={14}/></button>}</div>
          <blockquote>{item.anchor.quote}</blockquote>
          {positions.get(item.id)===null&&<p className="annotation-error">原文有变化，暂时无法定位；批注已保留。</p>}
          {item.comments.length>0&&<div className="annotation-comments">{item.comments.map((comment,index)=><div className="annotation-comment" key={comment.id}><div className="annotation-comment-label"><Icon name="comment" size={13}/>评论 {index+1}</div><p>{comment.text}</p><button className="annotation-button annotation-delete" disabled={busy} onClick={()=>void save({action:'delete_comment',id:item.id,comment_id:comment.id})}>删除评论</button></div>)}</div>}
          {active.includes(item.id)&&<form className="annotation-compose" onSubmit={e=>{e.preventDefault();void save({action:'comment',id:item.id,text:draft});}}><textarea aria-label="评论内容" placeholder="继续写下你的想法…" maxLength={20000} value={draft} onChange={e=>setDraft(e.target.value)}/><div className="annotation-actions"><button className="annotation-button annotation-primary" disabled={busy||!draft.trim()}>添加评论<Icon name="plus" size={14}/></button></div></form>}
          <div className="annotation-entry-footer">
            {!active.includes(item.id)&&<button className="annotation-button" onClick={()=>{setActive([item.id]);setDraft('');}}><Icon name="comment" size={14}/>评论</button>}
            <button className="annotation-button annotation-delete" disabled={busy} onClick={()=>{if(item.comments.length&&!window.confirm('取消划线会同时删除这条划线的评论，确定删除？'))return;void save({action:'delete',id:item.id});}}>取消划线{item.comments.length?'及评论':''}</button>
          </div>
        </section>)}
      </>}
      </div>
    </aside>}
  </>;
}
