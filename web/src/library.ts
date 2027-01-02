import type {Library, LibraryData, Route, WikiDocument} from './types';

// 中等明度的低饱和色，浅色与深色主题下都能辨认。
export const colors = ['#5f8f6e','#4f87a0','#b0864a','#8a73a8','#b3675c','#3f8f8a','#8f8a3e','#a0688f','#6a7fb3','#7f9a4f'];
export const typeNames = {user_note:'笔记',article:'专题文章',external_resource:'外部资料'};
export const resourceTypeNames = {paper:'研究论文',article:'文章',docs:'参考文档',product:'产品介绍',git_repo:'Git 仓库'};
export const typeFilters: Record<string, string> = {...typeNames,...Object.fromEntries(Object.entries(resourceTypeNames).map(([kind,name])=>[`resource:${kind}`,name]))};
export const label = (doc: WikiDocument) => doc.doc_type==='external_resource' && doc.resource_type ? resourceTypeNames[doc.resource_type] : typeNames[doc.doc_type];
export const matchesType = (doc: WikiDocument, kind?: string) => !kind || (kind.startsWith('resource:') ? doc.doc_type==='external_resource' && doc.resource_type===kind.slice(9) : doc.doc_type===kind);
export const date = (value?: string) => value ? value.slice(0,10).replaceAll('-','.') : '日期未记录';
// 普通入口优先读译文和原文。显式版本链接、批注和已打开的标签保留各自的路由。
export function readingRoute(library:Library,doc:WikiDocument) {
  const snapshot=library.snapshots[doc.doc_id];
  const view=doc.doc_type!=='external_resource'?'source':snapshot?.translation?'translation':snapshot?'source':'';
  return {doc:doc.doc_id,view} as const;
}
export function byLatestUpdate(a:WikiDocument,b:WikiDocument) {
  if(!a.updated_at && b.updated_at)return 1;
  if(a.updated_at && !b.updated_at)return -1;
  const diff=a.updated_at && b.updated_at ? Date.parse(b.updated_at)-Date.parse(a.updated_at) : 0;
  return diff || a.title.localeCompare(b.title,'zh-CN');
}
export const fileURL = (path: string) => '/' + path.split('/').map(encodeURIComponent).join('/');
export const topicDetail = (description: string) => description.replace(/^[^：:]*[：:]\s*/, '');
export function buildLibrary(data: LibraryData): Library {
  const documents = data.documents.map(doc => ({...doc, summary:data.summaries[doc.doc_id] || '打开卡片，查看内容提要与关联资料。'}));
  const topics = data.topics.map(topic => ({...topic, name:topic.description.split(/[：:]/)[0], count:documents.filter(doc=>doc.topics.includes(topic.slug)).length}));
  const collections = [...new Set(documents.flatMap(doc=>doc.collections ?? []))]
    .sort((a,b)=>a.localeCompare(b,'zh-CN')).map(name=>({name,count:documents.filter(doc=>doc.collections?.includes(name)).length}));
  const pathRoutes = new Map<string, Route>();
  documents.forEach(doc=>{
    if(data.cards[doc.doc_id]) pathRoutes.set(data.cards[doc.doc_id],{doc:doc.doc_id});
    if(doc.doc_type !== 'external_resource') pathRoutes.set(doc.source,{doc:doc.doc_id,view:'source'});
    const snapshot=data.snapshots[doc.doc_id];
    if(snapshot) pathRoutes.set(snapshot.path,{doc:doc.doc_id,view:'source'});
    if(snapshot?.translation) pathRoutes.set(snapshot.translation.path,{doc:doc.doc_id,view:'translation'});
  });
  topics.forEach(topic=>pathRoutes.set(`wiki/topics/${topic.slug}.md`,{page:'topic',topic:topic.slug}));
  return {...data, documents, topics, collections, pathRoutes};
}
export function bodyText(text: string, card = false) {
  let body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  if(card) {const start=body.search(/^## /m); if(start>=0) body=body.slice(start);}
  return body.replace(/^\s*# [^\n]*\n/,'');
}
