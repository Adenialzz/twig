import {useMemo,useState,type CSSProperties} from 'react';
import {colors,date,label,topicDetail} from '../library';
import {href,navigate} from '../route';
import {markdownExcerpt} from '../excerpt';
import {Search} from '../Search';
import {Icon} from '../Icon';
import type {Library,DocumentView} from '../types';
import {recentReads,readingProgress,viewNames} from './recentReads';
import {useRecentActivity} from './useRecentActivity';
import {annotationDestination} from './RecentAnnotations';

const touched=(doc:DocumentView)=>doc.updated_at||doc.ingested_at;
export function Home({library}:{library:Library}){
  const {documents,topics}=library;
  const [expanded,setExpanded]=useState(false);
  const {items,error,reload}=useRecentActivity();
  const docs=useMemo(()=>new Map(documents.map(doc=>[doc.doc_id,doc])),[documents]);
  const reads=useMemo(()=>recentReads().filter(read=>docs.has(read.doc_id)).slice(0,5),[docs]);
  const notes=useMemo(()=>documents.filter(doc=>doc.doc_type==='user_note'),[documents]);
  const pending=useMemo(()=>notes.filter(doc=>!doc.topics.length||doc.summary.startsWith('正文预览（待整理）')).sort((a,b)=>Date.parse(b.ingested_at)-Date.parse(a.ingested_at)),[notes]);
  const recent=useMemo(()=>[...documents].sort((a,b)=>Date.parse(touched(b))-Date.parse(touched(a))).slice(0,6),[documents]);
  const sorted=useMemo(()=>[...topics].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN')),[topics]);
  const color=(slug:string)=>({'--topic-color':colors[topics.findIndex(t=>t.slug===slug)%colors.length]} as CSSProperties);
  const links=useMemo(()=>new Set(documents.flatMap(doc=>doc.related_to.map(id=>[doc.doc_id,id].sort().join(':')))).size,[documents]);
  return <div className="home">
    <header className="library-cover">
      <div className="cover-copy">
        <h1>知识总览</h1>
      <Search home onSearch={q=>{navigate({page:'library',q,list:'1'});requestAnimationFrame(()=>document.getElementById('search')?.focus());}}/>
    <div className="home-stats"><a href={href({page:'library'})}><strong>{documents.length}</strong> 资料</a><button onClick={()=>document.getElementById('home-topics')?.scrollIntoView()}><strong>{topics.length}</strong> 主题</button><a href={href({page:'library',type:'user_note'})}><strong>{notes.length}</strong> 笔记</a><a href={href({page:'graph'})}><strong>{links}</strong> 关联</a></div>
      </div>
      <svg className="bookplate" viewBox="0 0 360 200" aria-hidden="true">
        <circle cx="211" cy="69" r="48" fill="var(--sun)"/>
        {[1,-1].map(side=><g key={side} transform={`translate(180 0) scale(${side} 1)`} stroke="currentColor" fill="var(--bg)">
          <path d="M0 178 Q66 137 168 158 L148 90 Q59 91 0 165Z" strokeWidth="3"/>
          {Array.from({length:14},(_,i)=><path key={i} d={`M0 174 Q54 ${132-i*5} ${161-i*5} ${150-i*5} l-20 -68 Q36 ${79-i*4} 0 112Z`}/>)}
        </g>)}
        <path d="M65 59l4 12 12 4-12 4-4 12-4-12-12-4 12-4zM298 27l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" fill="currentColor"/>
      </svg>
    </header>
    <div className="dashboard">
    <div className="dashboard-column">
    <section><div className="section-heading"><h2>继续阅读</h2></div><div className="recent-list">{!reads.length&&<p>还没有阅读记录。从下面的主题或最近更新开始吧。</p>}{reads.map(read=>{
      const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(read.at))/60000));
      const progress=readingProgress(read);
      return <a className="recent-row" key={read.doc_id} href={href({doc:read.doc_id,view:read.view})}><div className="recent-info"><div className="recent-title">{docs.get(read.doc_id)!.title}</div><div className="recent-meta">{viewNames[read.view]} · {minutes<1?'刚刚':minutes<60?minutes+' 分钟前':minutes<1440?Math.floor(minutes/60)+' 小时前':Math.floor(minutes/1440)+' 天前'}{progress&&' · '+progress}</div></div></a>;
    })}</div></section>
    <section className="pending-notes"><div className="section-heading"><h2>待整理 · {pending.length} 篇</h2></div><div className="recent-list">{!pending.length&&<p>✓ 笔记都已整理</p>}{pending.slice(0,5).map(doc=><a className="recent-row" href={href({doc:doc.doc_id})} key={doc.doc_id}><div className="recent-info"><div className="recent-title">{doc.title}</div><div className="recent-meta"><time>{date(doc.ingested_at)}</time>{!doc.topics.length&&<span className="badge">未归主题</span>}{doc.summary.startsWith('正文预览（待整理）')&&<span className="badge">卡片待整理</span>}</div></div></a>)}</div></section>
    </div>
    <div className="dashboard-column">
    <section><div className="section-heading"><h2>批注与阅读笔记</h2><a className="text-link" href={href({page:'annotations'})}>查看全部 →</a></div>
    <div className="recent-list">{error?<p role="alert">{error} <button onClick={reload}>重试</button></p>:!items?<p>正在读取记录…</p>:!items.length?<p>阅读时划线、评论，或写阅读笔记，这里会显示最近的记录。</p>:items.slice(0,5).map(entry=>{
      if(entry.kind==='summary'){
        const item=entry.item,doc=docs.get(item.doc_id);
        return <a className="recent-row" key={item.doc_id} href={doc?href({doc:item.doc_id,view:'reading-note'}):undefined}><div className="recent-info"><div className="recent-title">{doc?.title||'已移除的资料'}</div></div><span className="badge">阅读笔记</span></a>;
      }
      const item=entry.item,target=annotationDestination(item.key,library);
      const comment=item.comments.at(-1)?.text;
      return <a className="recent-row" key={item.key+item.id} href={target.route?href({...target.route,annotation:item.id}):undefined}><div className="recent-info"><div className="recent-title">{target.title}</div><div className="activity-excerpt">「{markdownExcerpt(item.anchor.quote)}」</div>{comment&&<div className="activity-excerpt">{markdownExcerpt(comment)}</div>}</div><span className="badge">批注</span></a>;
    })}</div></section>
      <section className="home-panel">
        <div className="section-heading"><h2>最近更新</h2><a className="text-link" href={href({page:'library',sort:'updated'})}>查看全部 <Icon name="arrow" size={14}/></a></div>
        <div className="recent-list">{recent.map(doc=><a key={doc.doc_id} className="recent-row" href={href({doc:doc.doc_id})}>
          <div className="recent-info"><div className="recent-title">{doc.title}</div>
            <div className="recent-meta">{doc.topics.slice(0,2).map(slug=><span key={slug} style={color(slug)}><i className="topic-dot"/>{topics.find(t=>t.slug===slug)?.name || slug}</span>)}</div></div>
          <span className="badge">{label(doc)}</span><time className="recent-date">{date(touched(doc))}</time>
        </a>)}</div>
      </section>
    </div>
    </div><section id="home-topics"><div className="section-heading"><h2>主题</h2>{topics.length>12&&<button className="ghost-button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起主题':'展开全部 '+topics.length+' 个主题'}</button>}</div>
      <div className="topic-grid">{sorted.slice(0,expanded?undefined:12).map((topic)=><a key={topic.slug} className="topic-card" href={href({page:'library',topic:topic.slug})} style={color(topic.slug)}>
        <div className="topic-card-head"><h3>{topic.name}</h3><span>{topic.count}</span></div><p>{topicDetail(topic.description)}</p>
      </a>)}</div>
    </section>
  </div>;
}
