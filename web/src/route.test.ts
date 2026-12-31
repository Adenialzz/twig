import {afterEach,expect,it} from 'vitest';
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {href,navigate,parseRoute,useRoute} from './route';
import type {Route} from './types';

afterEach(()=>{cleanup();history.replaceState(null,'','/');});

const routes:[string,Route][]=[
  ['/',{}],
  ['/library',{page:'library'}],
  ['/doc/abc123',{page:'library',doc:'abc123'}],
  ['/doc/abc123/source?anchor=a%2Bb',{page:'library',doc:'abc123',view:'source',anchor:'a+b'}],
  ['/doc/abc123/zh?annotation=id',{page:'library',doc:'abc123',view:'translation',annotation:'id'}],
  ['/doc/abc123/note',{page:'library',doc:'abc123',view:'reading-note'}],
  ['/doc/abc123/edit',{page:'source-edit',doc:'abc123'}],
  ['/topic/agent-tools',{page:'topic',topic:'agent-tools'}],
  ['/topic/%E4%B8%BB%E9%A2%98%20v1.2?anchor=one',{page:'topic',topic:'主题 v1.2',anchor:'one'}],
  ['/library?topic=agent',{page:'library',topic:'agent'}],
  ['/notes?topic=agent&sort=title',{page:'library',type:'user_note',topic:'agent',sort:'title'}],
  ['/articles',{page:'library',type:'article'}],
  ['/resources',{page:'library',type:'external_resource'}],
  ['/resources/paper?q=AI',{page:'library',type:'resource:paper',q:'AI'}],
  ['/library?q=AI&sort=updated',{page:'library',q:'AI',sort:'updated'}],
  ['/journal/abc-123?mode=new',{page:'journal',doc:'abc-123',mode:'new'}],
  ['/agent/thread_1',{page:'agent',thread:'thread_1'}],
  ['/agent?context=abc123',{page:'agent',context:'abc123'}],
  ['/library?path=wiki%2Fextra.md&anchor=x',{page:'library',path:'wiki/extra.md',anchor:'x'}],
  ['/note-new?collection=AI',{page:'note-new',collection:'AI'}],
  ['/graph?node=topic%3Aagent',{page:'graph',node:'topic:agent'}],
];
it.each(routes)('round trips %s',(path,route)=>{
  expect(href(route)).toBe(path);
  expect(parseRoute(path)).toEqual(route);
});

it('keeps filters on lists and drops them from reading and editing links',()=>{
  const filters={page:'library',type:'resource:article',q:'AI',collection:'看山 Agent',sort:'title'};
  expect(href(filters)).toBe('/resources/article?q=AI&collection=%E7%9C%8B%E5%B1%B1+Agent&sort=title');
  const doc={...filters,doc:'abc123',view:'translation',annotation:'n1',anchor:'a+b'};
  expect(href(doc)).toBe('/doc/abc123/zh?anchor=a%2Bb&annotation=n1');
  expect(href({...doc,page:'source-edit'})).toBe('/doc/abc123/edit');
});

it.each(['/source-edit?doc=a','/web/index.html#doc=a','//external.com','/doc/a/b','/doc/a/edit/x',
  '/agent/a/b','/topic/a/b','/topic/a%2Fb','/topic/a%5Cb','/topic/%FF','/resources/other','/api/library'])('leaves %s outside the router',path=>{
  expect(parseRoute(path)).toBeUndefined();
});

it.each([
  ['/#page=graph',{}],
  ['/?page=agent&thread=old',{}],
  ['/agent?thread=old',{page:'agent'}],
  ['/journal?doc=old&mode=new',{page:'journal'}],
  ['/library?type=user_note&list=1&doc=old',{page:'library'}],
  ['/doc/abc123?view=source&summary=1&type=user_note&saved=1',{page:'library',doc:'abc123'}],
  ['/doc/abc123/zh?view=source&annotation=note',{page:'library',doc:'abc123',view:'translation',annotation:'note'}],
])('ignores parameters that do not belong to %s',(link,expected)=>{
  expect(parseRoute(link)).toEqual(expected);
});

it('keeps save feedback local to a history entry',()=>{
  const {result}=renderHook(useRoute);
  act(()=>navigate({doc:'abc123',view:'source',saved:'1'}));
  expect(result.current.saved).toBe('1');
  expect(location.pathname+location.search).toBe('/doc/abc123/source');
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
