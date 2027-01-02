import {memo,useMemo,useState} from 'react';
import {BrandMark,Icon,type IconName} from '../Icon';
import {byLatestUpdate,date,readingRoute,topicDetail} from '../library';
import {href,navigate} from '../route';
import {Highlight,Search} from '../Search';
import type {DocumentView,Library} from '../types';
import {useSearch} from '../useSearch';
import {recentReads,readingProgress,viewNames} from './recentReads';
import './home.css';

const views=['最近阅读','最近更新','待整理','主题'] as const;
type View=typeof views[number];
const previewCount=5;
const viewIcons:Record<keyof typeof viewNames,IconName>={'':'card',source:'file',translation:'translation','reading-note':'note'};

function lastRead(at:string){
  const minutes=Math.floor((Date.now()-Date.parse(at))/60000);
  if(minutes<1)return '刚刚';
  if(minutes<60)return minutes+' 分钟前';
  if(minutes<1440)return Math.floor(minutes/60)+' 小时前';
  return minutes<10080?Math.floor(minutes/1440)+' 天前':date(at);
}

function pendingReason(doc:DocumentView){
  return [!doc.topics.length&&'未归主题',doc.summary.startsWith('正文预览（待整理）')&&'卡片待整理'].filter(Boolean).join(' · ');
}

type HomeProps={library:Library;onShowList?:()=>void};

const HomeList=memo(function HomeList({library,onShowList}:HomeProps){
  const {documents,topics}=library;
  const reads=useMemo(()=>{
    const docs=new Map(documents.map(doc=>[doc.doc_id,doc]));
    return recentReads().flatMap(read=>{
      const doc=docs.get(read.doc_id);
      return doc?[{read,doc}]:[];
    });
  },[documents]);
  const [view,setView]=useState<View>(()=>reads.length?'最近阅读':'最近更新');
  const [expanded,setExpanded]=useState(false);
  const limit=expanded?undefined:previewCount;
  const all=href({page:'library'});
  const pending=view==='待整理'?documents.filter(doc=>doc.doc_type==='user_note'&&pendingReason(doc))
    .sort((a,b)=>Date.parse(b.ingested_at)-Date.parse(a.ingested_at)):[];
  const count={'最近阅读':reads.length,'最近更新':documents.length,'待整理':pending.length,'主题':topics.length}[view];
  const empty={'最近阅读':'还没有阅读记录','最近更新':'还没有资料','待整理':'笔记都已整理','主题':'还没有主题'};

  function content(){
    switch(view){
      case '最近阅读':
        return reads.slice(0,limit).map(({doc,read})=>{
          const target=readingRoute(library,doc);
          const progress=readingProgress({...read,view:target.view});
          const version=viewNames[target.view];
          const when=lastRead(read.at);
          return <a className="home-row" key={doc.doc_id} href={href(target)}
            title={doc.title+' · '+version} aria-label={[doc.title,version,progress,when].filter(Boolean).join(' · ')}>
            <Icon name={viewIcons[target.view]}/>
            <span className="home-title">{doc.title}</span>
            {progress&&<span className="home-progress">{progress}</span>}
            <time dateTime={read.at}>{when}</time>
          </a>;
        });
      case '最近更新':
        return [...documents].sort(byLatestUpdate).slice(0,previewCount).map(doc=>
          <a className="home-row" key={doc.doc_id} href={href(readingRoute(library,doc))} title={doc.title}>
            <Icon name={doc.doc_type==='user_note'?'note':'file'}/>
            <span className="home-title">{doc.title}</span>
            {doc.updated_at?<time dateTime={doc.updated_at}>{date(doc.updated_at)}</time>
              :<time dateTime={doc.ingested_at}>收录 {date(doc.ingested_at)}</time>}
          </a>);
      case '待整理':
        return pending.slice(0,limit).map(doc=>
          <a className="home-row" key={doc.doc_id} href={href(readingRoute(library,doc))} title={doc.title}>
            <Icon name="note"/><span className="home-title">{doc.title}</span>
            <span className="home-meta">{pendingReason(doc)}</span>
          </a>);
      case '主题':
        return [...topics].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN')).slice(0,limit).map(topic=>
          <a className="home-row" key={topic.slug} href={href({page:'topic',topic:topic.slug})} title={topicDetail(topic.description)}>
            <Icon name="collection"/><span className="home-title">{topic.name}</span>
            <span className="home-meta">{topic.count} 篇</span>
          </a>);
    }
  }
  return <section aria-label={view}>
    <div className="home-heading">
      <div className="home-views" role="group" aria-label="首页内容">
        {views.map(name=><button key={name} aria-pressed={view===name} onClick={()=>{setView(name);setExpanded(false);}}>{name}</button>)}
      </div>
      <a className="home-all" href={all} onClick={onShowList}>全部资料 <Icon name="arrow" size={15}/></a>
    </div>
    {!count?<p className="home-empty">{empty[view]}</p>:content()}
    {view!=='最近更新'&&count>previewCount&&<button className="home-more" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded?'收起':'展开全部'}<Icon name={expanded?'up':'down'} size={14}/>
    </button>}
  </section>;
});

export function Home({library,onShowList}:HomeProps){
  const [query,setQuery]=useState('');
  const {hits,loading,error}=useSearch(library,{q:query});
  const results={page:'library',q:query};
  return <div className="home">
    <h1 aria-label="知识总览"><BrandMark/></h1>
    <Search home onSearch={text=>setQuery(text.trim())} onSubmit={text=>{
      const q=text.trim();
      if(q){onShowList?.();navigate({...results,q});}
      else setQuery('');
    }}/>
    <div hidden={!!query}><HomeList library={library} onShowList={onShowList}/></div>
    {query&&<section aria-label="搜索结果">
      <div className="home-heading">
        <span role="status">{loading?'正在搜索…':error?'搜索失败':hits.length?'搜索结果':'没有匹配的资料'}</span>
        {hits.length>0&&<a className="home-all" href={href(results)} onClick={onShowList}>查看全部 {hits.length} 条 <Icon name="arrow" size={15}/></a>}
      </div>
      {error&&<p role="alert" className="home-empty">{error}</p>}
      {hits.slice(0,previewCount).map(hit=>{
        const doc=library.documents.find(item=>item.doc_id===hit.doc_id);
        return doc&&<a key={hit.doc_id} className="home-row" href={href(readingRoute(library,doc))} title={doc.title}>
          <Icon name={doc.doc_type==='user_note'?'note':'file'}/>
          <span className="home-result"><span className="home-title">{doc.title}</span>
            {hit.snippet&&<span className="home-snippet"><Highlight text={hit.snippet} ranges={hit.highlights}/></span>}
          </span>
        </a>;
      })}
    </section>}
  </div>;
}
