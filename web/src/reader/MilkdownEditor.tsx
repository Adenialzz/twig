import {useEffect,useLayoutEffect,useRef,useState,useImperativeHandle,type Ref} from 'react';
import {Toolbar} from './Toolbar';
import {createPortal} from 'react-dom';
import type {EditorOptions,EditorRuntime,ToolbarState} from './editorRuntime';
import type {MarkdownEditorHandle} from './MarkdownEditor';
import {altKey,isMac,modKey,shiftKey} from './finishOnEscape';
import {Icon,type IconName} from '../Icon';
import './editor.css';

const shortcuts:Record<string,string>={
  bold:`${modKey}B`,
  italic:`${modKey}I`,
  bullet:`${modKey}${altKey}8`,
  ordered:`${modKey}${altKey}7`,
  quote:`${modKey}${shiftKey}B`,
  strike:`${modKey}${altKey}X`,
  'inline-code':`${modKey}E`,
  code:`${modKey}${altKey}C`,
  undo:`${modKey}Z`,
  redo:isMac?'⌘⇧Z / ⌘Y':'Ctrl+Y / Ctrl+Shift+Z',
};

const emptyToolbar:ToolbarState={
  block:'heading-0',bold:false,italic:false,strike:false,inlineCode:false,
  bullet:false,ordered:false,task:false,quote:false,inTable:false,
  canUndo:false,canRedo:false,hasEdited:false,
};

