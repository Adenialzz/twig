import {createContext,useContext,useRef,useState,type CSSProperties,type ReactNode} from 'react';

const ImmersiveContext=createContext(false);
export const useReadingImmersive=()=>useContext(ImmersiveContext);

export function ReadingShell({children,className,immersive=false}:{children:(target:HTMLDivElement|null)=>ReactNode;className?:string;immersive?:boolean}){
  const [tocTarget,setTocTarget]=useState<HTMLDivElement | null>(null);
  const [tocWidth,setTocWidth]=useState(()=>Number(localStorage.getItem('sspace.tocWidth'))||undefined);
  const tocDrag=useRef<{x:number;width:number} | null>(null);
  const resizeToc=(width:number)=>{
    const maximum=Math.min(480,(tocTarget?.parentElement?.clientWidth||1200)*.4);
    const next=Math.round(Math.max(200,Math.min(maximum,width)));
    setTocWidth(next);
    localStorage.setItem('sspace.tocWidth',String(next));
  };
  const shellClass=['reader-shell',className].filter(Boolean).join(' ');
  return <ImmersiveContext.Provider value={immersive}><div className={shellClass} style={{'--toc-width':tocWidth?`${tocWidth}px`:undefined} as CSSProperties}>{children(tocTarget)}<div className="toc-resize" role="separator" aria-label="调整目录宽度" aria-orientation="vertical" aria-valuemin={200} aria-valuemax={480} aria-valuenow={tocWidth||240} tabIndex={0}
    onPointerDown={event=>{
      if(event.button!==0)return;
      event.preventDefault();
      tocDrag.current={x:event.clientX,width:tocTarget!.getBoundingClientRect().width};
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event=>{if(tocDrag.current)resizeToc(tocDrag.current.width+tocDrag.current.x-event.clientX);}}
    onPointerUp={event=>{tocDrag.current=null;event.currentTarget.releasePointerCapture(event.pointerId);}}
    onLostPointerCapture={()=>{tocDrag.current=null;}}
    onPointerCancel={()=>{tocDrag.current=null;}}
    onKeyDown={event=>{
      if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
        event.preventDefault();
        resizeToc(tocTarget!.getBoundingClientRect().width+(event.key==='ArrowLeft'?20:-20));
      }
    }}/><div className="toc-slot" ref={setTocTarget}/></div></ImmersiveContext.Provider>;
}
