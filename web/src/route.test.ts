import {afterEach,expect,it} from 'vitest';
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {href,migrateLegacyLink,navigate,parseRoute,useRoute} from './route';
import type {Route} from './types';

afterEach(()=>{cleanup();history.replaceState(null,'','/');});

it.each([
  ['/web/index.html#','/'],
  ['/web/index.html#page=agent&thread=existing','/agent/existing'],
  ['/#page=graph','/graph'],
  ['/web/index.html#doc=abc123&view=source&anchor=a%2Bb','/doc/abc123/source?anchor=a%2Bb'],
  ['/doc/abc123?type=user_note&sort=title&view=source','/doc/abc123/source'],
  ['/doc/abc123?summary=1','/doc/abc123/note'],
  ['/library?doc=abc123&view=translation&annotation=note','/doc/abc123/zh?annotation=note'],
  ['/source-edit?doc=abc123','/doc/abc123/edit'],
  ['/journal?list=1','/journal'],
  ['/journal?doc=abc-123&mode=new','/journal/abc-123?mode=new'],
  ['/agent?mode=query&thread=abc-123','/agent/abc-123'],
  ['/library?type=user_note&sort=updated&list=1','/notes'],
  ['/library?topic=agent','/topic/agent'],
])('migrates %s in place',(old,next)=>{
  history.replaceState(null,'',old);
  const length=history.length;
  migrateLegacyLink();
  expect(location.pathname+location.search+location.hash).toBe(next);
  expect(history.length).toBe(length);
});

const routes:[string,Route][]=[
  ['/',{}],
  ['/library',{page:'library'}],
  ['/doc/abc123',{page:'library',doc:'abc123'}],
  ['/doc/abc123/source?anchor=a%2Bb',{page:'library',doc:'abc123',view:'source',anchor:'a+b'}],
  ['/doc/abc123/zh?annotation=id',{page:'library',doc:'abc123',view:'translation',annotation:'id'}],
  ['/doc/abc123/note',{page:'library',doc:'abc123',view:'reading-note'}],
  ['/doc/abc123/edit',{page:'source-edit',doc:'abc123'}],
  ['/topic/agent-tools',{page:'library',topic:'agent-tools'}],
  ['/library?topic=agent&list=1',{page:'library',topic:'agent',list:'1'}],
  ['/notes?topic=agent&sort=title',{page:'library',type:'user_note',topic:'agent',sort:'title',list:'1'}],
  ['/articles',{page:'library',type:'article'}],
  ['/resources',{page:'library',type:'external_resource'}],
  ['/resources/paper?q=AI',{page:'library',type:'resource:paper',q:'AI'}],
  ['/library?q=AI&sort=updated',{page:'library',q:'AI',sort:'updated'}],
  ['/journal/abc-123?mode=new',{page:'journal',doc:'abc-123',mode:'new'}],
  ['/agent/thread_1',{page:'agent',thread:'thread_1'}],
  ['/agent?thread=runtime%2F1',{page:'agent',thread:'runtime/1'}],
  ['/graph?node=topic%3Aagent',{page:'graph',node:'topic:agent'}],
];
it.each(routes)('round trips %s',(path,route)=>{
  expect(href(route)).toBe(path);
  expect(parseRoute(path)).toEqual(route);
});

it('keeps filters on lists and drops them from reading and editing links',()=>{
  const filters={page:'library',type:'resource:article',q:'AI',collection:'看山 Agent',sort:'title',list:'1'};
  expect(href(filters)).toBe('/resources/article?q=AI&collection=%E7%9C%8B%E5%B1%B1+Agent&sort=title');
  const doc={...filters,doc:'abc123',view:'translation',annotation:'n1',anchor:'a+b'};
  expect(href(doc)).toBe('/doc/abc123/zh?anchor=a%2Bb&annotation=n1');
  expect(href({...doc,page:'source-edit'})).toBe('/doc/abc123/edit');
});

it.each(['//external.com','/doc/a/b','/doc/a/edit/x','/agent/a/b','/resources/other','/api/library'])('leaves %s outside the router',path=>{
  expect(parseRoute(path)).toBeUndefined();
});

it('keeps legacy filters and save feedback local to the current history entry',()=>{
  history.replaceState(null,'','/doc/abc123?type=user_note&q=AI&saved=1');
  migrateLegacyLink();
  const {result}=renderHook(useRoute);
  expect(result.current).toMatchObject({doc:'abc123',q:'AI',type:'user_note',saved:'1'});
  expect(location.pathname+location.search).toBe('/doc/abc123');
  act(()=>navigate({doc:'def456'}));
  expect(result.current).toEqual({page:'library',doc:'def456'});
});

it('restores the document and filters on back and forward',async()=>{
  history.replaceState(null,'','/notes?q=abc');
  const {result}=renderHook(useRoute);
  act(()=>navigate({doc:'abc123',view:'source'}));
  expect(location.pathname+location.search).toBe('/doc/abc123/source');
  history.back();
  await waitFor(()=>expect(result.current).toEqual({page:'library',type:'user_note',q:'abc'}));
  history.forward();
  await waitFor(()=>expect(result.current).toEqual({page:'library',doc:'abc123',view:'source'}));
});
