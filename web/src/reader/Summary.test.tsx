import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {FloatingSummary,Summary} from './Summary';
import {library} from '../testFixtures';

beforeEach(()=>localStorage.setItem('wiki.editorMode','source'));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers();});
async function setup(fetcher:ReturnType<typeof vi.fn>,onDocumentUpdated?: (docId:string, updatedAt:string)=>void){
  vi.stubGlobal('fetch',fetcher);
  const target=document.createElement('div');document.body.append(target);
  const view=render(<Summary docId="abc" library={library} target={target} onDocumentUpdated={onDocumentUpdated}/>);
  fireEvent.click(await view.findByRole('button',{name:'编辑阅读笔记'}));
  return {...view,target};
}
it('previews, saves and reads the saved summary when reopened',async()=>{
  const updatedAt='2026-11-20T10:00:55.123+00:00';
  const onDocumentUpdated=vi.fn();
  const fetcher=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({body:'已有总结',revision:'r1'})})
    .mockResolvedValueOnce({ok:true,json:async()=>({body:'**新理解**',revision:'r2',updated_at:updatedAt})})
    .mockResolvedValueOnce({ok:true,json:async()=>({body:'**新理解**',revision:'r2'})});
  const view=await setup(fetcher,onDocumentUpdated);
  await waitFor(()=>expect((view.getByLabelText('阅读笔记正文') as HTMLTextAreaElement).value).toBe('已有总结'));
  fireEvent.change(view.getByLabelText('阅读笔记正文'),{target:{value:'**新理解**'}});
  fireEvent.click(view.getByText('预览阅读笔记'));
  expect(view.getByText('新理解').tagName).toBe('STRONG');
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2),{timeout:2500});
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({doc_id:'abc',body:'**新理解**',revision:'r1'});
  fireEvent.click(view.getByText('完成'));
  await waitFor(()=>expect(view.queryByRole('region',{name:'编辑阅读笔记'})).toBeNull());
  expect(onDocumentUpdated).toHaveBeenCalledExactlyOnceWith('abc',updatedAt);
  fireEvent.click(await view.findByRole('button',{name:'编辑阅读笔记'}));
  await waitFor(()=>expect((view.getByLabelText('阅读笔记正文') as HTMLTextAreaElement).value).toBe('**新理解**'));
  view.target.remove();
});
it('keeps the draft after conflict and asks before discarding it',async()=>{
  const view=await setup(vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({body:'旧总结',revision:'r1'})})
    .mockResolvedValueOnce({ok:false,json:async()=>({error:'总结已在其他页面修改'})}));
  await waitFor(()=>expect((view.getByLabelText('阅读笔记正文') as HTMLTextAreaElement).value).toBe('旧总结'));
  fireEvent.change(view.getByLabelText('阅读笔记正文'),{target:{value:'未保存的理解'}});
  fireEvent.click(view.getByText('完成'));
  await waitFor(()=>expect(view.getByRole('alert').textContent).toContain('其他页面修改'));
  expect((view.getByLabelText('阅读笔记正文') as HTMLTextAreaElement).value).toBe('未保存的理解');
  expect(view.getByRole('region',{name:'编辑阅读笔记'})).toBeTruthy();
  const unload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  fireEvent.click(view.getByText('放弃未保存修改'));
  expect(confirm).toHaveBeenCalled();expect(view.getByRole('region',{name:'编辑阅读笔记'})).toBeTruthy();
  confirm.mockReturnValue(true);
  fireEvent.click(view.getByText('放弃未保存修改'));
  expect(view.queryByRole('region',{name:'编辑阅读笔记'})).toBeNull();
  view.target.remove();
});

