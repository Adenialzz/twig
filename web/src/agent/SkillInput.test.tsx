import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SkillInput} from './SkillInput';
import type {Draft} from '../types';
const skills=[{name:'wiki-ingest',description:'收录资料',path:'/skills/wiki-ingest/SKILL.md'},{name:'wiki-lint',description:'核验知识库',path:'/skills/wiki-lint/SKILL.md'}];
const json=(data:unknown)=>new Response(JSON.stringify(data));
function Composer({send=()=>{}}:{send?:(draft:Draft)=>void}){
  const [draft,setDraft]=useState<Draft>({text:''});
  return <SkillInput draft={draft} onDraft={change=>setDraft(current=>({...current,...change}))} disabled={false} waiting={false} onSend={()=>send(draft)}/>;
}
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function setup(send=vi.fn()){
  Element.prototype.scrollIntoView=vi.fn();
  const fetch=vi.fn().mockImplementation(()=>Promise.resolve(json({skills,errors:[]})));vi.stubGlobal('fetch',fetch);
  render(<Composer send={send}/>);
  return {fetch,send,input:screen.getByRole('textbox',{name:'你想做什么？'}) as HTMLTextAreaElement};
}
it('loads on slash, filters, chooses via keyboard, and sends an explicit skill',async()=>{
  const {fetch,send,input}=setup();
  expect(fetch).not.toHaveBeenCalled();
  await userEvent.type(input,'请用 /ing');
  await screen.findByRole('option',{name:/wiki-ingest/});
  expect(screen.queryByRole('option',{name:/wiki-lint/})).toBeNull();
  await userEvent.keyboard('{Enter}');
  expect(input.value).toBe('请用 /wiki-ingest ');
  expect(send).not.toHaveBeenCalled();
  expect(screen.queryByRole('listbox')).toBeNull();
  await waitFor(()=>expect(input.selectionStart).toBe(input.value.length));
  await userEvent.type(input,'收录这个链接');
  await userEvent.keyboard('{Enter}');
  expect(send).toHaveBeenCalledWith({text:'请用 /wiki-ingest 收录这个链接',skills:[skills[0]]});
});
it('supports arrows, Tab and Escape without consuming IME Enter',async()=>{
  const {input}=setup();
  await userEvent.type(input,'/');await screen.findByRole('option',{name:/wiki-ingest/});
  fireEvent.keyDown(input,{key:'Enter',isComposing:true});expect(input.value).toBe('/');
  await userEvent.keyboard('{ArrowDown}{Tab}');expect(input.value).toBe('/wiki-lint ');
  await waitFor(()=>expect(input.selectionStart).toBe(input.value.length));
  await userEvent.type(input,'/');await screen.findByRole('option',{name:/wiki-ingest/});
  await userEvent.keyboard('{Escape}');expect(screen.queryByRole('listbox')).toBeNull();
});
it('supports mouse selection in the middle of text and preserves the suffix',async()=>{
  const {input}=setup();
  await userEvent.type(input,'前文 /in 后文');
  input.setSelectionRange(6,6);fireEvent.select(input);
  await userEvent.click(await screen.findByRole('option',{name:/wiki-ingest/}));
  expect(input.value).toBe('前文 /wiki-ingest  后文');
});
it('shows skill fetch failures and allows retry without sending',async()=>{
  const {fetch,input,send}=setup();
  fetch.mockRejectedValueOnce(new Error('连接失败'));
  await userEvent.type(input,'/');await screen.findByRole('alert');
  await userEvent.click(screen.getByRole('button',{name:'重试'}));
  await screen.findByRole('option',{name:/wiki-ingest/});
  expect(send).not.toHaveBeenCalled();
});
it('searches Chinese descriptions and handles no results',async()=>{
  const {input}=setup();
  await userEvent.type(input,'/核验');
  await screen.findByRole('option',{name:/wiki-lint/});
  expect(screen.queryByRole('option',{name:/wiki-ingest/})).toBeNull();
  await userEvent.type(input,'不存在');
  expect(screen.getByRole('status').textContent).toBe('没有匹配的技能');
});

it('sends on Enter, adds a newline on Shift+Enter, and does not send during IME composition',async()=>{
  const {input,send}=setup();
  await userEvent.type(input,'第一行');
  await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
  await userEvent.type(input,'第二行');
  expect(input.value).toBe('第一行\n第二行');
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input,{key:'Enter',isComposing:true});
  fireEvent.keyDown(input,{key:'Enter',keyCode:229});
  expect(send).not.toHaveBeenCalled();
  await userEvent.keyboard('{Enter}');
  expect(send).toHaveBeenCalledExactlyOnceWith({text:'第一行\n第二行'});
});
it('Shift+Enter does not select a skill from the open menu',async()=>{
  const {input,send}=setup();
  await userEvent.type(input,'/ing');
  await screen.findByRole('option',{name:/wiki-ingest/});
  await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
  expect(input.value).toBe('/ing\n');
  expect(send).not.toHaveBeenCalled();
});
it('lists pathless ACP skills and commands for the selected project',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const entries=[{name:'compact',path:'',description:'整理上下文'},{name:'review',path:'',description:'检查代码'}];
  const fetch=vi.fn().mockResolvedValue(json({skills:entries,errors:[]}));
  vi.stubGlobal('fetch',fetch);
  let latest:Draft={text:''};
  function Harness(){
    const [draft,setDraft]=useState<Draft>({text:''});
    return <SkillInput runtime="agy" workspace="Demo" draft={draft} onDraft={change=>{const next={...draft,...change};latest=next;setDraft(next);}} disabled={false} waiting={false} onSend={vi.fn()}/>;
  }
  render(<Harness/>);
  const input=screen.getByRole('textbox',{name:'你想做什么？'});
  await userEvent.type(input,'/');
  await screen.findByRole('option',{name:/compact/});
  expect(fetch.mock.calls[0][0]).toBe('/api/agent/skills?workspace=Demo&runtime=agy');
  await userEvent.click(screen.getByRole('option',{name:/review/}));
  expect(latest).toEqual({text:'/review ',skills:[entries[1]]});
});

it('keeps dollar signs, URLs and filesystem paths out of slash completion',async()=>{
  const {input,fetch}=setup();
  await userEvent.type(input,'$wiki-ingest https://example.org/wiki-ingest a/b ');
  expect(fetch).not.toHaveBeenCalled();
  await userEvent.type(input,'/tmp/file');
  expect(screen.queryByRole('listbox')).toBeNull();
  await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
  await userEvent.type(input,'/ing');
  expect(await screen.findByRole('option',{name:/\/wiki-ingest/})).toBeTruthy();
});
it('selects a multi-word file reference without sending the query',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const send=vi.fn();
  const fetch=vi.fn(async()=>json({entries:[{name:'Agent Memory.md',path:'docs/Agent Memory.md',kind:'file'}]}));
  vi.stubGlobal('fetch',fetch);
  render(<Composer send={send}/>);
  const input=screen.getByRole('textbox') as HTMLTextAreaElement;
  await userEvent.type(input,'看看 @agent mem');
  await screen.findByRole('option');
  await userEvent.keyboard('{Enter}');
  expect(input.value).toBe('看看 @【文件 docs/Agent Memory.md】 ');
  expect(send).not.toHaveBeenCalled();
});
