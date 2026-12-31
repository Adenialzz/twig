import type {KeyboardEvent,ReactNode,RefObject} from 'react';
import type {Library} from '../types';
import {Icon,type IconName} from '../Icon';
import {modKey} from './finishOnEscape';
import {MarkdownEditor,type MarkdownEditorHandle} from './MarkdownEditor';

export function EditorPage({
  icon,heading,onBack,onFinish,onKeyDown,ready=true,loadingText,loadError,
  titleLabel,titleSrOnly=false,titleValue,titlePlaceholder,titleHint,titleMaxLength,onTitleChange,onTitleBlur,titleExtra,
  editorRef,positionKey,positionPane,tocTarget,draftPosition=false,body,onBodyChange,bodyLabel,bodyPlaceholder,
  library,docId,path,bodyMaxLength,busy=false,retrying=false,conflict=false,dirty=false,savedAt,error,onPendingChange,onRetry,onReloadLatest,onGetCopyText,
  canDiscard=false,onDiscard,finishing=false,finishLabel='完成',children,
}:{
  icon:IconName;heading:string;onBack:()=>void;onFinish:()=>Promise<void>|void;onKeyDown:(event:KeyboardEvent<HTMLElement>)=>void;
  ready?:boolean;loadingText?:string;loadError?:string;
  titleLabel:string;titleSrOnly?:boolean;titleValue:string;titlePlaceholder:string;titleHint?:string;titleMaxLength:number;
  onTitleChange:(value:string)=>void;onTitleBlur?:()=>void;titleExtra?:ReactNode;
  editorRef:RefObject<MarkdownEditorHandle|null>;positionKey?:string;positionPane?:RefObject<HTMLElement|null>;tocTarget?:HTMLElement|null;draftPosition?:boolean;
  body:string;onBodyChange:(value:string)=>void;bodyLabel:string;bodyPlaceholder:string;
  library?:Library;docId?:string;path:string;bodyMaxLength?:number;
  busy?:boolean;retrying?:boolean;conflict?:boolean;dirty?:boolean;savedAt?:number|null;error?:string;onPendingChange?:(pending:boolean)=>void;
  onRetry?:()=>void;onReloadLatest?:()=>void;onGetCopyText?:()=>string;
  canDiscard?:boolean;onDiscard:()=>void;finishing?:boolean;finishLabel?:string;children?:ReactNode;
}) {
  const pageHeading=<div className="note-page-heading">
    <button type="button" className="ghost-button note-back" disabled={busy||finishing} onClick={onBack}><Icon name="back" size={15}/>返回</button>
    <span className="note-page-title"><Icon name={icon} size={17}/><h1>{heading}</h1></span>
  </div>;
  const titleField=<label className="note-title">
    {titleSrOnly&&<span className="editor-sr-only">{titleLabel}</span>}
    <input aria-label={titleSrOnly?undefined:titleLabel} disabled={!ready||finishing} value={titleValue} maxLength={titleMaxLength}
      onChange={event=>onTitleChange(event.target.value)}
      onKeyDown={event=>{if(event.nativeEvent.isComposing)return;if(event.key==='Enter'&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey){event.preventDefault();editorRef.current?.focus();}}}
      onBlur={onTitleBlur} placeholder={titlePlaceholder} title={titleHint}/>
  </label>;
  return <form className="note-form" onSubmit={event=>{event.preventDefault();void onFinish();}} onKeyDown={onKeyDown}>
    {ready?<MarkdownEditor ref={editorRef} positionKey={positionKey} positionPane={positionPane} tocTarget={tocTarget} draftPosition={draftPosition} value={body} onChange={onBodyChange}
      label={bodyLabel} placeholder={bodyPlaceholder} library={library} docId={docId} path={path} maxLength={bodyMaxLength}
      disabled={!ready||finishing} busy={busy} retrying={retrying} conflict={conflict} dirty={dirty} savedAt={savedAt} error={error}
      onPendingChange={onPendingChange} onRetry={onRetry} onReloadLatest={onReloadLatest} onGetCopyText={onGetCopyText}
      headerStart={pageHeading} bodyHeader={<>{titleField}{titleExtra}</>}>
      {canDiscard&&<button type="button" className="ghost-button" disabled={busy||finishing} onClick={onDiscard}>放弃未保存修改</button>}
      <button className="ghost-button editor-primary" disabled={!ready||finishing} type="submit" title={`完成（${modKey}Enter）`}>
        <Icon name="check" size={15}/>{finishLabel}
      </button>
    </MarkdownEditor>:<div className="note-loading-shell">
      <header className="editor-header">{pageHeading}</header>
      <div className="editor-scroll-body"><div className="editor-canvas">
        {!loadError&&loadingText&&<p role="status">{loadingText}</p>}
        {titleField}
        {loadError&&<p className="error" role="alert">{error}</p>}
      </div></div>
    </div>}
    {children}
  </form>;
}
