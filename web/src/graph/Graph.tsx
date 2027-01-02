import {useEffect,useMemo,useRef} from 'react';
import {createGraph,filterGraph,mountCanvas} from './graphCanvas';
import {href,navigate} from '../route';
import {readingRoute,typeNames} from '../library';
import {Search} from '../Search';
import {Icon} from '../Icon';
import {useSearch} from '../useSearch';
import type {Library,Route} from '../types';

export function Graph({library,route}: {library:Library;route:Route}) {
  const graph=useMemo(()=>createGraph(library),[library]);
  const search=useSearch(library,route);
  const view=useMemo(()=>filterGraph(graph,route.topic,route.q?.trim()?search.hits.map(hit=>hit.doc_id):undefined,route.collection),[graph,route.topic,route.collection,route.q,search.hits]);
  const canvas=useRef<HTMLCanvasElement>(null),engine=useRef<ReturnType<typeof mountCanvas>|null>(null);
  const currentRoute=useRef(route);currentRoute.current=route;
  useEffect(()=>{
    const mounted=mountCanvas(canvas.current!,graph,node=>navigate({...currentRoute.current,node},true));engine.current=mounted;
    return ()=>{mounted.destroy();engine.current=null;};
  },[graph]);
  useEffect(()=>{engine.current?.update(view.nodes,view.edges,route.node);},[view,route.node,graph]);
  const selected=view.nodes.find(n=>n.id===route.node);
  const reading=selected?.doc&&readingRoute(library,selected.doc);
  const neighbors=selected?[...new Set(graph.edges.filter(e=>e.a===selected||e.b===selected).map(e=>e.a===selected?e.b:e.a))].filter(n=>!n.topic):[];
  function choose(node:string){navigate(view.nodes.some(n=>n.id===node)?{...route,node}:{page:'graph',node},true);}
  return <div className="graph-view"><section className="library-header"><div className="library-heading"><h1>关系图谱</h1><span>{view.nodes.filter(n=>!n.topic).length} 篇资料 · {view.edges.filter(e=>!e.membership).length} 条关联</span></div><div className="library-toolbar"><Search value={route.q} onSearch={q=>navigate({...route,q,node:''},true)}/><select aria-label="图谱主题筛选" value={route.topic||''} onChange={e=>navigate({...route,topic:e.target.value,node:''},true)}><option value="">全部主题</option>{library.topics.map(t=><option key={t.slug} value={t.slug}>{t.name}</option>)}</select><select aria-label="图谱资料集筛选" value={route.collection||''} onChange={e=>navigate({...route,collection:e.target.value,node:''},true)}><option value="">全部资料集</option>{library.collections.map(c=><option key={c.name} value={c.name}>{c.name}</option>)}</select></div></section>
    <div className="graph-stage"><canvas ref={canvas} aria-label="知识关系图，可通过搜索选择文档"/>
      {!!route.q&&!!view.matches.length&&<div className="graph-results" aria-label="匹配文档"><div className="graph-results-label">匹配 {view.matches.length} 篇 · 同时展示直接关联</div>{view.matches.map(n=><button key={n.id} onClick={()=>choose(n.id)}>{n.title}</button>)}</div>}
      <div className="graph-tools"><button aria-label="放大" title="放大" onClick={()=>engine.current?.zoom(1.25)}><Icon name="plus"/></button><button aria-label="缩小" title="缩小" onClick={()=>engine.current?.zoom(.8)}><Icon name="minus"/></button><button onClick={()=>{navigate({page:'graph'},true);engine.current?.fit();}}><Icon name="fit"/>全景</button></div>
      {search.loading&&<div className="graph-empty" role="status">正在搜索…</div>}
      {search.error&&<div className="graph-empty error" role="alert">搜索失败：{search.error}</div>}
      {!search.loading&&!search.error&&!view.matches.length&&<div className="graph-empty">没有匹配的资料，试试其他关键词或主题。</div>}
      {selected&&<section className="graph-details" aria-label="节点详情"><button className="graph-close" aria-label="关闭节点详情" onClick={()=>navigate({...route,node:''},true)}><Icon name="close"/></button><div className="badge">{selected.topic?'主题':selected.doc ? typeNames[selected.doc.doc_type] : ''}</div><h2>{selected.title}</h2>
        {selected.topic?<><p>{selected.description}</p><a href={href({page:'topic',topic:selected.slug})}>阅读主题脉络 →</a></>:<><div className="graph-chips">{selected.topics.map(slug=><button key={slug} onClick={()=>navigate({...route,topic:slug},true)}>{library.topics.find(t=>t.slug===slug)?.name}</button>)}</div><p className="graph-summary">{selected.doc?.summary}</p><div className="graph-links">{selected.doc?.collections?.map(name=><a key={name} href={href({page:'library',collection:name})}>资料集：{name}</a>)}{reading?.view&&<a href={href(reading)}>{reading.view==='translation'?'阅读译文':'阅读原文'} →</a>}<a href={href({doc:selected.id})}>阅读知识卡片</a></div></>}
        <h3>关联资料 · {neighbors.length}</h3><div className="graph-neighbors">{neighbors.map(n=><button key={n.id} onClick={()=>choose(n.id)}>{n.title}</button>)}</div>
      </section>}
      <div className="graph-hint"><span className="graph-legend"><i className="legend-doc"/>文档<i className="legend-topic"/>主题<i className="legend-link"/>关联</span><span>滚轮缩放 · 拖动节点或画布 · 点击查看关联</span></div>
    </div>
  </div>;
}