it('flushes edits made during an in-flight save before closing',async()=>{
  let complete!:(value:unknown)=>void;
  const fetcher=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({body:'旧总结',revision:'r1'})})
    .mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}))
    .mockResolvedValueOnce({ok:true,json:async()=>({body:'更新的理解',revision:'r3'})});
  const view=await setup(fetcher);
  await waitFor(()=>expect((view.getByLabelText('阅读笔记正文') as HTMLTextAreaElement).value).toBe('旧总结'));
  fireEvent.change(view.getByLabelText('阅读笔记正文'),{target:{value:'第一版理解'}});
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2),{timeout:2500});
  expect((view.getByLabelText('阅读笔记正文') as HTMLTextAreaElement).disabled).toBe(false);
  fireEvent.change(view.getByLabelText('阅读笔记正文'),{target:{value:'更新的理解'}});
  fireEvent.click(view.getByText('完成'));
  await act(async()=>complete({ok:true,json:async()=>({body:'第一版理解',revision:'r2'})}));
  await waitFor(()=>expect(view.queryByRole('region',{name:'编辑阅读笔记'})).toBeNull());
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({doc_id:'abc',body:'更新的理解',revision:'r2'});
  view.target.remove();
});
it('retries after a failed write even when the user restores the original text',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({body:'旧总结',revision:'r1'})})
    .mockRejectedValueOnce(new Error('响应丢失'))
    .mockResolvedValueOnce({ok:true,json:async()=>({body:'旧总结',revision:'r2'})});
  const view=await setup(fetcher);
  await waitFor(()=>expect((view.getByLabelText('阅读笔记正文') as HTMLTextAreaElement).value).toBe('旧总结'));
  fireEvent.change(view.getByLabelText('阅读笔记正文'),{target:{value:'可能已经写入的新总结'}});fireEvent.click(view.getByText('完成'));
  await waitFor(()=>expect(view.getByRole('alert').textContent).toContain('响应丢失'));
  fireEvent.change(view.getByLabelText('阅读笔记正文'),{target:{value:'旧总结'}});fireEvent.click(view.getByText('完成'));
  await waitFor(()=>expect(view.queryByRole('region',{name:'编辑阅读笔记'})).toBeNull());
  expect(fetcher).toHaveBeenCalledTimes(3);expect(JSON.parse(fetcher.mock.calls[2][1].body).body).toBe('旧总结');
  view.target.remove();
});
it('supports Ctrl+S, Ctrl+Enter and save state transitions',async()=>{
  let resolveSave!:(value:unknown)=>void;
  const fetcher=vi.fn()
    .mockResolvedValueOnce({ok:true,json:async()=>({body:'初始',revision:'r1'})})
    .mockImplementationOnce(()=>new Promise(resolve=>{resolveSave=resolve;}))
    .mockResolvedValueOnce({ok:true,json:async()=>({body:'最终内容',revision:'r3'})});
  const view=await setup(fetcher);
  const input=await view.findByLabelText('阅读笔记正文');
  await waitFor(()=>expect((input as HTMLTextAreaElement).value).toBe('初始'));
  expect(view.getByText('已保存')).toBeTruthy();

  fireEvent.change(input,{target:{value:'立即保存测试'}});
  expect(view.getByText('编辑中…')).toBeTruthy();
  const saveEvent=new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true});
  input.dispatchEvent(saveEvent);
  expect(saveEvent.defaultPrevented).toBe(true);
  await waitFor(()=>expect(view.getByText('正在保存…')).toBeTruthy());
  expect(view.getByRole('region',{name:'编辑阅读笔记'})).toBeTruthy();

  await act(async()=>resolveSave({ok:true,json:async()=>({body:'立即保存测试',revision:'r2'})}));
  await waitFor(()=>expect(view.getByText(/^已保存 · \d{2}:\d{2}$/)).toBeTruthy());
  expect(view.getByRole('region',{name:'编辑阅读笔记'})).toBeTruthy();

  fireEvent.change(input,{target:{value:'最终内容'}});
  fireEvent.keyDown(input,{key:'Enter',ctrlKey:true});
  await waitFor(()=>expect(view.queryByRole('region',{name:'编辑阅读笔记'})).toBeNull());
  expect(fetcher).toHaveBeenCalledTimes(3);
  view.target.remove();
});
it('docks floating summary window to right and restores floating state via sessionStorage',async()=>{
  sessionStorage.clear();
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>({body:'浮窗内容',revision:'r1'})}));
  const view=render(<FloatingSummary docId="abc" library={library}/>);
  fireEvent.click(view.getByRole('button',{name:'浮窗编辑阅读笔记'}));
  const dialog=await view.findByRole('dialog',{name:'阅读笔记浮窗'});
  expect(dialog.className).not.toContain('docked');
  const dock=view.getByRole('button',{name:'停靠到右侧'});
  fireEvent.click(dock);
  expect(dialog.className).toContain('docked');
  expect(sessionStorage.getItem('wiki.summaryWindowDocked')).toBe('1');
  expect(dock.getAttribute('aria-label')).toBe('恢复浮动');
  fireEvent.click(view.getByRole('button',{name:'保存并关闭'}));
  await waitFor(()=>expect(view.queryByRole('dialog',{name:'阅读笔记浮窗'})).toBeNull());

  fireEvent.click(view.getByRole('button',{name:'浮窗编辑阅读笔记'}));
  const reopened=await view.findByRole('dialog',{name:'阅读笔记浮窗'});
  expect(reopened.className).toContain('docked');
  fireEvent.click(view.getByRole('button',{name:'恢复浮动'}));
  expect(reopened.className).not.toContain('docked');
  expect(sessionStorage.getItem('wiki.summaryWindowDocked')).toBe('0');
  sessionStorage.clear();
});

