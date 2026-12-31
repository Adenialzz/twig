import {ReaderTab} from './ReaderTabs';
import {useContext} from 'react';
import {useEffect,useRef,useState,type PointerEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Icon} from '../Icon';
import {modKey} from './finishOnEscape';

const storageKey='wiki.summaryWindow';
const dockStorageKey='wiki.summaryWindowDocked';
const margin=8;
type Bounds={left:number;top:number;width:number;height:number};
function fit(bounds:Bounds):Bounds {
  const width=Math.min(Math.max(320,bounds.width),window.innerWidth-2*margin);
  const height=Math.min(Math.max(260,bounds.height),window.innerHeight-2*margin);
  return {
    width,height,
    left:Math.max(margin,Math.min(bounds.left,window.innerWidth-width-margin)),
    top:Math.max(margin,Math.min(bounds.top,window.innerHeight-height-margin)),
  };
}

export function SummaryWindow({children,onClose,finishing}:{
  children:ReactNode;onClose:()=>void;finishing:boolean;
}) {
  const [docked,setDocked]=useState(()=>sessionStorage.getItem(dockStorageKey)==='1');
  const [bounds,setBounds]=useState(()=>{
    const values=sessionStorage.getItem(storageKey)?.split(',').map(Number);
    if(values?.length===4&&values.every(Number.isFinite)){
      const [left,top,width,height]=values;
      return fit({left,top,width,height});
    }
    return fit({left:window.innerWidth-544,top:80,width:520,height:460});
  });
  const close=useRef<HTMLButtonElement>(null);
  const drag=useRef<{id:number;x:number;y:number;bounds:Bounds}>(null);
  useEffect(()=>{
    close.current?.focus();
    const resize=()=>setBounds(fit);
    window.addEventListener('resize',resize);
    return ()=>window.removeEventListener('resize',resize);
  },[]);
  useEffect(()=>{
    sessionStorage.setItem(storageKey,[bounds.left,bounds.top,bounds.width,bounds.height].join(','));
  },[bounds]);
  useEffect(()=>{
    sessionStorage.setItem(dockStorageKey,docked?'1':'0');
  },[docked]);

  function gesture(resize:boolean){
    return {
      onPointerDown(event:PointerEvent<HTMLElement>){
        if(docked||event.button!==0||drag.current)return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,bounds};
      },
      onPointerMove(event:PointerEvent<HTMLElement>){
        const start=drag.current;
        if(start?.id!==event.pointerId)return;
        const {left,top,width,height}=start.bounds;
        const dx=event.clientX-start.x,dy=event.clientY-start.y;
        setBounds(fit(resize?{
          left,top,
          width:Math.min(width+dx,window.innerWidth-left-margin),
          height:Math.min(height+dy,window.innerHeight-top-margin),
        }:{left:left+dx,top:top+dy,width,height}));
      },
      onLostPointerCapture(event:PointerEvent<HTMLElement>){
        if(drag.current?.id===event.pointerId)drag.current=null;
      },
    };
  }

  const {active}=useContext(ReaderTab);
  return createPortal(<section hidden={!active} className={docked?'summary-window docked':'summary-window'} role="dialog" aria-label="阅读笔记浮窗" style={docked?undefined:bounds}
    onKeyDown={event=>{
      event.stopPropagation();
      if(event.key==='Escape'&&!event.defaultPrevented&&!event.nativeEvent.isComposing){event.preventDefault();onClose();}
    }}>
    <header className="summary-window-header">
      <strong {...(docked?{}:gesture(false))}>阅读笔记</strong>
      <button type="button" className="icon-button" aria-pressed={docked} aria-label={docked?'恢复浮动':'停靠到右侧'} title={docked?'恢复浮动':'停靠到右侧'} onClick={()=>setDocked(value=>!value)}>
        <Icon name="dock" size={16}/>
      </button>
      <button ref={close} type="button" className="icon-button" aria-label="保存并关闭" title={`保存并关闭（Esc / ${modKey}Enter）`} disabled={finishing} onClick={onClose}>
        <Icon name="close" size={16}/>
      </button>
    </header>
    <div className="summary-window-body">{children}</div>
    {!docked&&<div className="summary-window-resize" title="拖动调整浮窗大小" aria-hidden="true" {...gesture(true)}/>}
  </section>,document.body);
}
