import {useState} from 'react';
import {ReaderTabs} from './ReaderTabs';
import {Journal} from './Journal';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {LibraryPage} from './Reader';
import {library} from '../testFixtures';
import {useRoute} from '../route';

function Page(){
  const [collapsed,setCollapsed]=useState(true);
  return <ReaderTabs collapsed={collapsed} setCollapsed={setCollapsed} library={library} route={useRoute()} render={route=>route.page==='journal'
    ?<Journal library={library} id={route.doc} newEntry={route.mode==='new'}/>
    :<LibraryPage library={library} route={route}/>}/>;
}
function toggleList(){
  fireEvent.keyDown(document.body,{key:']'});
}
beforeEach(()=>{
  history.replaceState(null,'','/doc/abc123/source');
  Element.prototype.scrollTo=vi.fn();
  Element.prototype.scrollIntoView=vi.fn();
  localStorage.setItem('wiki.editorMode','source');
  vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
    if(url.startsWith('/api/summary'))return init?.method==='POST'
      ?Response.json({error:'保存失败'},{status:409}):Response.json({body:'笔记内容',revision:'r1'});
    return new Response('原文内容');
  }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear();});
it('opens the topic guide from a filtered list with no active document',async()=>{
  history.replaceState(null,'','/library?topic=agent');
  render(<Page/>);
  fireEvent.click(screen.getByRole('link',{name:/主题脉络/}));
  await screen.findByRole('heading',{name:'Agent 工程',level:1});
  expect(location.pathname+location.search).toBe('/topic/agent');
  expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
});
it('keeps source scroll and note selection across tabs and retains unsaved notes on failed close',async()=>{
  render(<Page/>);
  await screen.findByText('原文内容');
  const pane=document.getElementById('reader')!;
  pane.scrollTop=123;
  fireEvent.click(screen.getByText('阅读笔记'),{metaKey:true});
  fireEvent.click(await screen.findByRole("button",{name:"编辑阅读笔记"}));
  const editor=await screen.findByLabelText('阅读笔记正文') as HTMLTextAreaElement;
  fireEvent.change(editor,{target:{value:'新笔记'}});
  editor.setSelectionRange(1,1);
  fireEvent.keyDown(window,{metaKey:true,altKey:true,key:'ArrowLeft'});
  expect(document.getElementById('reader')).toBe(pane);
  expect(pane.scrollTop).toBe(123);
  fireEvent.keyDown(window,{metaKey:true,altKey:true,key:'ArrowRight'});
  expect(screen.getByLabelText('阅读笔记正文')).toBe(editor);
  expect(editor.selectionStart).toBe(1);
  fireEvent.keyDown(window,{altKey:true,code:'KeyW'});
  await waitFor(()=>expect(fetch).toHaveBeenCalledWith('/api/summary',expect.objectContaining({method:'POST'})));
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  expect(editor.value).toBe('新笔记');
});
it('restores tabs on remount and closes the selected reference',()=>{
  const page=render(<Page/>);
  toggleList();
  fireEvent.click(screen.getByRole('heading',{name:'相关资料',level:3}),{metaKey:true});
  expect(location.pathname).toContain('/doc/def456');
  expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
  page.unmount();
  render(<Page/>);
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  fireEvent.keyDown(window,{altKey:true,code:'KeyW'});
  expect(screen.getAllByRole('tab')).toHaveLength(1);
  expect(location.pathname+location.search).toBe('/doc/abc123/source');
});

