import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {NoteForm} from './NoteForm';
import {LibraryPage} from './Reader';
import {useRoute} from '../route';
import {ReaderTabs} from './ReaderTabs';
import {useState} from 'react';
import {library} from '../testFixtures';

const source={title:'测试笔记',source:'source/notes/test.md',body:'原始正文',revision:'hash1',text:'# 标题\n原始正文'};
beforeEach(()=>localStorage.setItem('wiki.editorMode','source'));
afterEach(()=>{cleanup();sessionStorage.clear();vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers();history.replaceState(null,'','/');});
function editor(refresh=vi.fn().mockResolvedValue(undefined)){
  return <NoteForm docId="abc123" library={library} refresh={refresh}/>;
}
it('previews Markdown and preserves input after a conflict',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>source})
    .mockResolvedValue({ok:false,json:async()=>({error:'原文已被修改'})});
  vi.stubGlobal('fetch',fetch);
  render(editor());
  fireEvent.change(await screen.findByLabelText('正文'),{target:{value:'**新正文**'}});
  fireEvent.change(screen.getByLabelText('标题'),{target:{value:'新的标题'}});
  fireEvent.click(screen.getByText('预览'));
  expect(screen.getByText('新正文').tagName).toBe('STRONG');
  expect(document.querySelector('.editor-preview h1')).toBeNull();
  fireEvent.click(screen.getByText('源码'));
  fireEvent.click(screen.getByText('完成'));
  expect((await screen.findByRole('alert')).textContent).toContain('原文已被修改');
  expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toBe('**新正文**');
  expect((screen.getByLabelText('标题') as HTMLInputElement).value).toBe('新的标题');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({doc_id:'abc123',revision:'hash1',title:'新的标题',body:'**新正文**',collections:[]});
});
it('retries refresh without saving twice',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>source})
    .mockResolvedValue({ok:true,json:async()=>({...source,body:'新正文',text:'# 标题\n新正文',revision:'hash2'})});
  vi.stubGlobal('fetch',fetch);
  const saved=vi.fn().mockRejectedValueOnce(new Error('刷新失败')).mockResolvedValue(undefined);
  render(editor(saved));
  fireEvent.change(await screen.findByLabelText('正文'),{target:{value:'新正文'}});
  fireEvent.click(screen.getByText('完成'));
  fireEvent.click(await screen.findByText('刷新并打开'));
  await waitFor(()=>expect(saved).toHaveBeenCalledTimes(2));
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('autosaves an emptied existing note and completes without another write',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>source})
    .mockResolvedValue({ok:true,json:async()=>({...source,body:'',revision:'hash2'})});
  vi.stubGlobal('fetch',fetch);render(editor());
  await waitFor(()=>expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toBe(source.body));
  vi.useFakeTimers();fireEvent.change(screen.getByLabelText('正文'),{target:{value:''}});
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
  expect(fetch).toHaveBeenCalledTimes(2);expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({body:'',revision:'hash1'});
  await act(async()=>fireEvent.click(screen.getByText('完成')));
  expect(location.pathname+location.search).toBe('/doc/abc123/source');expect(fetch).toHaveBeenCalledTimes(2);expect(screen.queryByRole('alert')).toBeNull();
});
it('autosaves the body while holding title changes until blur',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>source})
    .mockResolvedValueOnce({ok:true,json:async()=>({...source,body:'新正文',revision:'hash2'})})
    .mockResolvedValueOnce({ok:true,json:async()=>({...source,title:'新的标题',body:'新正文',revision:'hash3'})});
  vi.stubGlobal('fetch',fetch);
  render(editor());
  await waitFor(()=>expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toBe(source.body));
  vi.useFakeTimers();
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'新正文'}});
  fireEvent.change(screen.getByLabelText('标题'),{target:{value:'新的标题'}});
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({title:'测试笔记',body:'新正文',revision:'hash1'});
  expect((screen.getByLabelText('标题') as HTMLInputElement).value).toBe('新的标题');
  fireEvent.blur(screen.getByLabelText('标题'));
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({title:'新的标题',body:'新正文',revision:'hash2'});
});
it('guards route changes, reload and back button while dirty, and shows discard only on error',async()=>{
  const fetch=vi.fn(async(_url:string,options?:RequestInit)=>options?.method==='POST'
    ?{ok:false,json:async()=>({error:'保存冲突'})}
    :{ok:true,json:async()=>source});
  vi.stubGlobal('fetch',fetch);
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  function Host(){const route=useRoute();return <><span data-testid="route">{route.doc||'home'}</span>{editor()}</>;}
  history.replaceState(null,'','/doc/abc123/edit');
  render(<Host/>);
  const body=await screen.findByLabelText('正文');
  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  expect(confirm).not.toHaveBeenCalled();
  expect(location.pathname+location.search).toBe('/doc/abc123/source');

  history.replaceState(null,'','/doc/abc123/edit');
  cleanup();render(<Host/>);
  fireEvent.change(await screen.findByLabelText('正文'),{target:{value:'未保存'}});
  expect(screen.queryByText('放弃未保存修改')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  expect(confirm).toHaveBeenCalledOnce();
  expect(location.pathname+location.search).toBe('/doc/abc123/edit');
  history.replaceState(null,'','/doc/def456');
  fireEvent(window,new PopStateEvent('popstate'));
  expect(location.pathname+location.search).toBe('/doc/abc123/edit');
  expect(screen.getByTestId('route').textContent).toBe('abc123');
  const event=new Event('beforeunload',{cancelable:true});
  window.dispatchEvent(event);expect(event.defaultPrevented).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'完成'}));
  await screen.findByRole('alert');
  expect(screen.getByText('放弃未保存修改')).toBeTruthy();
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByText('放弃未保存修改'));
  await waitFor(()=>expect(location.pathname+location.search).toBe('/doc/abc123/source'));
});
it('offers editing only for personal notes',()=>{
  HTMLElement.prototype.scrollTo=vi.fn();HTMLElement.prototype.scrollIntoView=vi.fn();
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>[]}));
  const data=structuredClone(library);
  const view=render(<LibraryPage library={data} route={{doc:'abc123'}}/>);
  expect(screen.getByRole('button',{name:'编辑原文'})).toBeTruthy();
  data.documents[0].doc_type='external_resource';
  view.rerender(<LibraryPage library={data} route={{doc:'abc123'}}/>);
  expect(screen.queryByRole('button',{name:'编辑原文'})).toBeNull();
});
it('saves from the card and opens the updated source without a leave warning',async()=>{
  HTMLElement.prototype.scrollTo=vi.fn();HTMLElement.prototype.scrollIntoView=vi.fn();
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  let text=source.text;
  vi.stubGlobal('fetch',vi.fn().mockImplementation(async(path:string,options?:RequestInit)=>{
    if(path.startsWith('/api/annotations'))return {ok:true,json:async()=>[]};
    if(path.startsWith('/api/source')){
      if(options?.method==='POST')text='# 标题\n已保存的新正文';
      return {ok:true,json:async()=>options?.method==='POST'?{...source,body:'已保存的新正文',text,revision:'hash2'}:source};
    }
    return {ok:true,text:async()=>text};
  }));
  const refresh=vi.fn().mockResolvedValue(undefined);
  function Host(){
    const route=useRoute(),[collapsed,setCollapsed]=useState(true);
    return route.page==='source-edit'?<NoteForm route={route} library={library} docId={route.doc} refresh={refresh}/>
      :<ReaderTabs route={route} library={library} collapsed={collapsed} setCollapsed={setCollapsed}
        render={sidebar=><LibraryPage library={library} route={sidebar}/>}/>;
  }
  history.replaceState(null,'','/notes?sort=title');
  render(<Host/>);
  fireEvent.click(screen.getByRole('heading',{level:3,name:'测试笔记'}));
  expect(location.pathname).toBe('/doc/abc123/source');
  fireEvent.click(screen.getByRole('link',{name:'卡片'}));
  expect(location.pathname+location.search).toBe('/doc/abc123');
  fireEvent.click(screen.getByRole('button',{name:'编辑原文'}));
  fireEvent.change(await screen.findByLabelText('正文'),{target:{value:'已保存的新正文'}});
  fireEvent.keyDown(screen.getByLabelText('正文'),{key:'Escape'});
  expect(location.pathname+location.search).toBe('/doc/abc123/edit');
  fireEvent.keyDown(screen.getByLabelText('正文'),{key:'Enter',ctrlKey:true});
  await screen.findByText('原文已更新，卡片待整理。');
  await screen.findByText('已保存的新正文');
  expect(location.pathname+location.search).toBe('/doc/abc123/source');
  fireEvent.keyDown(document.body,{key:']'});
  expect(screen.getByRole('heading',{level:2,name:'笔记'})).toBeTruthy();
  expect(screen.getByText('标题排序').getAttribute('aria-pressed')).toBe('true');
  expect(refresh).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
});
