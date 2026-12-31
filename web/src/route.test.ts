import {afterEach,expect,it} from 'vitest';
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {migrateLegacyLink,navigate,useRoute} from './route';

afterEach(()=>{cleanup();history.replaceState(null,'','/');});

it.each([
  ['/web/index.html#','/'],
  ['/web/index.html#page=agent&thread=existing','/agent?thread=existing'],
  ['/#page=graph','/graph'],
  ['/web/index.html#doc=abc123&view=source&anchor=a%2Bb','/doc/abc123?view=source&anchor=a%2Bb'],
])('migrates %s in place',(old,next)=>{
  history.replaceState(null,'',old);
  const length=history.length;
  migrateLegacyLink();
  expect(location.pathname+location.search+location.hash).toBe(next);
  expect(history.length).toBe(length);
});

it('restores the document and filters on back and forward',async()=>{
  history.replaceState(null,'','/library?q=abc');
  const {result}=renderHook(useRoute);
  act(()=>navigate({doc:'abc123',view:'source'}));
  expect(location.pathname).toBe('/doc/abc123');
  history.back();
  await waitFor(()=>expect(result.current).toEqual({page:'library',q:'abc'}));
  history.forward();
  await waitFor(()=>expect(result.current).toEqual({page:'library',doc:'abc123',view:'source'}));
});
