import {afterEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,renderHook} from '@testing-library/react';
import {ApiError} from '../api';
import {useAutosave} from './useAutosave';

afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();});

describe('useAutosave',()=>{
  it('stops background retry and exposes error when flush joins an in-flight 5xx save',async()=>{
    vi.useFakeTimers();
    let rejectSave!:(reason?:unknown)=>void;
    const persist=vi.fn(()=>new Promise<void>((_res,rej)=>{rejectSave=rej;}));
    const {result}=renderHook(()=>useAutosave<string>('初稿',persist));

    act(()=>result.current.change('第一版'));
    await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
    expect(persist).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);

    let flushed!:Promise<boolean>;
    act(()=>{flushed=result.current.flush();});

    await act(async()=>{
      rejectSave(new ApiError('网关超时',504));
      await flushed;
    });

    expect(await flushed).toBe(false);
    expect(result.current.retrying).toBe(false);
    expect(result.current.error).toBe('网关超时');
    await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('isolates in-flight saves across reset() so stale resolve/reject cannot overwrite new baseline',async()=>{
    let resolveOld!:()=>void,rejectOld!:(reason?:unknown)=>void;
    let calls=0;
    const persist=vi.fn(()=>{
      calls++;
      if(calls===1)return new Promise<void>(res=>{resolveOld=res;});
      return new Promise<void>((_res,rej)=>{rejectOld=rej;});
    });
    const {result}=renderHook(()=>useAutosave<string>('文档A',persist));

    vi.useFakeTimers();
    act(()=>result.current.change('文档A修改'));
    await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
    expect(calls).toBe(1);

    // Switch doc / reload via reset while old request is still pending.
    act(()=>result.current.reset('文档B'));
    expect(result.current.busy).toBe(false);
    expect(result.current.saved).toBe('文档B');

    // Old request resolves later: must NOT overwrite saved or set savedAt.
    await act(async()=>{resolveOld();await Promise.resolve();});
    expect(result.current.saved).toBe('文档B');
    expect(result.current.savedAt).toBeNull();

    // Trigger another save on 文档B, reset before it rejects: stale error must be ignored.
    act(()=>result.current.change('文档B修改'));
    await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
    expect(calls).toBe(2);
    act(()=>result.current.reset('文档C'));
    await act(async()=>{rejectOld(new ApiError('旧错误',500));await Promise.resolve();});
    expect(result.current.error).toBe('');
    expect(result.current.retrying).toBe(false);
    expect(result.current.saved).toBe('文档C');
  });

  it('clears failed flag when restoring original saved value during retrying',async()=>{
    vi.useFakeTimers();
    const persist=vi.fn().mockRejectedValueOnce(new ApiError('暂不可用',503)).mockResolvedValue(undefined);
    const {result}=renderHook(()=>useAutosave<string>('原文',persist));

    act(()=>result.current.change('临时改动'));
    await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
    expect(persist).toHaveBeenCalledTimes(1);
    expect(result.current.retrying).toBe(true);

    // Revert back to original saved text while retrying is scheduled.
    act(()=>result.current.change('原文'));
    expect(result.current.retrying).toBe(false);
    expect(result.current.error).toBe('');
    expect(result.current.dirty).toBe(false);

    // Flushing now must be a no-op since failed flag was cleared and draft matches saved.
    let ok=false;
    await act(async()=>{ok=await result.current.flush();});
    expect(ok).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});