export function MilkdownEditor({ref,onFallback,onPendingChange,onReady,onEdited,toolbarTarget,compact=false,...options}:EditorOptions&{ref?:Ref<MarkdownEditorHandle>;onFallback:(reason:string,lines?:number[])=>void;onPendingChange?:(pending:boolean)=>void;onReady?:(ready:boolean)=>void;onEdited?:(edited:boolean)=>void;toolbarTarget?:HTMLElement|null;compact?:boolean}){
  const root=useRef<HTMLDivElement>(null),runtime=useRef<EditorRuntime|null>(null);
  const menu=useRef<HTMLDetailsElement>(null),tableBar=useRef<HTMLDivElement>(null);
  const [toolbarState,setToolbarState]=useState<ToolbarState>(emptyToolbar);
  const [focused,setFocused]=useState(false);
  const [tablePos,setTablePos]=useState<{top:number;left:number}|null>(null);
  const onEditedRef=useRef(onEdited);onEditedRef.current=onEdited;
  const syncState=(state:ToolbarState)=>{setToolbarState(state);onEditedRef.current?.(state.hasEdited);};
  const latest=useRef({...options,onPendingChange,onStateChange:syncState});
  latest.current={...options,onPendingChange,onStateChange:syncState};
  const fallback=useRef(onFallback);fallback.current=onFallback;
  const [ready,setReady]=useState(false);
  useImperativeHandle(ref,()=>({commit(){
    if(runtime.current?.commit()===false)return false;
    const value=runtime.current?.read();
    if(value!==undefined&&value!==latest.current.value)latest.current.onChange(value);
    return true;
  },cancelEdit:()=>runtime.current?.cancelEdit(),focus:(position?:'start'|'end')=>runtime.current?.focusStart(position),focusHeading:(domIndex:number)=>runtime.current?.focusHeading(domIndex)??null}),[]);
  useEffect(()=>{
    let cancelled=false,instance:EditorRuntime|undefined,detach=()=>{};
    const host=document.createElement('div');root.current!.append(host);
    void import('./editorRuntime').then(({createEditor})=>createEditor(host,latest.current)).then(async created=>{
      instance=created;
      if(cancelled){await instance.destroy();return;}
      runtime.current=instance;
      const reason=instance.reason||instance.setValue(latest.current.value);
      if(reason){fallback.current(reason,instance.fallbackLines);return;}
      instance.update(latest.current);
      syncState(instance.state());
      const dom=instance.view.dom;
      const onFocus=()=>setFocused(true);
      const onBlur=(event:FocusEvent)=>{
        const target=event.relatedTarget as Node|null;
        if(target&&tableBar.current?.contains(target))return;
        setFocused(false);
      };
      dom.addEventListener('focus',onFocus);dom.addEventListener('blur',onBlur);
      detach=()=>{dom.removeEventListener('focus',onFocus);dom.removeEventListener('blur',onBlur);};
      setReady(true);onReady?.(true);
    }).catch(error=>{if(!cancelled)fallback.current(`可视编辑器加载失败：${error instanceof Error?error.message:String(error)}`);});
    return ()=>{cancelled=true;detach();runtime.current=null;host.remove();if(instance)void instance.destroy();};
  },[]);
  useEffect(()=>{
    const instance=runtime.current;if(!instance)return;
    instance.update(latest.current);
    const reason=instance.setValue(options.value);if(reason)onFallback(reason,instance.fallbackLines);
  },[options.value,options.disabled,options.path,options.maxLength]);
  useEffect(()=>{
    const dismiss=(event:PointerEvent)=>{if(!menu.current?.contains(event.target as Node))menu.current?.removeAttribute('open');};
    document.addEventListener('pointerdown',dismiss);
    return ()=>document.removeEventListener('pointerdown',dismiss);
  },[]);
  useLayoutEffect(()=>{
    if(!ready||!toolbarState.inTable||!focused||options.disabled){setTablePos(null);return;}
    const table=runtime.current?.tableElement(),container=root.current;
    if(!table||!container){setTablePos(null);return;}
    const tableRect=table.getBoundingClientRect(),rootRect=container.getBoundingClientRect();
    const barHeight=tableBar.current?.offsetHeight||36;
    setTablePos({
      top:Math.max(4,tableRect.top-rootRect.top-barHeight-6),
      left:Math.max(8,tableRect.left-rootRect.left),
    });
  },[ready,toolbarState,focused,options.disabled,options.value]);
  function run(action:string){menu.current?.removeAttribute('open');runtime.current?.run(action);}
  function edit(kind:'link'|'image'|'math'){runtime.current?.insertInPlace(kind);}
  function tool(action:string,label:string,icon:IconName,showLabel=false,pressed?:boolean){
    const shortcut=shortcuts[action];
    const title=shortcut?`${label}（${shortcut}）`:label;
    return <button key={action} type="button" aria-label={label} title={title} aria-pressed={pressed} disabled={!ready||options.disabled} onMouseDown={event=>event.preventDefault()} onClick={()=>run(action)}><Icon name={icon} size={17}/>{showLabel&&<span>{label}</span>}</button>;
  }
  const toolbar=<Toolbar className={compact?'editor-toolbar compact':'editor-toolbar'} label="Markdown 格式">
    <div className="editor-toolbar-scroll">
      <div className="editor-tool-group" role="group" aria-label="文字格式">
        <span className="editor-block-style"><select aria-label="段落格式" title={`段落格式（${modKey}${altKey}0–6）`} value={toolbarState.block} disabled={!ready||options.disabled} onChange={event=>{if(event.target.value)run(event.target.value);}}>
          <option value="" disabled>段落</option><option value="heading-0">正文</option>{[1,2,3,4,5,6].map(level=><option key={level} value={`heading-${level}`}>标题 {level}</option>)}
        </select><Icon name="down" size={12}/></span>
        {tool('bold','粗体','bold',false,toolbarState.bold)}{tool('italic','斜体','italic',false,toolbarState.italic)}
      </div>
      <div className="editor-tool-group" role="group" aria-label="列表与引用">
        {tool('bullet','无序列表','bullet',false,toolbarState.bullet)}{tool('ordered','有序列表','ordered',false,toolbarState.ordered)}{tool('task','任务列表','task',false,toolbarState.task)}{tool('quote','引用','quote',false,toolbarState.quote)}
      </div>
      <div className="editor-tool-group" role="group" aria-label="插入">
        {(['link','image','math'] as const).map((kind,index)=><button key={kind} type="button" aria-label={['链接','图片','公式'][index]} title={['链接','图片','公式'][index]} disabled={!ready||options.disabled} onMouseDown={event=>event.preventDefault()} onClick={()=>edit(kind)}><Icon name={kind==='math'?'formula':kind} size={17}/></button>)}
      </div>
    </div>
    <details ref={menu} className="editor-more" onKeyDown={event=>{if(event.key==='Escape'&&menu.current?.open){event.preventDefault();event.stopPropagation();menu.current.open=false;menu.current.querySelector('summary')?.focus();}}}>
      <summary aria-label="更多格式" title="更多格式" aria-disabled={!ready||options.disabled} onClick={event=>{if(!ready||options.disabled)event.preventDefault();}}><Icon name="more" size={18}/></summary>
      <div className="editor-menu">
        {compact&&<div className="editor-menu-grid editor-menu-history">{tool('undo','撤销','undo',true)}{tool('redo','重做','redo',true)}</div>}
        <div className="editor-menu-grid">{tool('strike','删除线','strike',true,toolbarState.strike)}{tool('inline-code','行内代码','code',true,toolbarState.inlineCode)}{tool('code','代码块','code',true)}{tool('table','插入表格','table',true)}</div>
      </div>
    </details>
    {!compact&&<div className="editor-tool-group editor-history" role="group" aria-label="编辑历史">{tool('undo','撤销','undo')}{tool('redo','重做','redo')}</div>}
  </Toolbar>;
  const showTableBar=ready&&toolbarState.inTable&&focused&&!options.disabled;
  return <div className="milkdown-editor">
    {toolbarTarget?createPortal(toolbar,toolbarTarget):toolbar}
    {!ready&&<p role="status">正在加载可视编辑器…</p>}
    <div ref={root} className="milkdown-host">
      {showTableBar&&<div ref={tableBar} className="editor-table-bar" role="toolbar" aria-label="表格操作" style={tablePos??{top:4,left:8}}
        onBlur={event=>{
          const target=event.relatedTarget as Node|null;
          if(target&&(tableBar.current?.contains(target)||runtime.current?.view.dom.contains(target)))return;
          setFocused(false);
        }}>
        {[['row','下方加行'],['column','右侧加列'],['delete-row','删除行'],['delete-column','删除列'],['left','左对齐'],['center','居中'],['right','右对齐'],['delete-table','删除表格']].map(([action,label])=>(
          <button key={action} type="button" className={action==='delete-table'?'table-delete':undefined} onMouseDown={event=>event.preventDefault()} onClick={()=>run(action)}>{label}</button>
        ))}
      </div>}
    </div>
  </div>;
}
