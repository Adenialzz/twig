import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {LibraryPage} from './Reader';
import {library} from '../testFixtures';
import {buildLibrary} from '../library';
const json=(results:unknown)=>new Response(JSON.stringify({results}),{headers:{'Content-Type':'application/json'}});
beforeEach(()=>{Element.prototype.scrollTo=vi.fn();Element.prototype.scrollIntoView=vi.fn();});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('shows only the note excerpt and omits a preview that repeats the title',()=>{
  const data=structuredClone(library);
  data.documents[0].summary='正文预览（待整理）：今天的记录';
  data.documents[1].summary='正文预览（待整理）：相关资料';
  render(<LibraryPage library={data} route={{page:'library'}}/>);
  expect(screen.getByText('今天的记录')).toBeTruthy();
  expect(screen.queryByText(/正文预览（待整理）/)).toBeNull();
  expect(screen.getByRole('heading',{name:'相关资料'}).closest('a')?.querySelector('p')).toBeNull();
});
it('defaults to latest updates by actual instant with unknown dates last',()=>{
  const data=structuredClone(library);
  data.documents[0].updated_at='2026-10-28T09:00:00+08:00';
  data.documents[1].updated_at='2026-10-28T02:00:00Z';
  data.documents.push({...data.documents[0],doc_id:'ghi789',title:'未知更新时间',updated_at:null});
  const {rerender}=render(<LibraryPage library={data} route={{doc:'abc123'}}/>);
  const titles=()=>screen.getAllByRole('link').filter(link=>link.classList.contains('document-item')).map(link=>link.querySelector('h3')?.textContent);
  expect(titles()).toEqual(['相关资料','测试笔记','未知更新时间']);
  expect(screen.getByText('最近更新 2026.10.28')).toBeTruthy();
  expect((screen.getByRole('combobox',{name:'排列方式'}) as HTMLSelectElement).value).toBe('updated');
  expect(screen.getByText('收录于 2026.10.05')).toBeTruthy();
  expect(screen.getAllByText('更新 2026.10.28')).toHaveLength(2);
  rerender(<LibraryPage library={library} route={{doc:'abc123'}}/>);
  expect(screen.queryByText(/^最近更新 /)).toBeNull();
  expect(titles()).toEqual(['测试笔记','相关资料']);
});
it('filters article documents and opens their local original',async()=>{
  const data=structuredClone(library);
  data.documents[0]={...data.documents[0],doc_type:'article',source:'source/articles/文章.md'};
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(new Response('---\nstatus: draft\n---\n# 文章\n原文内容'))));
  render(<LibraryPage library={data} route={{type:'article',doc:'abc123',view:'source'}}/>);
  expect(await screen.findByText('原文内容')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/source/articles/%E6%96%87%E7%AB%A0.md',expect.objectContaining({cache:'no-cache'}));
  expect(screen.queryByRole('heading',{name:'相关资料',level:3})).toBeNull();
  expect(screen.getByRole('link',{name:/打开 Markdown/}).getAttribute('href')).toBe('/source/articles/%E6%96%87%E7%AB%A0.md');
  expect(screen.queryByText(/草稿或共识状态以原文元信息为准/)).toBeNull();
  expect(screen.queryByRole('combobox',{name:'按资料类型筛选'})).toBeNull();
});
it('distinguishes local and external articles in filters without repeating the type on list rows',()=>{
  const data=structuredClone(library);
  data.documents[0]={...data.documents[0],doc_type:'article',source:'source/articles/文章.md'};
  data.documents[1]={...data.documents[1],doc_type:'external_resource',resource_type:'article',topics:[],source:'https://example.com/article'};
  const {rerender}=render(<LibraryPage library={data} route={{page:'library'}}/>);
  expect(screen.getByRole('option',{name:'专题文章'})).toHaveProperty('value','article');
  expect(screen.getByRole('option',{name:'文章'})).toHaveProperty('value','resource:article');
  rerender(<LibraryPage library={data} route={{type:'article'}}/>);
  expect(screen.getByRole('heading',{name:'专题文章',level:2})).toBeTruthy();
  expect(screen.getByRole('heading',{name:'测试笔记',level:3})).toBeTruthy();
  expect(screen.queryByRole('heading',{name:'相关资料',level:3})).toBeNull();
  expect(screen.queryByRole('combobox',{name:'按资料类型筛选'})).toBeNull();
  rerender(<LibraryPage library={data} route={{type:'resource:article'}}/>);
  expect(screen.getByRole('heading',{name:'相关资料',level:3})).toBeTruthy();
  expect(screen.queryByRole('heading',{name:'测试笔记',level:3})).toBeNull();
  expect(screen.getByRole('option',{name:'全部外部资料'})).toHaveProperty('value','external_resource');
  expect(screen.queryByRole('option',{name:'专题文章'})).toBeNull();
  expect(screen.getByRole('heading',{name:'文章',level:2})).toBeTruthy();
  const item=screen.getByRole('link',{name:/相关资料/});
  expect(item.querySelector('.item-meta')?.textContent).toBe('收录 2026.10.04');
});
it('shows the translation tab only for snapshots with a registered translation',async()=>{
  const data=structuredClone(library);
  data.documents[0]={...data.documents[0],doc_type:'external_resource',source:'https://example.com/a'};
  data.snapshots={abc123:{path:'source/external/A/source.md',fetched_at:'2026-11-06T00:00:00Z'}};
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(new Response('# A\n英文原文'))));
  const {rerender}=render(<LibraryPage library={data} route={{doc:'abc123',view:'source'}}/>);
  expect(await screen.findByText('英文原文')).toBeTruthy();
  const origin=screen.getByRole('link',{name:'访问原站'});
  expect(origin.closest('[role="toolbar"]')).toBe(screen.getByRole('toolbar',{name:'阅读操作'}));
  expect(origin.getAttribute('href')).toBe(data.documents[0].source);
  expect(screen.queryByRole('link',{name:'译文'})).toBeNull();
  data.snapshots.abc123.translation={path:'source/external/A/translation.zh.md',stale:true};
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(new Response('# A\n中文正文'))));
  rerender(<LibraryPage library={data} route={{doc:'abc123',view:'translation'}}/>);
  expect(await screen.findByText('中文正文')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/source/external/A/translation.zh.md',expect.anything());
  expect(screen.getByRole('link',{name:'译文'}).className).toBe('active');
  expect(screen.getByText(/译文可能过期/)).toBeTruthy();
});
it('hides the body tab for git_repo documents without a local write-up and labels it 正文 when present',async()=>{
  const data=structuredClone(library);
  data.documents[0]={...data.documents[0],doc_type:'external_resource',resource_type:'git_repo',source:'https://github.com/example/repo'};
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(new Response('# Repo\n\n## 定位与架构概览\n概览'))));
  const {rerender}=render(<LibraryPage library={data} route={{doc:'abc123'}}/>);
  expect(await screen.findByText('概览')).toBeTruthy();
  expect(screen.queryByRole('link',{name:'正文'})).toBeNull();
  expect(screen.queryByRole('link',{name:'原文'})).toBeNull();
  expect(screen.getByRole('link',{name:'卡片'})).toBeTruthy();
  expect(screen.getByRole('link',{name:'阅读笔记'})).toBeTruthy();
  data.snapshots={abc123:{path:'source/external/Repo/source.md',fetched_at:'2026-12-21T08:00:00Z',version:'commit abcdef12',note:'按核心模块整理'}};
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(new Response('# Repo 详尽正文\n正文细节'))));
  rerender(<LibraryPage library={data} route={{doc:'abc123',view:'source'}}/>);
  expect(await screen.findByText('正文细节')).toBeTruthy();
  expect(screen.getByRole('link',{name:'正文'}).className).toBe('active');
  expect(screen.getByText(/仓库正文 · 整理于 2026\.12\.21/)).toBeTruthy();
  expect(screen.getByText('查看整理说明')).toBeTruthy();
});
it('uses server ranking and highlights the matching excerpt',async()=>{
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(json([
    {doc_id:'def456',score:2,snippet:'GRPO 去 critic',highlights:[[0,4],[7,13]]},
    {doc_id:'abc123',score:1,snippet:'GRPO',highlights:[[0,4]]},
  ]))));
  render(<LibraryPage library={library} route={{page:'library',q:'GRPO critic'}}/>);
  await screen.findByText('critic');
  const links=screen.getAllByRole('link').filter(link=>link.classList.contains('document-item'));
  expect(links.map(link=>link.querySelector('h3')?.textContent)).toEqual(['相关资料','测试笔记']);
  expect(links[0].querySelectorAll('mark')).toHaveLength(2);
  expect((screen.getByRole('combobox',{name:'排列方式'}) as HTMLSelectElement).value).toBe('relevance');
});
it('does not show stale results when the query changes, even if the old request completes late',async()=>{
  const pending:((response:Response)=>void)[]=[];
  const fetchMock=vi.fn(()=>new Promise<Response>(resolve=>pending.push(resolve)));
  vi.stubGlobal('fetch',fetchMock);
  const {rerender}=render(<LibraryPage library={library} route={{q:'old'}}/>);
  rerender(<LibraryPage library={library} route={{q:'new'}}/>);
  await act(async()=>pending[1](json([{doc_id:'def456',snippet:'new',highlights:[],score:1}])));
  await screen.findByText('new');
  await act(async()=>pending[0](json([{doc_id:'abc123',snippet:'old',highlights:[],score:1}])));
  expect(screen.queryByText('old')).toBeNull();
  expect(screen.getByText('new')).toBeTruthy();
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(2));
});
it('shows search failure instead of reporting no matches',async()=>{
  vi.stubGlobal('fetch',vi.fn(()=>Promise.reject(new Error('服务不可用'))));
  render(<LibraryPage library={library} route={{q:'RL'}}/>);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','搜索失败：服务不可用');
  expect(screen.queryByText('没有找到资料')).toBeNull();
});

