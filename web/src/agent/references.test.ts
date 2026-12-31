import {expect,it} from 'vitest';
import {references} from './references';
import {library} from '../testFixtures';

it('ranks exact file names before title prefixes, substrings and BM25 fallback',()=>{
  const wiki={...library,documents:['GRPO 入门','关于 GRP','策略优化'].map((title,i)=>({...library.documents[0],doc_id:String(i),title}))};
  const result=references('grp',wiki,[{path:'src/GRP',name:'GRP',kind:'file'}],['2','0'].map(doc_id=>({doc_id,score:1,snippet:'',highlights:[]})));
  expect(result.map(x=>x.name)).toEqual(['src/GRP','GRPO 入门','关于 GRP','策略优化']);
  expect(result[0].positions).toEqual([4,5,6]);
});
it('matches spaced words, paths and non-contiguous letters and limits results',()=>{
  const entries=Array.from({length:25},(_,i)=>({path:'backend/'+i+'/agent.py',name:'agent.py',kind:'file' as const}));
  expect(references('agpy',undefined,entries,[])).toHaveLength(20);
  expect(references('agent backend',undefined,entries,[])[0].rank).toBe(3);
  expect(references('backend/0/ag',undefined,entries,[])[0].name).toBe('backend/0/agent.py');
});