it('retries 5xx/network autosaves up to twice, skips retry on 409, and handles conflict actions',async()=>{
  let calls=0;
  const fetcher=vi.fn(async(_url:string,options?:RequestInit)=>{
    if(options?.method!=='POST')return {ok:true,status:200,json:async()=>({body:'初始',revision:'r1'})};
    calls++;
    if(calls<=2)return {ok:false,status:503,json:async()=>({error:'服务繁忙'})};
    return {ok:true,status:200,json:async()=>({body:'自动重试成功',revision:'r2'})};
  });
  const view=await setup(fetcher);
  const input=await view.findByLabelText('阅读笔记正文') as HTMLTextAreaElement;
  await waitFor(()=>expect(input.value).toBe('初始'));
  vi.useFakeTimers();
  fireEvent.change(input,{target:{value:'自动重试成功'}});

  // Trigger 1s debounce -> fails 503 -> enters retrying state.
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
  expect(calls).toBe(1);
  expect(view.getByText('正在重试…')).toBeTruthy();
  expect(view.queryByRole('alert')).toBeNull();

  // Retry 1 after 500ms -> fails 503 -> still retrying.
  await act(async()=>{await vi.advanceTimersByTimeAsync(500);});
  expect(calls).toBe(2);
  expect(view.getByText('正在重试…')).toBeTruthy();

  // Retry 2 after 1000ms -> succeeds!
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
  expect(calls).toBe(3);
  expect(view.getByText(/^已保存 · \d{2}:\d{2}$/)).toBeTruthy();

  // Now simulate 409 conflict: must NOT retry, must show reload & copy buttons.
  vi.useRealTimers();
  const writeText=vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator,'clipboard',{value:{writeText},configurable:true});
  fetcher.mockImplementation(async(_url:string,options?:RequestInit)=>{
    if(options?.method==='POST')return {ok:false,status:409,json:async()=>({error:'阅读笔记已在其他页面修改'})};
    return {ok:true,status:200,json:async()=>({body:'服务端最新版本',revision:'r9'})};
  });
  fireEvent.change(input,{target:{value:'本地冲突草稿'}});
  fireEvent.click(view.getByRole('button',{name:'完成'}));
  await waitFor(()=>expect(view.getByRole('alert')).toBeTruthy());
  expect(view.getByText('保存失败')).toBeTruthy();

  fireEvent.click(view.getByRole('button',{name:'复制我的内容'}));
  await waitFor(()=>expect(writeText).toHaveBeenCalledWith('本地冲突草稿'));

  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  fireEvent.click(view.getByRole('button',{name:'载入最新版本'}));
  expect(confirm).toHaveBeenCalledOnce();
  expect(input.value).toBe('本地冲突草稿');

  confirm.mockReturnValue(true);
  fireEvent.click(view.getByRole('button',{name:'载入最新版本'}));
  await waitFor(()=>expect(input.value).toBe('服务端最新版本'));
  expect(view.queryByRole('alert')).toBeNull();
  view.target.remove();
});

