import {lazy,Suspense,useEffect,useMemo,useState,useRef,useLayoutEffect,useImperativeHandle,type ReactNode,type Ref,type RefObject} from 'react';
import {copyToClipboard} from '../clipboard';
import {Markdown} from '../Markdown';
import type {Library} from '../types';
import {Icon} from '../Icon';
import {altKey,isMac,modKey,shiftKey} from './finishOnEscape';
import {extractHeadings,measureTextareaOffsetTop} from './editorToc';
import {PageToc} from './PageToc';
import {handleSourceKeyDown} from './sourceEditing';
import {useEditorPosition} from './useEditorPosition';
import './notes.css';

const MilkdownEditor=lazy(()=>import('./MilkdownEditor').then(module=>({default:module.MilkdownEditor})));
export type MarkdownEditorHandle={commit:()=>boolean;cancelEdit:()=>void;focus:(position?:'start'|'end')=>void;focusHeading?:(domIndex:number)=>HTMLElement|null};
const splitStorageKey='wiki.editorSplit';

function formatTime(timestamp:number){
  const date=new Date(timestamp);
  return `${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`;
}

export function MarkdownEditor({ref,value,onChange,label,placeholder,path,library,docId,positionKey,positionPane,tocTarget,draftPosition=false,disabled=false,compact=false,maxLength,previewLabel='预览',error,retrying=false,conflict=false,onRetry,onReloadLatest,onGetCopyText,busy,dirty=false,savedAt,onPendingChange,headerStart,bodyHeader,children}: {
  ref?:Ref<MarkdownEditorHandle>;
  value:string;onChange:(value:string)=>void;label:string;placeholder:string;path:string;library?:Library;docId?:string;
  positionKey?:string;
  positionPane?:RefObject<HTMLElement|null>;
  tocTarget?:HTMLElement|null;
  draftPosition?:boolean;
  disabled?:boolean;compact?:boolean;maxLength?:number;previewLabel?:string;error?:string;retrying?:boolean;conflict?:boolean;
  onRetry?:()=>void;onReloadLatest?:()=>void;onGetCopyText?:()=>string;busy?:boolean;dirty?:boolean;savedAt?:number|null;onPendingChange?:(pending:boolean)=>void;headerStart?:ReactNode;bodyHeader?:ReactNode;children:ReactNode;
}) {
  const [preview,setPreview]=useState(false);
  const [mode,setMode]=useState<'visual'|'source'>(()=>localStorage.getItem('wiki.editorMode')==='source'?'source':'visual');
  const [split,setSplit]=useState(()=>localStorage.getItem(splitStorageKey)==='1');
  const [canSplit,setCanSplit]=useState(false);
  const [notice,setNotice]=useState<string|{message:string;lines:number[];source:string}>('');
  const [copied,setCopied]=useState(false);
  const [visualReady,setVisualReady]=useState(false);
  const [activeHeading,setActiveHeading]=useState(-1);
  const [toolbarTarget,setToolbarTarget]=useState<HTMLDivElement|null>(null);
  const section=useRef<HTMLElement>(null);
  const bodyPane=useRef<HTMLDivElement>(null);
  const scrollPane=positionPane??bodyPane;
  const help=useRef<HTMLDetailsElement>(null);
  const visual=useRef<MarkdownEditorHandle>(null);
  const source=useRef<HTMLTextAreaElement>(null);
  const pendingFocus=useRef<false|'start'|'end'>(false);
  const editedInMode=useRef(false);
  const historyNoticeShown=useRef(false);
  useEffect(()=>{
    const el=section.current;
    if(!el)return;
    const scope=el.closest('.note-page, .reader, .summary-window-body')??el.parentElement;
    if(!scope)return;
    const update=()=>setCanSplit(scope.clientWidth>=1100);
    update();
    if(typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(update);
    observer.observe(scope);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const dismiss=(event:PointerEvent)=>{if(!help.current?.contains(event.target as Node))help.current?.removeAttribute('open');};
    document.addEventListener('pointerdown',dismiss);
    return ()=>document.removeEventListener('pointerdown',dismiss);
  },[]);
  useLayoutEffect(()=>{
    const el=source.current;
    if(!el||preview||mode!=='source')return;
    if(!CSS?.supports?.('field-sizing','content')){
      const pane=scrollPane.current??document.scrollingElement;
      const top=pane?.scrollTop??0;
      el.style.height='auto';
      el.style.height=`${el.scrollHeight}px`;
      if(pane&&pane.scrollTop!==top)pane.scrollTop=top;
    }
    if(pendingFocus.current){
      const target=pendingFocus.current;
      pendingFocus.current=false;
      el.focus();
      const pos=target==='end'?el.value.length:0;
      el.setSelectionRange(pos,pos);
    }
  },[value,mode,preview,scrollPane,split,canSplit]);
  useLayoutEffect(()=>{
    const el=source.current;
    if(!el||!positionKey?.startsWith('journal/')||mode!=='source'||preview)return;
    const key='wiki.cursor.'+positionKey+'.source';
    const pos=Number(localStorage.getItem(key));
    el.setSelectionRange(pos,pos);
    const save=()=>localStorage.setItem(key,String(el.selectionEnd));
    window.addEventListener('pagehide',save);
    return ()=>{save();window.removeEventListener('pagehide',save);};
  },[positionKey,mode,preview]);
  useEditorPosition(positionKey&&!preview&&(mode==='source'||visualReady)?positionKey+'.'+mode:undefined,scrollPane,draftPosition);
  useImperativeHandle(ref,()=>({
    commit:()=>visual.current?.commit()??true,
    cancelEdit:()=>visual.current?.cancelEdit(),
    focus(position:'start'|'end'='start'){
      if(preview){pendingFocus.current=position;setVisualReady(false);setPreview(false);return;}
      if(mode==='source'){
        if(source.current){const pos=position==='end'?source.current.value.length:0;source.current.focus();source.current.setSelectionRange(pos,pos);}
        else pendingFocus.current=position;
        return;
      }
      if(visualReady&&visual.current)visual.current.focus(position);
      else pendingFocus.current=position;
    },
  }),[preview,mode,visualReady]);
  function historyNotice(){
    if(editedInMode.current&&!historyNoticeShown.current){
      historyNoticeShown.current=true;
      editedInMode.current=false;
      return '已切换编辑方式，上一模式的撤销历史已重置。';
    }
    editedInMode.current=false;
    return '';
  }
  function switchMode(next:'visual'|'source'){
    if(visual.current?.commit()===false)return;
    if(mode!==next||preview){
      setNotice(historyNotice());
      if(mode!==next)setVisualReady(false);
    }
    setPreview(false);setMode(next);localStorage.setItem('wiki.editorMode',next);
  }
  function togglePreview(){
    if(visual.current?.commit()===false)return;
    setNotice(!preview?historyNotice():'');
    setVisualReady(false);
    setPreview(!preview);
  }
  function toggleSplit(){
    const next=!split;
    setSplit(next);
    localStorage.setItem(splitStorageKey,next?'1':'0');
  }
  async function handleCopy(){
    visual.current?.commit();
    const text=onGetCopyText?onGetCopyText():value;
    if(await copyToClipboard(text)){setCopied(true);window.setTimeout(()=>setCopied(false),2000);}
    else setNotice('当前环境不支持自动复制，请全选正文手动复制。');
  }
  const showSplit=!!library&&mode==='source'&&!preview&&canSplit;
  const splitActive=showSplit&&split;
  const headings=useMemo(()=>tocTarget?extractHeadings(value):[],[tocTarget,value]);
  const minLevel=useMemo(()=>headings.length?Math.min(...headings.map(h=>h.level)):1,[headings]);
  function safeTopInViewport(){
    const pane=scrollPane.current;
    const paneTop=pane?pane.getBoundingClientRect().top:0;
    const sticky=section.current?.querySelector<HTMLElement>('.editor-sticky-top');
    const stickyInside=!!(sticky&&pane&&pane.contains(sticky));
    const stickyTop=stickyInside?parseFloat(getComputedStyle(sticky!).top)||0:0;
    const stickyHeight=stickyInside?sticky!.offsetHeight||0:0;
    return paneTop+stickyTop+stickyHeight+16;
  }
  useEffect(()=>{
    if(!tocTarget||!headings.length){setActiveHeading(-1);return;}
    const target=scrollPane.current??window;
    if(!target)return;
    let raf=0;
    const update=()=>{
      raf=0;
      const threshold=safeTopInViewport()+40;
      if(preview||mode==='visual'||splitActive){
        const container=preview?section.current?.querySelector('.editor-preview .prose')
          :splitActive?section.current?.querySelector('.editor-split-preview .prose')
            :section.current?.querySelector('.visual-editor');
        if(!container)return;
        const nodes=[...container.querySelectorAll<HTMLElement>(':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6')];
        const passed=headings.filter(h=>{
          const el=nodes[h.domIndex];
          return el&&el.getBoundingClientRect().top<=threshold;
        });
        setActiveHeading(passed.at(-1)?.domIndex??-1);
        return;
      }
      const el=source.current;
      if(!el)return;
      const rect=el.getBoundingClientRect();
      if(rect.top>threshold){setActiveHeading(-1);return;}
      const fraction=Math.min(1,Math.max(0,(threshold-rect.top)/(el.offsetHeight||1)));
      const approx=fraction*value.length;
      const passed=headings.filter(h=>h.offset<=approx);
      setActiveHeading(passed.at(-1)?.domIndex??-1);
    };
    const onScroll=()=>{if(!raf)raf=requestAnimationFrame(update);};
    update();
    target.addEventListener('scroll',onScroll,{passive:true});
    return ()=>{target.removeEventListener('scroll',onScroll);if(raf)cancelAnimationFrame(raf);};
  },[tocTarget,headings,preview,mode,splitActive,visualReady,scrollPane,value.length]);
  function jumpToHeading(domIndex:number){
    const heading=headings.find(h=>h.domIndex===domIndex);
    if(!heading)return;
    const pane=scrollPane.current??(document.scrollingElement??document.documentElement);
    const scrollTo=(top:number)=>pane?.scrollTo?.({top:Math.max(0,top),behavior:'smooth'});
    const safeTop=safeTopInViewport();
    setActiveHeading(heading.domIndex);
    if(preview){
      const nodes=section.current?.querySelectorAll<HTMLElement>('.editor-preview .prose > h1,.editor-preview .prose > h2,.editor-preview .prose > h3,.editor-preview .prose > h4,.editor-preview .prose > h5,.editor-preview .prose > h6');
      const el=nodes?.[heading.domIndex];
      if(el&&pane)scrollTo(pane.scrollTop+(el.getBoundingClientRect().top-safeTop));
      return;
    }
    if(mode==='visual'){
      const el=visual.current?.focusHeading?.(heading.domIndex);
      if(el&&pane)scrollTo(pane.scrollTop+(el.getBoundingClientRect().top-safeTop));
      return;
    }
    jumpToSource(heading.offset);
  }
  function jumpToSource(offset:number){
    const el=source.current;
    if(!el)return;
    const pane=scrollPane.current??document.scrollingElement;
    el.focus({preventScroll:true});
    el.setSelectionRange(offset,offset);
    if(pane){
      const offsetTop=measureTextareaOffsetTop(el,offset);
      const viewportTop=el.getBoundingClientRect().top+offsetTop;
      pane.scrollTo?.({top:Math.max(0,pane.scrollTop+viewportTop-safeTopInViewport()),behavior:'smooth'});
    }
  }
  function jumpToLine(line:number){
    const text=source.current?.value??'';
    let offset=0;
    for(let i=1;i<line;i++)offset=text.indexOf('\n',offset)+1;
    jumpToSource(offset);
  }
  const tocItems=headings.map(h=>{
    const depth=Math.min(4,h.level-minLevel);
    return {key:h.domIndex,text:h.text,depth,subheading:depth>0,active:h.domIndex===activeHeading};
  });
  const saveLabel=retrying?'正在重试…':error?'保存失败':busy?'正在保存…':dirty?'编辑中…':savedAt?`已保存 · ${formatTime(savedAt)}`:'已保存';
  const countText=maxLength?`${value.length.toLocaleString()} / ${maxLength.toLocaleString()} 字`:`${value.length.toLocaleString()} 字`;
  const atLimit=!!maxLength&&value.length>=maxLength;
  const nearLimit=!!maxLength&&!atLimit&&value.length>=maxLength*0.9;
  const issue=typeof notice==='object'&&notice.source===value?notice:null;
  const [issueTitle,advice]=issue?.message.split('\n')??[];
  const sourceField=<label className="editor-source"><span className="editor-sr-only">{label}</span><textarea ref={source} aria-label={label} rows={1} maxLength={maxLength} value={value}
    onKeyDown={event=>handleSourceKeyDown(event,next=>{editedInMode.current=true;onChange(next);})}
    onChange={event=>{editedInMode.current=true;onChange(event.target.value);}} placeholder={placeholder}/></label>;
  return <section ref={section} className={splitActive?'markdown-editor is-split':'markdown-editor'}>
    <PageToc tocTarget={tocTarget} items={tocItems} onSelect={item=>jumpToHeading(Number(item.key))}/>
    <div className="editor-sticky-top">
      <header className="editor-header">
        {headerStart&&<div className="editor-header-start">{headerStart}</div>}
        <div className="editor-modes mode-switch" role="group" aria-label="编辑方式">
          <button type="button" aria-pressed={!preview&&mode==='visual'} disabled={disabled} onClick={()=>switchMode('visual')}>可视</button>
          <button type="button" aria-pressed={!preview&&mode==='source'} disabled={disabled} onClick={()=>switchMode('source')}>源码</button>
          {library&&<button type="button" aria-pressed={preview} disabled={disabled} onClick={togglePreview}>{previewLabel}</button>}
        </div>
        {!preview&&mode==='visual'&&<div ref={setToolbarTarget} className="editor-toolbar-slot"/>}
        <div className="editor-header-actions">
          {showSplit&&<button type="button" className="ghost-button editor-split-toggle" aria-pressed={splitActive} disabled={disabled} onClick={toggleSplit}><Icon name="sidebar" size={14}/>分栏</button>}
          <details ref={help} className="editor-help"
            onKeyDown={event=>{if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.stopPropagation();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}>
            <summary aria-label="编辑提示" title="快捷键与语法速查"><Icon name="help"/></summary>
            <div className="editor-cheatsheet">
              <strong>快捷键速查</strong>
              <dl>
                <div><dt>立即保存 / 完成</dt><dd><kbd>{modKey}S</kbd> / <kbd>{modKey}Enter</kbd></dd></div>
                <div><dt>撤销 / 重做</dt><dd><kbd>{modKey}Z</kbd> / <kbd>{isMac?'⌘⇧Z':'Ctrl+Y'}</kbd></dd></div>
                <div><dt>粗体 / 斜体 / 代码</dt><dd><kbd>{modKey}B</kbd> <kbd>{modKey}I</kbd> <kbd>{modKey}E</kbd></dd></div>
                <div><dt>删除线 / 引用</dt><dd><kbd>{modKey}{altKey}X</kbd> <kbd>{modKey}{shiftKey}B</kbd></dd></div>
                <div><dt>段落 / 标题 1–6</dt><dd><kbd>{modKey}{altKey}0–6</kbd></dd></div>
                <div><dt>列表 / 代码块</dt><dd><kbd>{modKey}{altKey}8</kbd> <kbd>{modKey}{altKey}7</kbd> <kbd>{modKey}{altKey}C</kbd></dd></div>
              </dl>
              <strong>Markdown 语法</strong>
              <dl>
                <div><dt>标题 / 引用</dt><dd><code># 标题</code> <code>&gt; 引用</code></dd></div>
                <div><dt>列表 / 任务</dt><dd><code>- 项</code> <code>1. 项</code> <code>- [ ] 待办</code></dd></div>
                <div><dt>行内格式</dt><dd><code>**粗体**</code> <code>*斜体*</code> <code>`代码`</code></dd></div>
                <div><dt>链接 / 公式</dt><dd><code>[文字](url)</code> <code>$x$</code> <code>$$公式$$</code></dd></div>
                <div><dt>代码块 / 表格</dt><dd><code>```js</code> <code>| 列 | 列 |</code></dd></div>
                <div><dt>源码辅助</dt><dd><kbd>Tab</kbd> 缩进 · 列表引用回车自动续写</dd></div>
              </dl>
            </div>
          </details>
        </div>
      </header>
      {issue&&<div className="editor-diagnostic" role="status">
        <Icon name="alert" size={16}/>
        <div>
          <div className="diagnostic-title">
            <strong>{issueTitle}</strong>
            {issue.lines.map(line=><button key={line} type="button" title="定位到源码" onClick={()=>jumpToLine(line)}>第 {line} 行</button>)}
          </div>
          {advice&&<p>{advice}</p>}
        </div>
        <button type="button" aria-label="关闭语法提示" onClick={()=>setNotice('')}><Icon name="close" size={15}/></button>
      </div>}
    </div>
    <div ref={bodyPane} className="editor-scroll-body">
      <div className="editor-canvas">
        {bodyHeader}
        {typeof notice==='string'&&notice&&<p className="editor-note" role="status">{notice}</p>}
        <fieldset className="editor-content" disabled={disabled}>
          {preview&&library?<div className="editor-preview"><Markdown text={value} path={path} library={library} route={{doc:docId}}/>{!value.trim()&&<p className="editor-empty">暂无内容</p>}</div>:
            mode==='visual'?<Suspense fallback={<p role="status">正在加载可视编辑器…</p>}><MilkdownEditor ref={visual} toolbarTarget={toolbarTarget} compact={compact} value={value} onChange={onChange} label={label} placeholder={placeholder}
              path={path} disabled={disabled} maxLength={maxLength} onPendingChange={onPendingChange} onEdited={edited=>{if(edited)editedInMode.current=true;}} onNotice={setNotice} onReady={ready=>{setVisualReady(ready);if(ready&&pendingFocus.current){const target=pendingFocus.current;pendingFocus.current=false;visual.current?.focus(target);}}} onFallback={(message,lines)=>{setVisualReady(false);setNotice(lines?.length?{message,lines,source:value}:message);setMode('source');}}/></Suspense>:
            splitActive?<div className="editor-split">{sourceField}<div className="editor-preview editor-split-preview" aria-label="实时预览"><Markdown text={value} path={path} library={library!} route={{doc:docId}}/>{!value.trim()&&<p className="editor-empty">暂无内容</p>}</div></div>:
            sourceField}
        </fieldset>
      </div>
    </div>
    <div className="editor-sticky-bottom">
      {!retrying&&error&&<div className="editor-error error" role="alert">
        <span>{error}</span>
        {conflict&&<div className="editor-conflict-actions">
          {onReloadLatest&&<button type="button" className="ghost-button" disabled={disabled||busy} onClick={onReloadLatest}>载入最新版本</button>}
          <button type="button" className="ghost-button" disabled={disabled} onClick={()=>void handleCopy()}>{copied?'已复制':'复制我的内容'}</button>
        </div>}
      </div>}
      <footer className="editor-footer">
        <div className="editor-footer-meta">
          <span className={`editor-save-state${!retrying&&error?' has-error':''}${retrying?' is-retrying':''}`} title={`按 ${modKey}S 立即保存，停止输入约 1 秒后也会自动保存`}>
            <Icon name={!retrying&&error?'help':retrying||busy||dirty?'history':'check'} size={14}/>{saveLabel}
          </span>
          <span className={`editor-word-count${atLimit?' at-limit':nearLimit?' near-limit':''}`}>{countText}</span>
        </div>
        <div className="note-actions">
          {!retrying&&error&&onRetry&&<button type="button" className="ghost-button accent" disabled={disabled||busy} onClick={onRetry}>重试保存</button>}
          {children}
        </div>
      </footer>
    </div>
  </section>;
}
