import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {NoteForm} from './NoteForm';
import {LibraryPage} from './Reader';
import {annotationDestination} from './RecentAnnotations';
import {library} from '../testFixtures';

const created={doc_id:'abc123',title:'自己的总结',source:'source/notes/自己的总结-abc123.md',revision:'r1'};
const response=(data:unknown)=>({ok:true,json:async()=>data});
beforeEach(()=>localStorage.setItem('wiki.editorMode','source'));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers();sessionStorage.clear();history.replaceState(null,'','/');});
it('saves a personal note and opens it in the notes list',async()=>{
  const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>created});
  vi.stubGlobal('fetch',fetch);const refresh=vi.fn().mockResolvedValue(undefined);
  render(<NoteForm refresh={refresh} route={{collection:'看山 Agent'}}/>);
  fireEvent.change(screen.getByLabelText('标题（可选）'),{target:{value:'自己的总结'}});
  fireEvent.change(screen.getByLabelText('添加资料集'),{target:{value:'dots'}});
  fireEvent.keyDown(screen.getByLabelText('添加资料集'),{key:'Enter'});
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'我对这个问题的理解'}});
  fireEvent.click(screen.getByRole('button',{name:'完成'}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  const [path,request]=fetch.mock.calls[0];expect(path).toBe('/api/notes');
  expect(JSON.parse(request.body)).toEqual({title:'自己的总结',content:'我对这个问题的理解',collections:['看山 Agent','dots'],draft_id:expect.any(String)});
  expect(sessionStorage.getItem('wiki.noteDraft')).toBeNull();
  expect(location.pathname+location.search).toBe('/doc/abc123/source');
  expect(history.state.twig).toMatchObject({type:'user_note',saved:'1'});
});
it('retains a failed draft and does not duplicate a saved record on refresh retry',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:false,json:async()=>({error:'正在执行任务'})})
    .mockResolvedValue({ok:true,json:async()=>created});
  vi.stubGlobal('fetch',fetch);
  const refresh=vi.fn().mockRejectedValueOnce(new Error('离线')).mockResolvedValue(undefined);
  render(<NoteForm refresh={refresh}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'先保存这一句'}});
  fireEvent.click(screen.getByRole('button',{name:'完成'}));
  await screen.findByRole('alert');expect(sessionStorage.getItem('wiki.noteDraft')).toContain('先保存这一句');
  fireEvent.click(screen.getByRole('button',{name:'完成'}));
  await screen.findByRole('button',{name:'刷新并打开'});
  fireEvent.click(screen.getByRole('button',{name:'刷新并打开'}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(2));expect(fetch).toHaveBeenCalledTimes(2);
});
it('uses the corrected quick note after validation rejects the first attempt',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:false,status:400,json:async()=>({error:'请填写标题之外的正文。'})})
    .mockResolvedValue(response(created));
  vi.stubGlobal('fetch',fetch);
  const quick={onClose:vi.fn(),onBusy:vi.fn()};
  render(<NoteForm quick={quick} refresh={async()=>{}}/>);
  const body=screen.getByLabelText('正文');
  fireEvent.change(body,{target:{value:'# 自己的总结'}});
  fireEvent.click(screen.getByRole('button',{name:'保存笔记'}));
  await screen.findByRole('alert');
  fireEvent.change(body,{target:{value:'修正后的正文'}});
  fireEvent.keyDown(body,{key:'Enter',ctrlKey:true});
  await waitFor(()=>expect(quick.onClose).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[1][1].body).content).toBe('修正后的正文');
});
it('autosaves one record and flushes newer input before completing',async()=>{
  let complete!:(value:unknown)=>void;
  const fetch=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}))
    .mockResolvedValue(response({...created,body:'第二版',revision:'r2'}));
  vi.stubGlobal('fetch',fetch);const refresh=vi.fn().mockResolvedValue(undefined);
  render(<NoteForm refresh={refresh} library={library}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'第一版'}});
  await waitFor(()=>expect(fetch).toHaveBeenCalledOnce(),{timeout:2500});
  expect((screen.getByLabelText('正文') as HTMLTextAreaElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'第二版'}});
  fireEvent.click(screen.getByText('完成'));
  expect(refresh).not.toHaveBeenCalled();
  await act(async()=>complete(response(created)));
  await waitFor(()=>expect(location.pathname+location.search).toBe('/doc/abc123/source'));
  expect(fetch.mock.calls.map(([path])=>path)).toEqual(['/api/notes','/api/source']);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({doc_id:'abc123',title:created.title,body:'第二版',collections:[],revision:'r1'});
  expect(refresh).toHaveBeenCalledOnce();
});
it('recovers a lost creation response with the same draft ID and saves subsequent edits',async()=>{
  const fetch=vi.fn().mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce(response(created))
    .mockResolvedValue(response({...created,body:'补充的正文',revision:'r2'}));
  vi.stubGlobal('fetch',fetch);
  const refresh=vi.fn().mockResolvedValue(undefined);
  const first=render(<NoteForm refresh={refresh}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'最初的正文'}});
  fireEvent.click(screen.getByText('完成'));
  await screen.findByRole('alert');
  const request=JSON.parse(fetch.mock.calls[0][1].body);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'补充的正文'}});
  first.unmount();
  render(<NoteForm refresh={refresh}/>);
  expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toBe('补充的正文');
  fireEvent.click(screen.getByText('完成'));
  await waitFor(()=>expect(location.pathname).toContain('/doc/abc123'));
  expect(fetch.mock.calls.map(([path])=>path)).toEqual(['/api/notes','/api/notes','/api/source']);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(request);
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({doc_id:'abc123',body:'补充的正文',revision:'r1'});
});
it('recovers a lost creation response before saving a subsequently emptied draft',async()=>{
  const fetch=vi.fn().mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce(response(created))
    .mockResolvedValue(response({...created,body:'',revision:'r2'}));
  vi.stubGlobal('fetch',fetch);
  const refresh=vi.fn().mockResolvedValue(undefined),first=render(<NoteForm refresh={refresh}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'最初的正文'}});fireEvent.click(screen.getByText('完成'));
  await screen.findByRole('alert');const request=JSON.parse(fetch.mock.calls[0][1].body);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:''}});first.unmount();
  render(<NoteForm refresh={refresh}/>);fireEvent.click(screen.getByText('完成'));
  await waitFor(()=>expect(location.pathname).toContain('/doc/abc123'));
  expect(fetch.mock.calls.map(([path])=>path)).toEqual(['/api/notes','/api/notes','/api/source']);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(request);
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({doc_id:'abc123',body:'',revision:'r1'});
  expect(sessionStorage.getItem('wiki.noteDraft')).toBeNull();
});
it('waits for the first save before persisting an emptied draft and completing',async()=>{
  let complete!:(value:unknown)=>void;
  const fetch=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}))
    .mockResolvedValue(response({...created,body:'',revision:'r2'}));
  vi.stubGlobal('fetch',fetch);
  history.replaceState(null,'','/note-new');
  render(<NoteForm refresh={vi.fn().mockResolvedValue(undefined)}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'第一版'}});
  await waitFor(()=>expect(fetch).toHaveBeenCalledOnce(),{timeout:2500});
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:''}});
  fireEvent.click(screen.getByText('完成'));
  expect(location.pathname+location.search).toBe('/note-new');
  expect(screen.queryByRole('alert')).toBeNull();
  await act(async()=>complete(response(created)));
  await waitFor(()=>expect(location.pathname+location.search).toBe('/doc/abc123/source'));
  expect(fetch.mock.calls.map(([path])=>path)).toEqual(['/api/notes','/api/source']);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({doc_id:'abc123',body:'',revision:'r1'});
});
it('resumes unsaved changes to an already created note after remount',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(response(created)).mockResolvedValue(response({...created,body:'继续写',revision:'r2'}));
  vi.stubGlobal('fetch',fetch);const refresh=vi.fn().mockResolvedValue(undefined);
  const view=render(<NoteForm refresh={refresh}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'第一版'}});
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce(),{timeout:2500});
  await waitFor(()=>expect(JSON.parse(sessionStorage.getItem('wiki.noteDraft')!).document.doc_id).toBe('abc123'));
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'继续写'}});
  view.unmount();
  render(<NoteForm refresh={refresh}/>);
  fireEvent.click(screen.getByText('完成'));
  await waitFor(()=>expect(location.pathname).toContain('/doc/abc123'));
  expect(fetch.mock.calls.map(([path])=>path)).toEqual(['/api/notes','/api/source']);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({doc_id:'abc123',body:'继续写',revision:'r1'});
});
it('does not create a blank note or save while only a title is being entered',async()=>{
  vi.useFakeTimers();const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  render(<NoteForm refresh={vi.fn()}/>);
  fireEvent.change(screen.getByLabelText('标题（可选）'),{target:{value:'待写'}});
  fireEvent.blur(screen.getByLabelText('标题（可选）'));
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
  expect(fetch).not.toHaveBeenCalled();expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(screen.getByLabelText('标题（可选）'),{target:{value:''}});
  fireEvent.click(screen.getByText('完成'));
  expect(fetch).not.toHaveBeenCalled();expect(sessionStorage.getItem('wiki.noteDraft')).toBeNull();
});
it('shows discard only after a save error and does not autosave discarded input when refreshing fails',async()=>{
  vi.useFakeTimers();
  const fetch=vi.fn().mockResolvedValueOnce({ok:false,json:async()=>({error:'离线'})});
  vi.stubGlobal('fetch',fetch);
  vi.spyOn(window,'confirm').mockReturnValue(true);
  render(<NoteForm refresh={vi.fn().mockRejectedValue(new Error('离线'))}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'放弃这一句'}});
  expect(screen.queryByText('放弃未保存修改')).toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('放弃未保存修改'));
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
  expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toBe('');
  expect(screen.getByRole('alert').textContent).toContain('刷新失败');
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('returns directly when clean and confirms when dirty on back button',()=>{
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  history.replaceState(null,'','/note-new');
  render(<NoteForm refresh={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  expect(confirm).not.toHaveBeenCalled();
  expect(location.pathname+location.search).toBe('/library');

  history.replaceState(null,'','/note-new');
  cleanup();
  render(<NoteForm refresh={vi.fn()}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'未保存草稿'}});
  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  expect(confirm).toHaveBeenCalledOnce();
  expect(location.pathname+location.search).toBe('/note-new');
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  expect(location.pathname+location.search).toBe('/library');
});
it('opens note cards by default and allows switching to the original',async()=>{
  HTMLElement.prototype.scrollTo=vi.fn();HTMLElement.prototype.scrollIntoView=vi.fn();
  const data=structuredClone(library),doc=data.documents[0];
  doc.doc_type='user_note';doc.source='source/notes/想法.md';doc.topics=[];
  const fetch=vi.fn().mockImplementation(async(path:string)=>path.startsWith('/api/annotations')?{ok:true,json:async()=>[]}:{ok:true,text:async()=>path.startsWith('/wiki/cards/')?'# 想法\n\n## TL;DR\n卡片观点总结':'# 想法\n\n短正文'});
  vi.stubGlobal('fetch',fetch);
  const view=render(<LibraryPage library={data} route={{doc:doc.doc_id,type:'user_note'}}/>);
  await screen.findByText('卡片观点总结');
  expect(fetch.mock.calls.some(([path])=>path==='/wiki/cards/abc123-test.md')).toBe(true);
  expect(screen.getByRole('link',{name:'知识卡片'}).className).toBe('active');
  expect(fetch.mock.calls.some(([path])=>path.startsWith('/source/notes/'))).toBe(false);
  expect(annotationDestination(`doc:${doc.doc_id}:card`,data).route?.view).toBe('');
  view.rerender(<LibraryPage library={data} route={{doc:doc.doc_id,type:'user_note',view:'source'}}/>);
  await screen.findByText('短正文');
  expect(screen.getByRole('link',{name:'原文'}).className).toBe('active');
});
it('moves focus to body start on title Enter and handles Ctrl+S / Ctrl+Enter and save state text',async()=>{
  let resolveSave!:(value:unknown)=>void;
  const fetch=vi.fn()
    .mockImplementationOnce(()=>new Promise(resolve=>{resolveSave=resolve;}))
    .mockResolvedValueOnce({ok:false,json:async()=>({error:'写入失败'})});
  vi.stubGlobal('fetch',fetch);
  const refresh=vi.fn().mockResolvedValue(undefined);
  render(<NoteForm refresh={refresh}/>);

  expect(screen.getByText('已保存')).toBeTruthy();
  const title=screen.getByLabelText('标题（可选）') as HTMLInputElement;
  const body=screen.getByLabelText('正文') as HTMLTextAreaElement;
  fireEvent.change(title,{target:{value:'新标题'}});
  title.focus();
  fireEvent.keyDown(title,{key:'Enter',isComposing:true});
  expect(document.activeElement).toBe(title);
  expect(fetch).not.toHaveBeenCalled();

  fireEvent.keyDown(title,{key:'Enter'});
  expect(document.activeElement).toBe(body);
  expect(body.selectionStart).toBe(0);
  expect(fetch).not.toHaveBeenCalled();

  fireEvent.change(body,{target:{value:'第一段内容'}});
  expect(screen.getByText('编辑中…')).toBeTruthy();

  const saveEvent=new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true});
  body.dispatchEvent(saveEvent);
  expect(saveEvent.defaultPrevented).toBe(true);
  await waitFor(()=>expect(screen.getByText('正在保存…')).toBeTruthy());
  expect(location.pathname).not.toContain('/doc/abc123');

  await act(async()=>resolveSave(response(created)));
  await waitFor(()=>expect(screen.getByText(/^已保存 · \d{2}:\d{2}$/)).toBeTruthy());
  expect(location.pathname).not.toContain('/doc/abc123');

  fireEvent.change(body,{target:{value:'失败测试'}});
  fireEvent.keyDown(body,{key:'Enter',ctrlKey:true});
  await waitFor(()=>expect(screen.getByText('保存失败')).toBeTruthy());
  expect(screen.getByRole('alert').textContent).toContain('写入失败');
});
it('finishes and leaves on Ctrl+Enter from title or body',async()=>{
  const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>created});
  vi.stubGlobal('fetch',fetch);const refresh=vi.fn().mockResolvedValue(undefined);
  render(<NoteForm refresh={refresh}/>);
  fireEvent.change(screen.getByLabelText('标题（可选）'),{target:{value:'自己的总结'}});
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'快捷完成'}});
  fireEvent.keyDown(screen.getByLabelText('标题（可选）'),{key:'Enter',ctrlKey:true});
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(location.pathname).toContain('/doc/abc123');
});

it('does not retry 4xx/409 errors and hides reload on agent-busy 409',async()=>{
  vi.useFakeTimers();
  const fetch=vi.fn(async()=>({ok:false,status:409,json:async()=>({error:'Agent 正在执行任务，请在任务结束后保存笔记。'})}));
  vi.stubGlobal('fetch',fetch);
  render(<NoteForm refresh={vi.fn()}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'内容'}});
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByText('保存失败')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'载入最新版本'})).toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('limits background network retries to two attempts and surfaces 保存失败',async()=>{
  vi.useFakeTimers();
  const fetch=vi.fn().mockRejectedValue(new Error('网络断开'));
  vi.stubGlobal('fetch',fetch);
  render(<NoteForm refresh={vi.fn()}/>);
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'重试内容'}});
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByText('正在重试…')).toBeTruthy();
  await act(async()=>{await vi.advanceTimersByTimeAsync(500);});
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(screen.getByText('正在重试…')).toBeTruthy();
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(screen.getByText('保存失败')).toBeTruthy();
});