it('combines collection and topic filters, shows membership and keeps ungrouped documents accessible',()=>{
  const data=buildLibrary({...library,documents:library.documents.map((doc,i)=>i===0?{...doc,collections:['dots','看山 Agent']}:doc)});
  const {rerender}=render(<LibraryPage library={data} route={{collection:'dots',topic:'agent',doc:'abc123'}}/>);
  expect(screen.getByRole('heading',{name:'测试笔记',level:3})).toBeTruthy();
  expect(screen.queryByRole('heading',{name:'相关资料',level:3})).toBeNull();
  expect(screen.getByRole('link',{name:'资料集：dots'}).getAttribute('href')).toBe('/library?collection=dots');
  expect(screen.getByRole('link',{name:'资料集：看山 Agent'}).getAttribute('href')).toBe('/library?collection=%E7%9C%8B%E5%B1%B1+Agent');
  fireEvent.change(screen.getByRole('combobox',{name:'按资料集筛选'}),{target:{value:''}});
  expect(new URLSearchParams(location.search.slice(1)).get('collection')).toBeNull();
  expect(new URLSearchParams(location.search.slice(1)).get('topic')).toBe('agent');
  rerender(<LibraryPage library={data} route={{page:'library'}}/>);
  expect(screen.getByRole('heading',{name:'相关资料',level:3})).toBeTruthy();
});

