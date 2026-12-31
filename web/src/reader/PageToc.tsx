import {useEffect,useId,useRef,useState,type CSSProperties,type MouseEvent} from 'react';
import {createPortal} from 'react-dom';
import {Icon} from '../Icon';
import {useReadingImmersive} from './ReadingShell';

export type PageTocItem={
  key:string|number;
  text:string;
  depth?:number;
  subheading?:boolean;
  active:boolean;
  href?:string;
  scrollId?:string;
};

export function PageToc({tocTarget,items,closeKey,onSelect}:{
  tocTarget:HTMLElement|null|undefined;
  items:PageTocItem[];
  closeKey?:string;
  onSelect:(item:PageTocItem,event:MouseEvent<HTMLElement>)=>void;
}) {
  const drawer=useRef<HTMLDialogElement>(null);
  const tocId=useId();
  const immersive=useReadingImmersive();
  const [savedCollapsed,setSavedCollapsed]=useState(()=>localStorage.getItem('sspace.tocCollapsed')==='true');
  const [immersiveCollapsed,setImmersiveCollapsed]=useState(true);
  useEffect(()=>{localStorage.setItem('sspace.tocCollapsed',String(savedCollapsed));},[savedCollapsed]);
  useEffect(()=>{if(!immersive)setImmersiveCollapsed(true);},[immersive]);
  useEffect(()=>{if(drawer.current?.open)drawer.current.close();},[closeKey]);
  const collapsed=immersive?immersiveCollapsed:savedCollapsed;
  const toggleCollapsed=()=>{if(immersive)setImmersiveCollapsed(v=>!v);else setSavedCollapsed(v=>!v);};
  if(!tocTarget||!items.length)return null;
  const renderItems=()=>items.map(item=>{
    const className=[item.subheading&&'toc-subheading',item.active&&'active'].filter(Boolean).join(' ')||undefined;
    const style=item.depth?({'--toc-depth':item.depth} as CSSProperties):undefined;
    const handle=(event:MouseEvent<HTMLElement>)=>{
      if(drawer.current?.open)drawer.current.close();
      onSelect(item,event);
    };
    return item.href!==undefined
      ?<a key={item.key} className={className} style={style} href={item.href} data-scroll={item.scrollId} onClick={handle}>{item.text}</a>
      :<button key={item.key} type="button" className={className} style={style} onClick={handle}>{item.text}</button>;
  });
  return createPortal(<>
    <aside className={'page-toc'+(collapsed?' collapsed':'')} aria-label="本页目录">
      <div className="page-toc-header">
        <h2>本页目录</h2>
        <button type="button" className="icon-button toc-toggle" aria-label={collapsed?'展开本页目录':'收起本页目录'} title={collapsed?'展开本页目录':'收起本页目录'} aria-expanded={!collapsed} aria-controls={tocId+'-links'} onClick={toggleCollapsed}><Icon name="sidebar"/></button>
      </div>
      <nav id={tocId+'-links'} className="toc-links" hidden={collapsed}>{renderItems()}</nav>
    </aside>
    <button type="button" className="ghost-button toc-open" aria-haspopup="dialog" aria-controls={tocId} onClick={()=>drawer.current?.showModal?.()}><Icon name="menu" size={14}/>本页目录</button>
    <dialog ref={drawer} id={tocId} className="toc-drawer" aria-labelledby={tocId+'-title'} onClick={event=>{if(event.target===event.currentTarget&&drawer.current?.open)drawer.current.close?.();}}>
      <div className="toc-drawer-header">
        <h2 id={tocId+'-title'}>本页目录</h2>
        <button type="button" className="icon-button" aria-label="关闭本页目录" onClick={()=>drawer.current?.close?.()}><Icon name="close"/></button>
      </div>
      <nav className="toc-links">{renderItems()}</nav>
    </dialog>
  </>,tocTarget);
}