it('opens journal links in the workspace and saves a background draft before closing',async()=>{
  const entries=[
    {id:'first',title:'甲随笔',preview:'内容',modified:1},
    {id:'second',title:'乙随笔',preview:'内容',modified:1},
  ];
  const requests=vi.fn(async(url:string,init?:RequestInit)=>{
    if(url==='/api/journal'&&!init?.method)return Response.json(entries);
    if(url.startsWith('/api/journal')){
      const id=init?.method==='POST'?JSON.parse(String(init.body)).id:new URL(url,location.origin).searchParams.get('id');
      return Response.json({title:entries.find(entry=>entry.id===id)!.title,body:'内容',revision:'r1'});
    }
    return new Response('原文内容');
  });
  vi.stubGlobal('fetch',requests);
  render(<><a href="/journal/first">打开随笔</a><a href="/journal">随笔列表</a><Page/></>);
  fireEvent.click(screen.getByText('打开随笔'),{metaKey:true});
  fireEvent.click(await screen.findByRole('button',{name:'编辑随笔'}));
  const editor=await screen.findByLabelText('随笔正文');
  fireEvent.change(editor,{target:{value:'随笔草稿'}});
  fireEvent.click(screen.getByText('随笔列表'),{metaKey:true});
  const link=await screen.findByRole('link',{name:/乙随笔/});
  expect(link.getAttribute('href')).toBe('/journal/second');
  expect(fireEvent.click(link,{metaKey:true})).toBe(false);
  await screen.findByRole('tab',{name:'随笔 · 乙随笔'});
  expect(screen.queryByRole('region',{name:'随笔列表'})).toBeNull();
  expect(screen.getAllByRole('tab')).toHaveLength(3);
  fireEvent.click(screen.getByRole('tab',{name:'随笔 · 甲随笔'}));
  expect(screen.getByLabelText('随笔正文')).toBe(editor);
  fireEvent.click(screen.getByRole('tab',{name:/原文 ·/}));
  fireEvent.click(screen.getByRole('button',{name:'关闭 随笔 · 甲随笔'}));
  await waitFor(()=>expect(screen.getAllByRole('tab')).toHaveLength(2));
  expect(requests).toHaveBeenCalledWith('/api/journal',expect.objectContaining({method:'POST',body:expect.stringContaining('随笔草稿')}));
  expect(location.pathname+location.search).toBe('/doc/abc123/source');
});

it('keeps one sidebar and preserves its filters across tab changes and closing the last document',async()=>{
  render(<Page/>);
  toggleList();
  const list=screen.getByRole('region',{name:'资料列表'});
  const first=document.getElementById('reader');
  fireEvent.click(screen.getByRole('heading',{name:'相关资料',level:3}),{metaKey:true});
  toggleList();
  const historyLength=history.length;
  fireEvent.change(screen.getByLabelText('按资料类型筛选'),{target:{value:'article'}});
  await screen.findByRole('heading',{name:'专题文章',level:2});
  expect(location.pathname).toBe('/doc/def456');
  expect(history.length).toBe(historyLength);
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  toggleList();
  fireEvent.click(screen.getByRole('tab',{name:/原文 ·/}));
  expect(document.getElementById('reader')).toBe(first);
  toggleList();
  expect(screen.getByRole('region',{name:'资料列表'})).toBe(list);
  expect(screen.getByRole('heading',{name:'专题文章',level:2})).toBeTruthy();
  fireEvent.keyDown(window,{altKey:true,code:'KeyW'});
  fireEvent.keyDown(window,{altKey:true,code:'KeyW'});
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.getByRole('heading',{name:'知识总览'})).toBeTruthy();
  const search=screen.getByRole('searchbox',{name:'搜索知识库'});
  expect(screen.getByRole('button',{name:'最近阅读',pressed:true})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'待整理'}));
  expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
  expect(location.pathname+location.search).toBe('/articles');
  toggleList();
  expect(screen.getByRole('heading',{name:'专题文章',level:2})).toBeTruthy();
  expect(screen.getByRole('searchbox',{name:'搜索知识库'})).not.toBe(search);
  expect(search.closest('[inert]')).toBeTruthy();
  toggleList();
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.getByRole('button',{name:'待整理',pressed:true})).toBeTruthy();
  expect(screen.getByRole('searchbox',{name:'搜索知识库'})).toBe(search);
});
