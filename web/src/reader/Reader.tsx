import {Workspace} from './ReaderTabs';
import {recordRead} from './recentReads';
import {ReadingShell} from './ReadingShell';
import {loadBilingualMode, saveBilingualMode, type BilingualMode} from './bilingual';
import {useContext,useCallback, useEffect, useMemo, useRef, useState, type CSSProperties} from 'react';
import {bodyText,colors,date,fileURL,label,resourceTypeNames,typeFilters,matchesType} from '../library';
import {href,navigate} from '../route';
import {useReadingPosition} from './useReadingPosition';
import {useReadingChrome} from './useReadingChrome';
import {Markdown} from '../Markdown';
import {Search} from '../Search';
import {FloatingSummary,Summary} from './Summary';
import {Icon} from '../Icon';
import {useSearch} from '../useSearch';
import {errorMessage,isAbort} from '../api';
import type {DocumentView, Library, Route, TopicView} from '../types';


const topicStyle=(library:Library,slug:string)=>({'--topic-color':colors[library.topics.findIndex(t=>t.slug===slug)%colors.length]}) as CSSProperties;
function TopicChip({library,slug}: {library:Library;slug:string}) {
  return <a className="topic-chip" style={topicStyle(library,slug)} href={href({page:'library',topic:slug})}>{library.topics.find(t=>t.slug===slug)?.name || slug}</a>;
}
export function Highlight({text,ranges=[]}: {text:string;ranges?:[number,number][]}) {
  let cursor=0;
  const parts=ranges.map(([start,end],i)=>{const before=text.slice(cursor,start);cursor=end;return <span key={i}>{before}<mark>{text.slice(start,end)}</mark></span>;});
  return <>{parts}{text.slice(cursor)}</>;
}
const LIST_BATCH = 80;
export function LibraryPage({library,libraryVersion=0,route,onDocumentUpdated,immersive=false,onImmersiveChange,onChromeHiddenChange}: {library:Library;libraryVersion?:number;route:Route;onDocumentUpdated?:(docId:string, updatedAt:string)=>void;immersive?:boolean;onImmersiveChange?:(value:boolean)=>void;onChromeHiddenChange?:(hidden:boolean)=>void}) {
  const workspace=useContext(Workspace);
  const active=workspace?.showList??true;
  const [localCollapsed,setLocalCollapsed]=useState(false);
  const listCollapsed=workspace?.collapsed??localCollapsed;
  const setListCollapsed=workspace?.setCollapsed??setLocalCollapsed;
  const topic=library.topics.find(t=>t.slug===route.topic);
  const title=topic?.name || route.collection || (route.type && typeFilters[route.type]) || '全部资料';
  const query=(route.q||'').trim(),search=useSearch(library,route);
  const hits=useMemo(()=>new Map(search.hits.map((hit,i)=>[hit.doc_id,{...hit,rank:i}])),[search.hits]);
  const sort=route.sort||(query?'relevance':'updated');
  const results=useMemo(()=>library.documents.filter(doc=>(!route.topic || doc.topics.includes(route.topic))
    && (!route.collection || !!doc.collections?.includes(route.collection))
    && matchesType(doc,route.type) && (!query || hits.has(doc.doc_id)))
    .sort((a,b)=>{
      if(sort==='relevance'&&query)return hits.get(a.doc_id)!.rank-hits.get(b.doc_id)!.rank;
      const byTitle=a.title.localeCompare(b.title,'zh-CN');
      if(sort==='title')return byTitle;
      if(sort==='updated'){
        if(!a.updated_at)return b.updated_at?1:byTitle;
        if(!b.updated_at)return -1;
        return Date.parse(b.updated_at)-Date.parse(a.updated_at)||byTitle;
      }
      return b.ingested_at.localeCompare(a.ingested_at)||byTitle;
    }),[library.documents,route.topic,route.collection,route.type,query,hits,sort]);
  const reading=route.doc || route.path || (topic && !route.list);
  const docRoute=useCallback((doc:DocumentView)=>({...route,doc:doc.doc_id,view:'',path:'',anchor:'',annotation:'',summary:'',list:''}),[route]);
  const index=results.findIndex(doc=>doc.doc_id===route.doc);
  const prev=index>0?results[index-1]:undefined,next=reading?results[index+1]:undefined;
  const [visibleCount,setVisibleCount]=useState(LIST_BATCH);
  useEffect(()=>{setVisibleCount(Math.max(LIST_BATCH,index+20));},[route.topic,route.collection,route.type,query,sort]);
  useEffect(()=>{if(index>=visibleCount)setVisibleCount(index+20);},[index,visibleCount]);
  const list=useRef<HTMLElement>(null);
  useEffect(()=>{list.current?.querySelector('.document-item.active')?.scrollIntoView({block:'nearest'});},[route.doc,route.topic,listCollapsed]);
  useEffect(()=>{
    if(!active)return;
    const onKey=(event:KeyboardEvent)=>{
      if(event.metaKey||event.ctrlKey||event.altKey||(event.target as HTMLElement).closest('input,textarea,select,[contenteditable]'))return;
      if(event.key==='j'&&next)navigate(docRoute(next));
      else if(event.key==='k'&&prev)navigate(docRoute(prev));
      else if(event.key===']')setListCollapsed(collapsed=>!collapsed);
    };
    document.addEventListener('keydown',onKey);
    return ()=>document.removeEventListener('keydown',onKey);
  },[active,next,prev,docRoute]);
  const visibleResults=results.slice(0,visibleCount);
  const externalScope=route.type==='external_resource'||(route.type||'').startsWith('resource:');
  const singleTypeScope=route.type==='user_note'||route.type==='article';
  const scopeText=[topic?.name, route.collection, route.type && typeFilters[route.type]].filter(Boolean).join(' · ');
  const searchAll=()=>navigate({page:'library',q:route.q,list:'1'},true);
  const directory=(
      <section ref={list} className="document-list" aria-label="资料列表">
        <header className="list-head">
          <div className="list-label"><h2>{route.q?(scopeText?`在「${scopeText}」中搜索`:'匹配资料'):title}</h2><span className="list-count">{results.length} 篇</span>{(route.type==='user_note'||route.collection)&&<a className="icon-button" aria-label="记一篇笔记" title="记一篇笔记" href={href({page:'note-new',...(route.collection?{collection:route.collection}:{})})}><Icon name="plus"/></a>}<button className="icon-button desktop-list-toggle" aria-label="收起资料列表" title="收起资料列表（]）" onClick={()=>setListCollapsed(true)}><Icon name="sidebar"/></button></div>
          <Search value={route.q} onSearch={q=>navigate({...route,page:'library',q,sort:'',doc:'',path:'',view:'',anchor:'',list:'1'},true)}/>
          {query&&scopeText&&<div className="search-scope"><span>仅搜「{scopeText}」</span><button type="button" className="text-link" onClick={searchAll}>改搜全库</button></div>}
          <div className="list-filters">
            <select aria-label="按主题筛选" value={route.topic || ''} onChange={event=>navigate({...route,topic:event.target.value,doc:'',path:'',view:'',anchor:'',list:'1'})}><option value="">全部主题</option>{library.topics.map(t=><option key={t.slug} value={t.slug}>{t.name}</option>)}</select>
            {!singleTypeScope&&<select aria-label="按资料集筛选" value={route.collection || ''} onChange={event=>navigate({...route,collection:event.target.value,doc:'',path:'',view:'',anchor:'',list:'1'})}><option value="">全部资料集</option>{library.collections.map(collection=><option key={collection.name} value={collection.name}>{collection.name}</option>)}</select>}
            {externalScope ? <select aria-label="按资料类型筛选" value={route.type || 'external_resource'} onChange={event=>navigate({...route,type:event.target.value,doc:'',path:'',view:'',list:'1'})}><option value="external_resource">全部外部资料</option>{Object.entries(resourceTypeNames).map(([kind,name])=><option key={kind} value={`resource:${kind}`}>{name}</option>)}</select>
              : !singleTypeScope && <select aria-label="按资料类型筛选" value={route.type || ''} onChange={event=>navigate({...route,type:event.target.value,doc:'',path:'',view:'',list:'1'})}><option value="">全部类型</option>{Object.entries(typeFilters).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select>}
            <select aria-label="排列方式" value={sort} onChange={event=>navigate({...route,doc:'',list:'1',sort:event.target.value})}>{query&&<option value="relevance">相关度</option>}<option value="recent">最近收录</option><option value="updated">最近更新</option><option value="title">标题排序</option></select>
          </div>
        </header>
        <div id={active?'document-directory':undefined} onScroll={event=>{
          const el=event.currentTarget;
          if(visibleCount<results.length && el.scrollTop+el.clientHeight>=el.scrollHeight-240)setVisibleCount(c=>c+LIST_BATCH);
        }}>
          {topic && !route.q && !route.type && <a className={'document-item topic-guide'+(!route.doc&&!route.path?' active':'')} style={topicStyle(library,topic.slug)} href={href({...route,doc:'',view:'',list:'',path:'',anchor:''})}><div className="kicker">主题脉络</div><h3>{topic.name}</h3><p>串联本主题的方法、区别与适用边界。</p></a>}
          {visibleResults.map(doc=><a key={doc.doc_id} className={'document-item'+(route.doc===doc.doc_id?' active':'')} aria-current={route.doc===doc.doc_id?'page':undefined} href={href(docRoute(doc))}>
            <h3>{doc.title}</h3>
            <p><Highlight text={query?hits.get(doc.doc_id)!.snippet:doc.summary} ranges={query?hits.get(doc.doc_id)!.highlights:[]}/></p>
            <div className="item-meta"><span className="badge">{label(doc)}</span><span>{doc.updated_at?`更新 ${date(doc.updated_at)}`:`收录 ${date(doc.ingested_at)}`}</span></div>
          </a>)}
          {visibleCount<results.length&&<button className="ghost-button list-more" onClick={()=>setVisibleCount(c=>c+LIST_BATCH)}>显示更多（剩余 {results.length-visibleCount} 篇）</button>}
          {search.loading&&<div className="loading" role="status">正在搜索…</div>}
          {search.error&&<div className="empty error" role="alert">搜索失败：{search.error}</div>}
          {!search.loading&&!search.error&&!results.length && <div className="empty"><h2>没有找到资料</h2>{query&&scopeText ? <><p>当前仅在「{scopeText}」中搜索。</p><button onClick={searchAll}>在全部资料中搜索</button></> : <><p>试试更短的关键词，<br/>或调整资料集、主题与类型筛选。</p><button onClick={()=>navigate({page:'library'})}>清除筛选</button></>}</div>}
        </div>
      </section>
  );
  const pane=(route:Route,active:boolean)=>
    <Reader key={route.doc||route.path||route.topic} library={library} libraryVersion={libraryVersion} route={route} active={active} topic={library.topics.find(t=>t.slug===route.topic)} listCollapsed={listCollapsed} onExpandList={()=>setListCollapsed(false)} onDocumentUpdated={onDocumentUpdated} immersive={immersive} onImmersiveChange={onImmersiveChange} onChromeHiddenChange={onChromeHiddenChange} steps={{prev,next,go:doc=>navigate(docRoute(doc))}}/>;
  if(workspace)return <>{active&&directory}{workspace.panels(pane)}</>;
  return <div className={'library'+(reading?' has-reading':'')+(listCollapsed?' list-collapsed':'')+(immersive?' immersive':'')}>
    <div className="reading-layout">
      {directory}
      {pane(route,true)}
    </div>
  </div>;
}
type Steps={prev?:DocumentView;next?:DocumentView;go:(doc:DocumentView)=>void};
function Reader({active,library,libraryVersion=0,route,topic,listCollapsed,onExpandList,steps,onDocumentUpdated,immersive=false,onImmersiveChange,onChromeHiddenChange}: {active:boolean;library:Library;libraryVersion?:number;route:Route;topic?:TopicView;listCollapsed?:boolean;onExpandList?:()=>void;steps:Steps;onDocumentUpdated?:(docId:string, updatedAt:string)=>void;immersive?:boolean;onImmersiveChange?:(value:boolean)=>void;onChromeHiddenChange?:(hidden:boolean)=>void}) {
  const readingNote=route.view==='reading-note'||route.summary==='1';
  useEffect(()=>{if(route.summary==='1'){const {summary:_,...rest}=route;navigate({...rest,view:'reading-note'},true);}},[route.summary]);
  const doc=library.documents.find(d=>d.doc_id===route.doc),translated=route.view==='translation',source=route.view==='source'||translated;
  const readView=readingNote?'reading-note':translated?'translation':source?'source':'';
  useEffect(()=>{if(active&&doc)recordRead(doc.doc_id,readView);},[active,doc?.doc_id,readView]);
  const snapshot=doc && library.snapshots[doc.doc_id];
  const path=readingNote ? undefined : doc ? source ? doc.doc_type==='external_resource' ? translated ? snapshot?.translation?.path : snapshot?.path : doc.source : library.cards[doc.doc_id]
    : route.path || (topic && !route.list ? `wiki/topics/${topic.slug}.md` : undefined);
  const annotationKey=doc?`doc:${doc.doc_id}:${translated?"translation":source?"source":"card"}`:`path:${path}`;
  const [loaded,setLoaded]=useState<{path:string;text?:string;error?:string}>();
  const [sourceLoaded,setSourceLoaded]=useState<{path:string;text?:string}>();
  const [bilingualMode,setBilingualMode]=useState<BilingualMode>(loadBilingualMode);
  const reader=useRef<HTMLElement>(null);
  const progress=useRef<HTMLDivElement>(null);
  const bar=useRef<HTMLDivElement>(null);
  const [annotationTarget,setAnnotationTarget]=useState<HTMLDivElement | null>(null);
  const isCard=!!doc&&!source;
  const bilingualSourcePath=translated&&doc?.doc_type==='external_resource'&&!snapshot?.translation?.stale?snapshot?.path:undefined;
  useEffect(()=>{
    if(!path)return;
    const abort=new AbortController();
    fetch(fileURL(path),{signal:abort.signal,cache:isCard?'no-store':'no-cache'}).then(async response=>{
      if(!response.ok)throw new Error(`文件读取失败（HTTP ${response.status}）：${path}`);
      return response.text();
    }).then(text=>{if(!abort.signal.aborted)setLoaded({path,text});}).catch(error=>{if(!isAbort(error))setLoaded({path,error:errorMessage(error)});});
    return ()=>abort.abort();
  },[path,isCard,libraryVersion]);
  useEffect(()=>{
    if(!bilingualSourcePath)return;
    const abort=new AbortController();
    fetch(fileURL(bilingualSourcePath),{signal:abort.signal,cache:'no-cache'}).then(async response=>{
      if(!response.ok)return undefined;
      return response.text();
    }).then(text=>{if(!abort.signal.aborted)setSourceLoaded({path:bilingualSourcePath,text});}).catch(()=>{if(!abort.signal.aborted)setSourceLoaded({path:bilingualSourcePath,text:undefined});});
    return ()=>abort.abort();
  },[bilingualSourcePath,libraryVersion]);
  const text=loaded?.path===path?loaded?.text:undefined;
  const bilingualReady=!bilingualSourcePath||sourceLoaded?.path===bilingualSourcePath;
  const bilingualSource=useMemo(()=>bilingualSourcePath&&sourceLoaded?.path===bilingualSourcePath&&sourceLoaded.text!==undefined
    ? {text:bodyText(sourceLoaded.text,false),path:bilingualSourcePath} : undefined,[bilingualSourcePath,sourceLoaded]);
  const selectBilingualMode=(mode:BilingualMode)=>{setBilingualMode(mode);saveBilingualMode(mode);};
  const error=route.doc&&!doc?'这篇资料不在当前索引中，可能已被移除。':loaded?.path===path?loaded?.error:undefined;
  const title=doc?.title || (route.path ? route.path.split('/').pop()!.replace(/\.md$/,'') : topic&&!route.list?topic.name:undefined);
  useEffect(()=>{if(active&&title)document.title=`${title} · Agent Wiki`;},[active,title]);
  useEffect(()=>{
    const pane=reader.current,el=bar.current;
    if(!pane||!el)return;
    const sync=()=>pane.style.setProperty('--reader-bar-height',`${el.offsetHeight}px`);
    sync();
    if(typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(sync);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[active,title]);
  useReadingPosition(reader,path?annotationKey:undefined,bilingualReady?text:undefined,route.anchor,route.annotation);
  const {chromeHidden,onReaderClick}=useReadingChrome(reader,progress,{
    enabled:active&&!!title&&!error,
    immersive,
    resetKey:`${route.doc||route.path||route.topic||''}:${readView}`,
    onChromeHiddenChange:active?onChromeHiddenChange:undefined,
  });
  const frontmatter=source || !doc ? text?.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)?.[1] : undefined;
  const related=doc ? library.documents.filter(other=>other.doc_id!==doc.doc_id && (doc.related_to.includes(other.doc_id)||other.related_to.includes(doc.doc_id))) : [];
  const external=doc?.doc_type==='external_resource';
  return <ReadingShell immersive={immersive}>{tocTarget=><><section className={'reader'+(chromeHidden?' chrome-hidden':'')+(immersive?' is-immersive':'')} id={active?'reader':undefined} ref={reader} onClick={onReaderClick} aria-label="阅读区域">
    {error ? <div className="empty error"><h2>暂时无法打开</h2><p>{error}</p><a href={href({page:'library'})}>返回全部资料 →</a></div>
      : !title ? <div className="reader-empty"><div className="empty"><Icon name="library" size={32}/><h2>从一篇资料开始</h2><p>在左侧选择一篇资料，<br/>阅读知识卡片，或深入原文。</p>{listCollapsed&&onExpandList&&<button onClick={onExpandList}>展开资料列表</button>}</div></div>
      : <>
        <div className="reading-progress" ref={progress} aria-hidden="true"/>
        <div className="reader-bar" ref={bar}>
          <button className="mobile-back" onClick={()=>navigate({...route,doc:'',path:'',view:'',anchor:'',list:'1'})}><Icon name="back"/>列表</button>
          {listCollapsed&&!immersive&&onExpandList&&<button className="icon-button desktop-list-toggle" aria-label="展开资料列表" title="展开资料列表（]）" onClick={onExpandList}><Icon name="sidebar"/></button>}
          {doc ? <>
            <div className="view-tabs" aria-label="阅读版本"><a className={!source&&!readingNote?'active':''} aria-current={!source&&!readingNote?'page':undefined} href={href({...route,view:'',summary:'',anchor:'',annotation:''})}>知识卡片</a>{(doc.resource_type!=='git_repo'||!!snapshot)&&<a className={source&&!translated?'active':''} aria-current={source&&!translated?'page':undefined} href={href({...route,view:'source',summary:'',anchor:'',annotation:''})}>{doc.resource_type==='git_repo'?'正文':external?'原文快照':'原文'}</a>}{snapshot?.translation&&<a className={translated?'active':''} aria-current={translated?'page':undefined} href={href({...route,view:'translation',summary:'',anchor:'',annotation:''})}>中文译文</a>}<a className={readingNote?'active':''} aria-current={readingNote?'page':undefined} href={href({...route,view:'reading-note',summary:'',anchor:'',annotation:''})}>阅读笔记</a></div>
            {!readingNote&&<FloatingSummary docId={doc.doc_id} library={library} onDocumentUpdated={onDocumentUpdated}/>}
            <div className="reader-actions">
              {!readingNote&&doc.doc_type==='user_note'&&<button className="ghost-button" aria-label="编辑原文" title="编辑原文" onClick={()=>navigate({...route,page:'source-edit',doc:doc.doc_id,view:'',anchor:'',annotation:'',saved:''})}><Icon name="note" size={14}/><span className="button-label">编辑原文</span></button>}
              <a className="ghost-button" target="_blank" rel="noopener noreferrer" href={external?doc.source:fileURL(doc.source)} aria-label={external?'访问原站':'打开 Markdown'} title={external?'访问原站':'打开 Markdown'}><span className="button-label">{external?'访问原站':'打开 Markdown'}</span><Icon name="external" size={14}/></a>
              <a className="ghost-button accent" href={href({page:'agent',context:doc.doc_id})} aria-label="围绕此文提问" title="围绕此文提问"><Icon name="agent" size={14}/><span className="button-label">围绕此文提问</span></a>
            </div>
          </> : <span className="kicker">{topic&&!route.path?'主题脉络':'本地文档'}</span>}
          <div className="doc-steps">
            <button className="icon-button" disabled={!steps.prev} aria-label="上一篇" title={steps.prev?`上一篇：${steps.prev.title}（K）`:'已是第一篇'} onClick={()=>steps.go(steps.prev!)}><Icon name="up"/></button>
            <button className="icon-button" disabled={!steps.next} aria-label="下一篇" title={steps.next?`下一篇：${steps.next.title}（J）`:'已是最后一篇'} onClick={()=>steps.go(steps.next!)}><Icon name="down"/></button>
          </div>
          {onImmersiveChange&&<button type="button" className={'icon-button focus-toggle'+(immersive?' active':'')} aria-pressed={immersive} aria-label={immersive?'退出专注阅读':'专注阅读'} title={immersive?'退出专注阅读（F / Esc）':'专注阅读（F）'} onClick={()=>onImmersiveChange(!immersive)}><Icon name={immersive?'shrink':'fit'}/></button>}
          <div className="reader-annotations" ref={setAnnotationTarget}/>
        </div>
        <div className={'reader-inner'+(bilingualSource&&bilingualMode==='side'?' bilingual-side':'')}>
          <header className="doc-header">
            {doc ? <div className="doc-kicker"><span className="badge">{label(doc)}</span>{doc.collections?.map(name=><a key={name} href={href({page:'library',collection:name})}>资料集：{name}</a>)}</div>
              : !route.path && topic && <div className="doc-kicker"><span className="badge">主题脉络</span><span>{topic.count} 篇关联资料</span></div>}
            <h1>{title}</h1>
            {doc&&<div className="doc-metadata">
              <div className="doc-topics">{doc.topics.map(slug=><TopicChip key={slug} library={library} slug={slug}/>)}</div>
              <div className="doc-dates"><span>收录于 {date(doc.ingested_at)}</span>{doc.updated_at&&<span title="文档在 wiki 中最近一次内容更新的时间">最近更新 {date(doc.updated_at)}</span>}</div>
            </div>}
          </header>
          {translated&&snapshot?.translation&&<div className="notice translation-notice">
            <div className="translation-notice-row">
              <span>中文译文 · 依据 {date(snapshot.fetched_at)} 抓取的快照翻译，以原文为准</span>
              {bilingualSource&&<div className="bilingual-switch" role="group" aria-label="双语展示模式">
                {([['zh','纯译文'],['interleaved','段间对照'],['side','左右对照']] as const).map(([mode,name])=>(
                  <button key={mode} type="button" className={bilingualMode===mode?'active':undefined} aria-pressed={bilingualMode===mode} onClick={()=>selectBilingualMode(mode)}>{name}</button>
                ))}
              </div>}
            </div>
            {bilingualSource&&bilingualMode==='zh'&&<div className="translation-hint">按住 Alt（macOS ⌥）悬停段落，或点击段落右侧「原文」可就地展开英文。</div>}
            {snapshot.translation.stale&&<div>原文快照已在翻译后更新，译文可能过期，已停用段落对照。</div>}
          </div>}
          {source&&!translated&&snapshot&&<div className="notice">{doc?.resource_type==='git_repo'?'仓库正文 · 整理于':'本地快照 · 抓取于'} {date(snapshot.fetched_at)}{snapshot.version&&<div>{snapshot.version}</div>}{snapshot.note&&<details><summary>{doc?.resource_type==='git_repo'?'查看整理说明':'查看抓取说明'}</summary>{snapshot.note}</details>}</div>}
          {frontmatter&&<div className="notice"><details><summary>原文元信息（作者等）</summary><pre>{frontmatter}</pre></details></div>}
          {route.saved&&<div className="notice" role="status">原文已更新，卡片待整理。</div>}
          {readingNote&&doc ? <Summary key={doc.doc_id} docId={doc.doc_id} library={library} target={annotationTarget} tocTarget={tocTarget} route={route} onDocumentUpdated={onDocumentUpdated}/> : !path ? <div className="empty"><h2>{translated?'暂无中文译文':source?doc?.resource_type==='git_repo'?'暂无仓库正文':'暂无本地原文快照':'暂无知识卡片'}</h2><p>{source?'可以通过上方的「访问原站」阅读完整内容。':'这篇资料已登记，但卡片文件尚不可用。'}</p></div>
            : text===undefined || !bilingualReady ? <div className="loading">正在读取内容…</div> : <Markdown key={annotationKey} annotationKey={annotationKey} annotationTarget={annotationTarget} text={bodyText(text,!!doc&&!source)} path={path} library={library} route={route} tocTarget={tocTarget} bilingualSource={bilingualSource} bilingualMode={bilingualMode}/>}
          {!readingNote&&!!related.length&&<section className="related"><h2>继续探索<span>{related.length} 篇关联资料</span></h2>
            <div className="related-grid">{related.map(other=><a key={other.doc_id} href={href({doc:other.doc_id})}><span className="badge">{label(other)}</span><span className="related-title">{other.title}</span></a>)}</div>
          </section>}
        </div>
      </>}
  </section>{immersive&&onImmersiveChange&&!!title&&!error&&<button type="button" className={'ghost-button immersive-exit'+(!chromeHidden?' revealed':'')} aria-label="退出专注阅读" title="退出专注阅读（F / Esc）" onClick={()=>onImmersiveChange(false)}><Icon name="shrink" size={14}/><span>退出专注</span></button>}</>}</ReadingShell>;
}
