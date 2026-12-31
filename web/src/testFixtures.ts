import {buildLibrary} from './library';
import type {AgentState,ThreadItem} from './types';
export const library=buildLibrary({root:'/repo',documents:[{
  doc_id:'abc123',title:'测试笔记',doc_type:'user_note',source:'source/notes/test.md',topics:['agent'],related_to:['def456'],ingested_at:'2026-10-05',
},{doc_id:'def456',title:'相关资料',doc_type:'user_note',source:'source/notes/related.md',topics:['agent'],related_to:[],ingested_at:'2026-10-04'}],
  topics:[{slug:'agent',description:'Agent 工程：测试主题'}],cards:{abc123:'wiki/cards/abc123-test.md'},
  summaries:{abc123:'卡片摘要。'},snapshots:{},
});
export const agentState:AgentState={revision:1,connected:true,model:'test-model',active:[],installed:["agy","dsh"],sessions:[],requests:[]};
export const command:ThreadItem={id:'cmd',type:'commandExecution',command:'cat source/notes/test.md',status:'completed',aggregatedOutput:'原文',exitCode:0};
