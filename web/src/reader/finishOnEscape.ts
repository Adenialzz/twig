import {useEffect,useRef,type KeyboardEvent} from 'react';

export const isMac=typeof navigator!=='undefined'&&/Mac|iP(hone|[oa]d)/.test(navigator.platform||'');
export const modKey=isMac?'⌘':'Ctrl+';
export const altKey=isMac?'⌥':'Alt+';
export const shiftKey=isMac?'⇧':'Shift+';

export function finishOnEscape(event:KeyboardEvent,finish:()=>Promise<void>){
  if(event.key!=='Escape'||event.nativeEvent.isComposing)return;
  if(event.defaultPrevented&&!(event.target as Element).closest('.visual-editor'))return;
  event.preventDefault();
  event.stopPropagation();
  void finish();
}

function matchShortcut(event:globalThis.KeyboardEvent|KeyboardEvent,save:()=>void,finish:()=>void){
  const native='nativeEvent' in event?event.nativeEvent:event;
  if(native.isComposing||!(event.metaKey||event.ctrlKey)||event.altKey||event.shiftKey)return false;
  const key=event.key.toLowerCase();
  if(key==='s'){event.preventDefault();event.stopPropagation();save();return true;}
  if(event.key==='Enter'){event.preventDefault();event.stopPropagation();finish();return true;}
  return false;
}

export function handleEditorKeys(event:KeyboardEvent,save:()=>Promise<void>|void,finish:()=>Promise<void>,escapeToFinish=false){
  if(matchShortcut(event,()=>void save(),()=>void finish()))return;
  if(escapeToFinish)finishOnEscape(event,finish);
}

export function useEditorShortcuts(active:boolean,save:()=>Promise<void>|void,finish:()=>Promise<void>){
  const handlers=useRef({save,finish});
  handlers.current={save,finish};
  useEffect(()=>{
    if(!active)return;
    const onKeyDown=(event:globalThis.KeyboardEvent)=>{
      if(event.defaultPrevented||(event.target as Element|null)?.closest?.('dialog'))return;
      matchShortcut(event,()=>void handlers.current.save(),()=>void handlers.current.finish());
    };
    window.addEventListener('keydown',onKeyDown);
    return ()=>window.removeEventListener('keydown',onKeyDown);
  },[active]);
}
