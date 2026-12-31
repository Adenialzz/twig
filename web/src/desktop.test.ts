import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,renderHook} from '@testing-library/react';
import {bindDesktop,lastRoute,rememberRoute,restoreDesktop,tabStorage} from './desktop';
import {useLeaveGuard} from './route';

afterEach(()=>{
  cleanup();
  delete window.wikiDesktop;
  delete window.wikiQuitState;
  localStorage.clear();
  history.replaceState(null,'','/');
});

it('leaves Web navigation and independent browser tabs unchanged',()=>{
  localStorage.setItem('wiki.desktop.wiki','/doc/test');
  restoreDesktop();
  expect(location.pathname).toBe('/');
  expect(tabStorage()).toBe(sessionStorage);
  const refresh=vi.fn();
  expect(bindDesktop(new Map(),vi.fn(),refresh)).toBeUndefined();
  window.dispatchEvent(new Event('wiki-desktop-refresh'));
  expect(refresh).not.toHaveBeenCalled();
  expect(window.wikiQuitState).toBeUndefined();
});

it('restores desktop sections and active tab without replaying creation routes',()=>{
  window.wikiDesktop=true;
  expect(tabStorage()).toBe(localStorage);
  rememberRoute('wiki','/doc/test/source');
  rememberRoute('agent','/agent/abc');
  restoreDesktop();
  expect(location.pathname+location.search).toBe('/agent/abc');
  expect(lastRoute('wiki')).toBe('/doc/test/source');
  for(const path of ['/note-new','/doc/test/edit','/journal/new-id?mode=new','/source-edit?doc=test','//example.org','/agent']){
    rememberRoute('wiki',path);
    expect(lastRoute('wiki')).toBe('/');
  }
});

it('protects background edits and unsent drafts and releases the search listener',()=>{
  window.wikiDesktop=true;
  const drafts=new Map<string,{text:string}>();
  const search=vi.fn();
  const refresh=vi.fn();
  const release=bindDesktop(drafts,search,refresh)!;
  expect(window.wikiQuitState?.()).toBe('ready');
  drafts.set('a',{text:'unsent'});
  expect(window.wikiQuitState?.()).toBe('draft');
  const editor=renderHook(()=>useLeaveGuard(true,false,false));
  expect(window.wikiQuitState?.()).toBe('dirty');
  editor.unmount();
  window.dispatchEvent(new Event('wiki-desktop-search'));
  window.dispatchEvent(new Event('wiki-desktop-refresh'));
  release();
  window.dispatchEvent(new Event('wiki-desktop-refresh'));
  expect(refresh).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event('wiki-desktop-search'));
  expect(search).toHaveBeenCalledTimes(1);
  expect(window.wikiQuitState).toBeUndefined();
});
