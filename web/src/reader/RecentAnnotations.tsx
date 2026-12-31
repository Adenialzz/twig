import {useState} from 'react';
import {useRecentActivity} from './useRecentActivity';
import {href} from '../route';
import {Icon} from '../Icon';
import type {Library,Route} from '../types';

import './annotations.css';

export function annotationDestination(key:string,library:Library):{title:string;version:string;route?:Route} {
  if(key.startsWith('doc:')){
    const [,id,view]=key.split(':'),doc=library.documents.find(d=>d.doc_id===id);
    return {title:doc?.title||'已移除的资料',version:({card:'知识卡片',source:'原文',translation:'中文译文'} as Record<string,string>)[view]||view,
      route:doc?{page:'library',doc:id,view:view==='card'?'':view}:undefined};
  }
  const path=key.slice(5),route=library.pathRoutes.get(path)||{page:'library',path};
  return {title:library.topics.find(t=>path===`wiki/topics/${t.slug}.md`)?.name||path.split('/').pop()?.replace(/\.md$/,'')||path,version:'本地文档',route};
}
export function RecentAnnotations({library}:{library:Library}) {
  const {items,error,reload}=useRecentActivity();
  const [filter,setFilter]=useState<'all'|'annotation'|'summary'>('all');
  const visible=items?.filter(entry=>filter==='all'||entry.kind===filter);
  return <section className="recent-annotations" aria-label="批注与阅读笔记">
    <header className="recent-annotations-heading"><h1>批注与阅读笔记</h1></header>
    <div className="recent-activity-filters">
      <div className="mode-switch" role="group" aria-label="记录类型">
        {(['all','annotation','summary'] as const).map((value,index)=><button type="button" key={value} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{['全部','批注','阅读笔记'][index]}</button>)}
      </div>
      <button type="button" className="icon-button" aria-label="刷新" title="刷新" onClick={reload}><Icon name="refresh"/></button>
    </div>
    {error?<p role="alert" className="annotation-error">记录读取失败：{error}</p>:items===undefined?<div className="loading">正在读取记录…</div>:!visible?.length?<div className="annotation-empty"><Icon name="underline" size={24}/><strong>暂无相关记录</strong><p>阅读时添加划线、评论，或在“阅读笔记”中记录理解。</p></div>:<div className="recent-annotations-list">{visible.map(entry=>{
      if(entry.kind==='summary'){
        const item=entry.item,doc=library.documents.find(doc=>doc.doc_id===item.doc_id);
        const content=<><span className="badge">阅读笔记</span><span className="recent-summary-title">{doc?.title||'已移除的资料'}</span><time dateTime={item.updated_at}>{new Date(item.updated_at).toLocaleString('zh-CN')}</time></>;
        return <article key={`summary:${item.doc_id}`} className="recent-annotation recent-summary">{doc?<a href={href({page:'library',doc:item.doc_id,view:'reading-note'})}>{content}</a>:<div>{content}</div>}</article>;
      }
      const item=entry.item;
      const target=annotationDestination(item.key,library),time=item.updated_at||item.created_at,latest=item.comments.at(-1);
      const content=<><div className="recent-annotation-meta"><span className="badge">批注</span><span className="badge">{target.version}</span><time dateTime={time}>{new Date(time).toLocaleString('zh-CN')}</time></div><h2>{target.title}</h2><blockquote>{item.anchor.quote}</blockquote>{latest&&<div className="recent-annotation-comment"><span className="annotation-label">最新评论 · {item.comments.length} 条</span><p>{latest.text}</p></div>}<span className="recent-annotation-open">{target.route?'查看划线与评论':'资料已移除，批注仍保留'}{target.route&&<Icon name="arrow" size={14}/>}</span></>;
      return <article key={`${item.key}:${item.id}`} className="recent-annotation">{target.route?<a href={href({...target.route,annotation:item.id})}>{content}</a>:<div>{content}</div>}{!target.route&&item.comments.length>1&&<details><summary>全部评论</summary>{item.comments.map(c=><p key={c.id}>{c.text}</p>)}</details>}</article>;
    })}</div>}
  </section>;
}
