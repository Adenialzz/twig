import {afterEach,expect,it,vi} from 'vitest';
import {render,screen,within,cleanup,fireEvent} from '@testing-library/react';
import {Home} from './Home';
import {library} from '../testFixtures';
import {recentReads,recordRead} from './recentReads';
vi.mock('./useRecentActivity',()=>({useRecentActivity:()=>({items:[]})}));
afterEach(()=>{cleanup();localStorage.clear();});
it('keeps the twenty latest documents and updates their views',()=>{
  for(let n=0;n<21;n++)recordRead(String(n),'');
  recordRead('4','source');
  expect(recentReads()).toHaveLength(20);
  expect(recentReads()[0]).toMatchObject({doc_id:'4',view:'source'});
  expect(recentReads().some(row=>row.doc_id==='0')).toBe(false);
});
it('resumes indexed documents and classifies unfinished notes',()=>{
  recordRead('abc123','source');recordRead('removed','');
  localStorage.setItem('wiki.readingPosition.doc:abc123:source','{"fraction":0.5}');
  const doc=library.documents[0];
  render(<Home library={{...library,documents:[doc,{...doc,doc_id:'new',title:'新建',summary:'正文预览（待整理）：正文'},{...doc,doc_id:'loose',title:'随记',topics:[]}]}}/>);
  expect(screen.getByRole('link',{name:/原文.*50%/}).getAttribute('href')).toContain('view=source');
  const pending=within(screen.getByText('待整理 · 2 篇').closest('section')!);
  expect(pending.getAllByRole('link')).toHaveLength(2);
  expect(pending.getByText(/未归主题/)).toBeTruthy();
  expect(pending.getByText(/卡片待整理/)).toBeTruthy();
});
it('shows empty states and expands the twelve most populated topics',()=>{
  const topics=Array.from({length:13},(_,i)=>({...library.topics[0],slug:String(i),name:'主题'+i,count:i}));
  render(<Home library={{...library,topics}}/>);
  expect(screen.getByText(/还没有阅读记录/)).toBeTruthy();
  expect(screen.getByText(/笔记都已整理/)).toBeTruthy();
  expect(screen.getByText(/这里会显示最近的记录/)).toBeTruthy();
  expect(screen.queryByText('主题0')).toBeNull();
  fireEvent.click(screen.getByText('展开全部 13 个主题'));
  expect(screen.getByText('主题0')).toBeTruthy();
});
