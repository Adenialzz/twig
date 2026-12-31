import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {RecentAnnotations,annotationDestination} from './RecentAnnotations';
import {library} from '../testFixtures';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('links a recent annotation to its document, reading version and annotation',async()=>{
  const doc=library.documents[0];
  vi.stubGlobal('fetch',vi.fn().mockImplementation(async(url:string)=>({ok:true,json:async()=>url.includes('/summaries/')?[]:[{id:'note',key:`doc:${doc.doc_id}:translation`,anchor:{quote:'原文摘录'},created_at:'2026-11-08T00:00:00+00:00',comments:[{id:'c',text:'最新评论正文'}]}]})));
  const view=render(<RecentAnnotations library={library}/>);
  expect(view.getByRole("heading",{level:1,name:"批注与阅读笔记"})).toBeTruthy();
  await waitFor(()=>expect(view.getByText('最新评论正文')).toBeTruthy());
  const link=view.getByRole('link');
  const url=new URL((link as HTMLAnchorElement).href);
  expect(url.pathname).toBe('/doc/'+doc.doc_id);
  expect(url.searchParams.get('view')).toBe('translation');
  expect(url.searchParams.get('annotation')).toBe('note');
  expect(view.getByText(doc.title)).toBeTruthy();expect(view.getByText('中文译文')).toBeTruthy();
});
it('preserves paths containing colons and does not link removed documents',()=>{
  expect(annotationDestination('path:source/notes/a:b.md',library).route?.path).toBe('source/notes/a:b.md');
  expect(annotationDestination('doc:missing:card',library).route).toBeUndefined();
});
it('merges by modification time and filters summaries independently',async()=>{
  const doc=library.documents[0];
  vi.stubGlobal('fetch',vi.fn().mockImplementation(async(url:string)=>({ok:true,json:async()=>url.includes('/summaries/')?
    [{doc_id:doc.doc_id,excerpt:'总结摘录',updated_at:'2026-11-10T00:00:00Z'}]:
    [{id:'a',key:`doc:${doc.doc_id}:source`,anchor:{quote:'批注摘录'},created_at:'2026-11-01T00:00:00Z',updated_at:'2026-11-09T00:00:00Z',comments:[]}]})));
  const view=render(<RecentAnnotations library={library}/>);
  await waitFor(()=>expect(view.getAllByRole('article')).toHaveLength(2));
  const [first]=view.getAllByRole('article');
  expect(first.classList.contains('recent-summary')).toBe(true);
  expect(first.textContent).toContain(doc.title);
  expect(first.textContent).not.toContain('总结摘录');
  expect(first.querySelector('a')?.getAttribute('href')).toContain('view=reading-note');
  fireEvent.click(view.getByRole('button',{name:'阅读笔记'}));expect(view.queryByText('批注摘录')).toBeNull();
  fireEvent.click(view.getByRole('button',{name:'批注'}));expect(view.container.querySelector('.recent-summary')).toBeNull();
  fireEvent.click(view.getByRole('button',{name:'全部'}));expect(view.getAllByRole('article')).toHaveLength(2);
});
