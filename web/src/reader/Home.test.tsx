import {afterEach,expect,it} from 'vitest';
import {render,screen,cleanup,fireEvent} from '@testing-library/react';
import {Home} from './Home';
import {library} from '../testFixtures';
import {recentReads,recordRead} from './recentReads';
afterEach(()=>{cleanup();localStorage.clear();});
const select=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));
it('keeps the twenty latest documents and updates their views',()=>{
  for(let n=0;n<21;n++)recordRead(String(n),'');
  recordRead('4','source');
  expect(recentReads()).toHaveLength(20);
  expect(recentReads()[0]).toMatchObject({doc_id:'4',view:'source'});
  expect(recentReads().some(row=>row.doc_id==='0')).toBe(false);
});
it('opens the note source and only shows unfinished notes on request',()=>{
  recordRead('abc123','reading-note');recordRead('removed','');
  localStorage.setItem('wiki.readingPosition.doc:abc123:source','{"fraction":0.5}');
  const doc=library.documents[0];
  render(<Home library={{...library,documents:[doc,{...doc,doc_id:'new',title:'新建',summary:'正文预览（待整理）：正文'},{...doc,doc_id:'loose',title:'随记',topics:[]}]}}/>);
  expect(screen.getByRole('link',{name:/测试笔记.*原文.*50%/}).getAttribute('href')).toBe('/doc/abc123/source');
  expect(screen.queryByText('随记')).toBeNull();
  select('待整理');
  expect(screen.queryByText('测试笔记')).toBeNull();
  expect(screen.getByRole('link',{name:/随记.*未归主题/})).toBeTruthy();
  expect(screen.getByRole('link',{name:/新建.*卡片待整理/})).toBeTruthy();
});
it('falls back to recent updates when all history is stale, with unknown updates last',()=>{
  recordRead('removed','source');
  const [unknown,known]=library.documents;
  render(<Home library={{...library,documents:[unknown,{...known,updated_at:'2026-10-04T08:00:00Z'}]}}/>);
  expect(screen.getByRole('button',{name:'最近更新',pressed:true})).toBeTruthy();
  expect(screen.getAllByRole('link').map(link=>link.getAttribute('href'))).toEqual(['/library','/doc/def456/source','/doc/abc123/source']);
  expect(screen.getByText('收录 2026.10.05')).toBeTruthy();
  expect(screen.queryByText('还没有阅读记录')).toBeNull();
  select('最近阅读');
  expect(screen.getByText('还没有阅读记录')).toBeTruthy();
  select('待整理');
  expect(screen.getByText('笔记都已整理')).toBeTruthy();
});
it('previews five recent reads and resets expansion when changing lists',()=>{
  const documents=Array.from({length:7},(_,i)=>({...library.documents[0],doc_id:String(i),title:'笔记'+i}));
  for(const doc of documents)recordRead(doc.doc_id,'');
  const topics=Array.from({length:13},(_,i)=>({...library.topics[0],slug:String(i),name:'主题'+i,count:i}));
  render(<Home library={{...library,documents,topics}}/>);
  expect(screen.getAllByText(/^笔记\d/).map(row=>row.textContent)).toEqual(['笔记6','笔记5','笔记4','笔记3','笔记2']);
  select('展开全部');
  expect(screen.getAllByText(/^笔记\d/)).toHaveLength(7);
  select('主题');
  expect(screen.getAllByText(/^主题\d/).map(row=>row.textContent)).toEqual(['主题12','主题11','主题10','主题9','主题8']);
  select('展开全部');
  expect(screen.getByText('主题0')).toBeTruthy();
  select('收起');
  expect(screen.queryByText('主题0')).toBeNull();
});

it('opens a translation from history and displays its own progress',()=>{
  recordRead('abc123','');
  localStorage.setItem('wiki.readingPosition.doc:abc123:card','{"fraction":0.8}');
  localStorage.setItem('wiki.readingPosition.doc:abc123:translation','{"fraction":0.3}');
  const doc={...library.documents[0],doc_type:'external_resource' as const};
  const snapshot={path:'source.md',translation:{path:'translation.zh.md',stale:true}};
  render(<Home library={{...library,documents:[doc],snapshots:{abc123:snapshot}}}/>);
  expect(screen.getByRole('link',{name:/中文译文.*30%/}).getAttribute('href')).toBe('/doc/abc123/zh');
});