it('sends collection filters to search and discards late responses from the previous collection',async()=>{
  const data=buildLibrary({...library,documents:library.documents.map((doc,i)=>({...doc,collections:i===0?['dots']:['Codex']}))});
  const pending:((response:Response)=>void)[]=[];
  const fetchMock=vi.fn((_input:RequestInfo|URL)=>new Promise<Response>(resolve=>pending.push(resolve)));
  vi.stubGlobal('fetch',fetchMock);
  const {rerender}=render(<LibraryPage library={data} route={{q:'memory',collection:'dots'}}/>);
  rerender(<LibraryPage library={data} route={{q:'memory',collection:'Codex'}}/>);
  expect(new URL(String(fetchMock.mock.calls[0][0]),location.origin).searchParams.get('collection')).toBe('dots');
  expect(new URL(String(fetchMock.mock.calls[1][0]),location.origin).searchParams.get('collection')).toBe('Codex');
  await act(async()=>pending[1](json([{doc_id:'def456',snippet:'Codex result',highlights:[],score:1}])));
  await screen.findByText('Codex result');
  await act(async()=>pending[0](json([{doc_id:'abc123',snippet:'dots result',highlights:[],score:1}])));
  expect(screen.queryByText('dots result')).toBeNull();
});

it('shows active search scope and lets user switch to full-library search while keeping the query',async()=>{
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(json([]))));
  render(<LibraryPage library={library} route={{page:'library',type:'user_note',q:'Behind Video Generation'}}/>);
  expect(screen.getByRole('heading',{name:'在「笔记」中搜索',level:2})).toBeTruthy();
  expect(screen.getByText('仅搜「笔记」')).toBeTruthy();
  expect(await screen.findByText('当前仅在「笔记」中搜索。')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'在全部资料中搜索'}));
  const params=new URLSearchParams(location.search.slice(1));
  expect(params.get('q')).toBe('Behind Video Generation');
  expect(params.get('type')).toBeNull();
  expect(params.get('topic')).toBeNull();
  expect(params.get('collection')).toBeNull();
});
