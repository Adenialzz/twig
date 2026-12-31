import {useLayoutEffect,useRef,type ReactNode} from 'react';

export function Toolbar({label,className,children}:{label:string;className:string;children:ReactNode}){
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if('focusGroup' in HTMLElement.prototype)return;
    const bar=ref.current!;
    // WebView 没有原生 focusgroup 时，Tab 只停一次。下拉面板内仍用正常的 Tab 顺序。
    const controls=()=>Array.from(bar.querySelectorAll<HTMLElement>('button:enabled,a[href],summary,select:enabled'))
      .filter(item=>!item.closest('.editor-menu'));
    function sync(){
      const items=controls();
      const active=items.find(item=>item===document.activeElement)??items.find(item=>item.tabIndex===0)??items[0];
      for(const item of items)item.tabIndex=item===active?0:-1;
    }
    function move(event:KeyboardEvent){
      if(event.altKey||event.metaKey||event.ctrlKey||event.shiftKey||event.isComposing)return;
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      const items=controls(),index=items.indexOf(event.target as HTMLElement);
      if(index<0)return;
      const direction=getComputedStyle(bar).direction==='rtl'?-1:1;
      const step=event.key==='ArrowLeft'?-direction:direction;
      const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+step+items.length)%items.length;
      event.preventDefault();
      items[next].focus();
    }
    sync();
    // 批注和阅读笔记按钮异步挂到栏内。
    const observer=new MutationObserver(sync);
    observer.observe(bar,{childList:true,subtree:true,attributeFilter:['disabled']});
    bar.addEventListener('focusin',sync);
    bar.addEventListener('keydown',move);
    return ()=>{
      observer.disconnect();
      bar.removeEventListener('focusin',sync);
      bar.removeEventListener('keydown',move);
    };
  },[]);
  return <div ref={ref} className={className} role="toolbar" aria-label={label} {...{focusgroup:'toolbar wrap'}}>{children}</div>;
}