it('keeps full-page reading note open on Escape while floating window closes and saves on Escape',async()=>{
  const fetcher=vi.fn(async(_url:string,options?:RequestInit)=>{
    if(options?.method==='POST')return {ok:true,status:200,json:async()=>({body:'浮窗新记',revision:'r2'})};
    return {ok:true,status:200,json:async()=>({body:'初稿',revision:'r1'})};
  });
  const view=await setup(fetcher);
  const pageInput=await view.findByLabelText('阅读笔记正文');
  await waitFor(()=>expect((pageInput as HTMLTextAreaElement).value).toBe('初稿'));
  fireEvent.keyDown(pageInput,{key:'Escape'});
  expect(view.getByRole('region',{name:'编辑阅读笔记'})).toBeTruthy();
  view.unmount();
  view.target.remove();

  const floating=render(<FloatingSummary docId="abc" library={library}/>);
  fireEvent.click(floating.getByRole('button',{name:'浮窗编辑阅读笔记'}));
  const winInput=await floating.findByLabelText('阅读笔记正文') as HTMLTextAreaElement;
  await waitFor(()=>expect(winInput.value).toBe('初稿'));
  fireEvent.change(winInput,{target:{value:'浮窗新记'}});
  fireEvent.keyDown(winInput,{key:'Escape'});
  await waitFor(()=>expect(floating.queryByRole('dialog',{name:'阅读笔记浮窗'})).toBeNull());

  // 失焦到页面其他区域（例如被 Vimium 第一次 Esc 退出编辑框）后再按 Esc 也能关闭浮窗
  fireEvent.click(floating.getByRole('button',{name:'浮窗编辑阅读笔记'}));
  const reopened=await floating.findByLabelText('阅读笔记正文') as HTMLTextAreaElement;
  await waitFor(()=>expect(reopened.value).toBe('初稿'));
  reopened.blur();
  await act(async()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
  await waitFor(()=>expect(floating.queryByRole('dialog',{name:'阅读笔记浮窗'})).toBeNull());
});

it('toggles floating reading note with w outside inputs and keeps typing inside editor',async()=>{
  const fetcher=vi.fn(async(_url:string,options?:RequestInit)=>{
    if(options?.method==='POST')return {ok:true,status:200,json:async()=>({body:'快捷键写入',revision:'r2'})};
    return {ok:true,status:200,json:async()=>({body:'初稿',revision:'r1'})};
  });
  vi.stubGlobal('fetch',fetcher);
  const view=render(<FloatingSummary docId="abc" library={library}/>);
  const openEvent=new KeyboardEvent('keydown',{key:'w',bubbles:true,cancelable:true});
  await act(async()=>{window.dispatchEvent(openEvent);});
  expect(openEvent.defaultPrevented).toBe(true);
  const input=await view.findByLabelText('阅读笔记正文') as HTMLTextAreaElement;
  await waitFor(()=>expect(input.value).toBe('初稿'));
  // 打开后应自动聚焦到编辑器正文末尾，输入 w 不关闭浮窗
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe('初稿'.length);
  expect(input.selectionEnd).toBe('初稿'.length);
  const typingEvent=new KeyboardEvent('keydown',{key:'w',bubbles:true,cancelable:true});
  await act(async()=>{input.dispatchEvent(typingEvent);});
  expect(typingEvent.defaultPrevented).toBe(false);
  expect(view.getByRole('dialog',{name:'阅读笔记浮窗'})).toBeTruthy();

  fireEvent.change(input,{target:{value:'快捷键写入'}});
  input.blur();
  // 焦点离开编辑器后按 w 保存并关闭浮窗
  const closeEvent=new KeyboardEvent('keydown',{key:'w',bubbles:true,cancelable:true});
  await act(async()=>{window.dispatchEvent(closeEvent);});
  expect(closeEvent.defaultPrevented).toBe(true);
  await waitFor(()=>expect(view.queryByRole('dialog',{name:'阅读笔记浮窗'})).toBeNull());
  expect(document.activeElement).not.toBe(view.getByRole('button',{name:'浮窗编辑阅读笔记'}));
  const post=fetcher.mock.calls.find(call=>call[1]?.method==='POST');
  expect(post&&JSON.parse(post[1]!.body as string)).toEqual({doc_id:'abc',body:'快捷键写入',revision:'r1'});
});

it('restores trigger focus without scrolling only when opened from the trigger button',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>({body:'初稿',revision:'r1'})}));
  const view=render(<FloatingSummary docId="abc" library={library}/>);
  const trigger=view.getByRole('button',{name:'浮窗编辑阅读笔记'});
  const focusSpy=vi.spyOn(trigger,'focus');

  // 快捷键 w 打开、Esc 关闭时不聚焦顶部按钮
  await act(async()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',bubbles:true,cancelable:true}));});
  const shortcutInput=await view.findByLabelText('阅读笔记正文') as HTMLTextAreaElement;
  await waitFor(()=>expect(shortcutInput.value).toBe('初稿'));
  fireEvent.keyDown(shortcutInput,{key:'Escape'});
  await waitFor(()=>expect(view.queryByRole('dialog',{name:'阅读笔记浮窗'})).toBeNull());
  expect(focusSpy).not.toHaveBeenCalled();

  // 点击按钮打开、Esc 关闭时无滚动归还焦点
  fireEvent.click(trigger);
  const buttonInput=await view.findByLabelText('阅读笔记正文') as HTMLTextAreaElement;
  await waitFor(()=>expect(buttonInput.value).toBe('初稿'));
  fireEvent.keyDown(buttonInput,{key:'Escape'});
  await waitFor(()=>expect(view.queryByRole('dialog',{name:'阅读笔记浮窗'})).toBeNull());
  expect(focusSpy).toHaveBeenCalledExactlyOnceWith({preventScroll:true});
});
