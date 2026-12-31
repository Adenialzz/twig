import {useContext,type ReactNode,type Ref} from 'react';
import {Icon} from '../Icon';
import {ReaderTab} from './ReaderTabs';
import {Toolbar} from './Toolbar';

type Props={
  ref?:Ref<HTMLDivElement>;
  onBack:()=>void;
  onExpandList?:()=>void;
  listName:string;
  view:ReactNode;
  children:ReactNode;
  immersive:boolean;
  onImmersiveChange?:(value:boolean)=>void;
};

export function ReaderBar({
  ref,onBack,onExpandList,listName,view,children,immersive,onImmersiveChange,
}:Props){
  const {setTabSlot}=useContext(ReaderTab);
  return <div className="reader-bar" ref={ref}>
    <div className="reader-view">
      <button className="icon-button mobile-back" type="button" onClick={onBack} aria-label="列表" title="返回列表"><Icon name="back"/></button>
      {!immersive&&onExpandList&&<button type="button" className="icon-button desktop-list-toggle" aria-label={'展开'+listName} title={'展开'+listName+'（]）'} onClick={onExpandList}><Icon name="sidebar"/></button>}
      {view}
    </div>
    {setTabSlot&&<div className="reader-tab-slot" ref={setTabSlot}/>}
    <Toolbar className="reader-tools" label="阅读操作">
      {children}
      {onImmersiveChange&&<button type="button" className="icon-button" aria-pressed={immersive}
        aria-label={immersive?'退出专注阅读':'专注阅读'} title={immersive?'退出专注阅读（F / Esc）':'专注阅读（F）'}
        onClick={()=>onImmersiveChange(!immersive)}><Icon name={immersive?'shrink':'fit'}/></button>}
    </Toolbar>
  </div>;
}
