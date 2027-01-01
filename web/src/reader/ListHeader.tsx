import {useId,useLayoutEffect,useState,type ReactNode,type ToggleEvent} from 'react';
import {Icon} from '../Icon';
import {Search} from '../Search';

type Props={
  title:string; count:number; query?:string; onSearch:(value:string)=>void;
  journal?:boolean; filters?:ReactNode; filtered?:boolean; scope?:ReactNode;
  onCollapse?:()=>void; sort:string; onSort:(value:string)=>void;
};

export function ListHeader({title,count,query,onSearch,journal,filters,filtered,scope,onCollapse,sort,onSort}:Props){
  const panel=useId(),sortPanel=useId();
  const [menu,setMenu]=useState<HTMLDivElement|null>(null);
  function toggle(event:ToggleEvent<HTMLDivElement>){
    const target=event.currentTarget;
    if(event.newState==='open')setMenu(target);
    else setMenu(current=>current===target?null:current);
  }
  useLayoutEffect(()=>{
    if(!menu)return;
    const button=menu.previousElementSibling!;
    const position=()=>{
      const rect=button.getBoundingClientRect();
      const gap=6;
      const below=window.innerHeight-rect.bottom-gap*2;
      const above=rect.top-gap*2;
      const up=menu.scrollHeight+2>below&&above>below;
      menu.style.maxHeight=Math.max(0,up?above:below)+'px';
      const {width,height}=menu.getBoundingClientRect();
      const left=menu.id===sortPanel?rect.right-width:rect.left;
      menu.style.left=Math.max(gap,Math.min(left,window.innerWidth-width-gap))+'px';
      menu.style.top=(up?rect.top-height-gap:rect.bottom+gap)+'px';
    };
    position();
    window.addEventListener('resize',position);
    window.addEventListener('scroll',position,true);
    return ()=>{
      window.removeEventListener('resize',position);
      window.removeEventListener('scroll',position,true);
    };
  },[menu,sortPanel]);
  const options=[
    ...(!journal&&query?.trim()?[['relevance','相关度']]:[]),
    ['updated','最近更新'],
    ...(journal?[['manual','手动排序']]:[['recent','最近收录']]),
    ['title','标题排序'],
  ];
  const collapse=journal?'收起随笔列表':'收起资料列表';
  return <header className="list-head">
    <div className="list-label">
      <h2>{title}</h2><span className="list-count">{count} 篇</span>
      {onCollapse&&<button className="icon-button desktop-list-toggle" aria-label={collapse} title={collapse+'（]）'} onClick={onCollapse}><Icon name="sidebar"/></button>}
    </div>
    <Search value={query} journal={journal} onSearch={onSearch}/>
    {scope}
    <div className="list-tools">
      {filters&&<>
        <button className="list-tool" data-active={filtered} popoverTarget={panel}><Icon name="filter" size={15}/>筛选</button>
        <div id={panel} popover="auto" onToggle={toggle} className="list-filters">{filters}</div>
      </>}
      <button className="list-tool sort-toggle" popoverTarget={sortPanel}><Icon name="sort" size={15}/>排序</button>
      <div id={sortPanel} popover="auto" onToggle={toggle} className="list-filters sort-options" role="group" aria-label="排列方式">
        {options.map(([value,label])=><button key={value} aria-pressed={sort===value}
          popoverTarget={sortPanel} popoverTargetAction="hide" onClick={()=>onSort(value)}>
          {label}{sort===value&&<Icon name="check" size={15}/>}
        </button>)}
      </div>
    </div>
  </header>;
}
