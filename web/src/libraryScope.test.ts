import {afterEach,expect,it,vi} from 'vitest';
import {api} from './api';
import {bindLibrary,storageKey} from './libraryScope';
import {rememberRoute,lastRoute} from './desktop';
import type {LibraryData} from './types';

const bind=(library_id:string,default_library=false)=>bindLibrary({library_id,default_library} as LibraryData);
afterEach(()=>{
  bind('');
  localStorage.clear();
  delete window.wikiDesktop;
  vi.unstubAllGlobals();
});

it('keeps legacy reading state for the imported default and isolates other libraries',()=>{
  window.wikiDesktop=true;
  localStorage.setItem('wiki.desktop.wiki','/doc/old');
  bind('home',true);
  expect(lastRoute('wiki')).toBe('/doc/old');
  bind('second');
  expect(lastRoute('wiki')).toBe('/');
  rememberRoute('wiki','/doc/new');
  const draft=storageKey('wiki.noteDraft');
  bind('third');
  expect(storageKey('wiki.noteDraft')).not.toBe(draft);
  expect(lastRoute('wiki')).toBe('/');
  bind('second');
  expect(lastRoute('wiki')).toBe('/doc/new');
});

it('pins requests from a mounted page to the library it loaded',async()=>{
  bind('one');
  const fetch=vi.fn().mockImplementation(()=>Response.json({}));
  vi.stubGlobal('fetch',fetch);
  await api('/api/notes',{title:'测试'});
  await api('/api/agent/state');
  for(const [,opts] of fetch.mock.calls)expect(opts.headers['X-Wiki-Library']).toBe('one');
});
