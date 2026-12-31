import {expect,it} from 'vitest';
import {createGraph,filterGraph} from './graphCanvas';
import {library} from '../testFixtures';
import {buildLibrary} from '../library';
it('graph search keeps direct relations and respects the selected scope',()=>{
  const graph=createGraph(library),view=filterGraph(graph,'agent',['abc123']);
  expect(view.matches.map(n=>n.id)).toEqual(['abc123']);
  expect(view.nodes.map(n=>n.id).sort()).toEqual(['abc123','def456','topic:agent']);
  expect(view.edges.filter(e=>!e.membership)).toHaveLength(1);
  expect(filterGraph(graph,'',undefined,'another-collection').nodes).toHaveLength(0);
});

it('keeps server ranking and distinguishes empty results from an unfiltered graph',()=>{
  const graph=createGraph(library);
  expect(filterGraph(graph,'',['def456','abc123']).matches.map(n=>n.id)).toEqual(['def456','abc123']);
  expect(filterGraph(graph,'',[]).nodes).toHaveLength(0);
  expect(filterGraph(graph).matches).toHaveLength(2);
});

it('filters collections without adding collection nodes or pulling in out-of-scope relations',()=>{
  const scoped=buildLibrary({...library,documents:library.documents.map((doc,i)=>({...doc,collections:i===0?['dots','看山 Agent']:['Codex']}))});
  expect(scoped.collections).toEqual([{name:'看山 Agent',count:1},{name:'Codex',count:1},{name:'dots',count:1}]);
  const graph=createGraph(scoped),view=filterGraph(graph,'agent',['abc123','def456'],'dots');
  expect(view.matches.map(n=>n.id)).toEqual(['abc123']);
  expect(view.nodes.map(n=>n.id).sort()).toEqual(['abc123','topic:agent']);
  expect(view.edges.filter(e=>!e.membership)).toHaveLength(0);
  expect(filterGraph(graph,'',undefined,'missing').nodes).toHaveLength(0);
  expect(filterGraph(graph).matches).toHaveLength(2);
});
