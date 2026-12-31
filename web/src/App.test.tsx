import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {App} from './App';
import {agentState,library} from './testFixtures';
import type {AgentState} from './types';
let state:AgentState;
let sendResolve:(response:Response)=>void;
let fetchMock:ReturnType<typeof vi.fn>;
const json=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
beforeEach(()=>{
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('wiki.editorMode','source');
  state=structuredClone(agentState);
  history.replaceState(null,'','/agent');
  Element.prototype.scrollIntoView=vi.fn();Element.prototype.scrollTo=vi.fn();
  fetchMock=vi.fn((url:string,options?:RequestInit)=>{
    if(url==='/api/agent/skills')return Promise.resolve(json({skills:[],errors:[]}));
    if(url==='/api/library')return Promise.resolve(json(library));
    if(url==='/wiki/cards/abc123-test.md')return Promise.resolve(new Response('笔记卡片正文'));
    if(url==='/source/notes/test.md')return Promise.resolve(new Response('笔记原文正文'));
    if(url.startsWith('/api/annotations?'))return Promise.resolve(json([]));
    if(url.startsWith('/api/search?'))return Promise.resolve(json({results:[]}));
    if(url==='/api/journal')return Promise.resolve(json([{id:'entry',title:'测试随笔',preview:'随笔正文',modified:1}]));
    if(url==='/api/journal?id=entry')return Promise.resolve(json({title:'测试随笔',body:'随笔正文',revision:'r1'}));
    if(url==='/api/agent/models?runtime=agy')return Promise.resolve(json({models:[
      {model:'gemini-4-hydrogen-high',name:'Gemini 4 Hydrogen (High)'},
      {model:'gemini-4-hydrogen-low',name:'Gemini 4 Hydrogen (Low)'},
      {model:'orchestrator-neon',name:'Orchestrator (Neon)'},
    ]}));
    if(url==='/api/agent/models?runtime=dsh')return Promise.resolve(json({models:[
      {model:'flash',name:'Flash',efforts:['off','high'],default_effort:'off'},
      {model:'pro',name:'Pro',efforts:['low','max'],default_effort:'low'},
    ]}));
    if(url==='/api/agent/models')return Promise.resolve(json({models:[{model:'test-model',name:'Test Model',fast_tier:'priority',efforts:['low','high'],default_effort:'low'},{model:'other-model',name:'Other Model',fast_tier:null}]}));
    if(url==='/api/agent/connect')return Promise.resolve(json({ok:true}));
    if(url==='/api/agent/send')return new Promise<Response>(resolve=>{sendResolve=resolve;});
    if(url.startsWith('/api/agent/state')){
      if(!url.includes('after='))return Promise.resolve(json(state));
      return new Promise<Response>((_,reject)=>options?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));
    }
    throw new Error('Unexpected request: '+url);
  });
  vi.stubGlobal('fetch',fetchMock);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('refreshes the desktop library and open card in place without losing the draft',async()=>{
  vi.stubGlobal('wikiDesktop',true);
  history.replaceState(null,'','/doc/abc123');
  render(<App/>);
  await screen.findByText('笔记卡片正文');
  const dialog=await openCreateDialog();
  await userEvent.click(dialog.getByRole('tab',{name:'记一篇笔记'}));
  const body=await dialog.findByRole('textbox',{name:'正文'});
  await userEvent.type(body,'草稿');
  const original=fetchMock.getMockImplementation() as typeof fetch;
  fetchMock.mockImplementation((url:string,options?:RequestInit)=>url==='/wiki/cards/abc123-test.md'
    ?Promise.resolve(new Response('更新后的卡片')):original(url,options));
  window.dispatchEvent(new Event('wiki-desktop-refresh'));
  await screen.findByText('更新后的卡片');
  expect(fetchMock.mock.calls.filter(([url])=>url==='/api/library')).toHaveLength(2);
  expect(location.pathname).toBe('/doc/abc123');
  expect(screen.getByRole('textbox',{name:'正文'})).toHaveProperty('value','草稿');
});
it('switches between a note and a link in the same dialog without leaving the notes list',async()=>{
  history.replaceState(null,'','/library');
  render(<App/>);
  await screen.findByRole('heading',{name:'全部资料',level:2});
  const rail=screen.getByRole('navigation',{name:'快捷导航'});
  expect(within(rail).queryByRole('button',{name:'分类目录'})).toBeNull();
  await userEvent.click(within(rail).getByRole('link',{name:'笔记'}));
  await screen.findByRole('heading',{name:'笔记',level:2});
  expect(location.pathname+location.search).toBe('/notes');
  expect(within(rail).getByRole('link',{name:'笔记'}).getAttribute('aria-current')).toBe('page');
  expect(within(rail).getByRole('link',{name:'外部资料'}).getAttribute('aria-current')).toBeNull();
  const previous=location.href;
  const dialog=await openCreateDialog();
  const external=dialog.getByRole('tab',{name:'收录外部资料',selected:true});
  await userEvent.type(dialog.getByLabelText('资料链接'),'https://example.org');
  await userEvent.click(dialog.getByRole('button',{name:'补充说明'}));
  await userEvent.type(dialog.getByLabelText('补充说明'),'关注结论');
  const note=dialog.getByRole('tab',{name:'记一篇笔记'});
  await userEvent.click(note);
  await userEvent.type(await dialog.findByRole('textbox',{name:'正文'}),'我的想法');
  await userEvent.click(external);
  expect(dialog.getByLabelText('资料链接')).toHaveProperty('value','https://example.org');
  expect(dialog.getByLabelText('补充说明')).toHaveProperty('value','关注结论');
  await userEvent.click(note);
  expect(dialog.getByRole('textbox',{name:'正文'})).toHaveProperty('value','我的想法');
  expect(location.href).toBe(previous);
  expect(fetchMock.mock.calls.some(([url])=>url==='/api/notes'||url==='/api/agent/send')).toBe(false);
});
async function openCreateDialog(){
  const rail=within(await screen.findByRole('navigation',{name:'快捷导航'}));
  await userEvent.click(rail.getByRole('button',{name:'新建'}));
  return within(await screen.findByRole('dialog',{name:'新建或收录'}));
}
it('retains a quick note on failure, retries once with its own ID and preserves the full editor draft',async()=>{
  history.replaceState(null,'','/note-new');
  const original=fetchMock.getMockImplementation() as (url:string,options?:RequestInit)=>Promise<Response>;
  const writes:Record<string,unknown>[]=[];
  fetchMock.mockImplementation((url:string,options?:RequestInit)=>{
    if(url!=='/api/notes')return original(url,options);
    writes.push(JSON.parse(String(options?.body)));
    return Promise.resolve(writes.length===1?new Response('{"error":"连接失败"}',{status:503}):
      json({doc_id:'quick',title:'我的笔记',source:'source/notes/quick.md',revision:'r1'}));
  });
  render(<App/>);
  await userEvent.type(await screen.findByLabelText('标题（可选）'),'整页草稿');
  const originalDraft=sessionStorage.getItem('wiki.noteDraft');
  let dialog=await openCreateDialog();
  await userEvent.click(dialog.getByRole('tab',{name:'记一篇笔记'}));
  const title=await dialog.findByLabelText('标题（可选）');
  expect(title).toHaveProperty('value','');
  expect(dialog.getByRole('button',{name:'保存笔记'})).toHaveProperty('disabled',true);
  await userEvent.type(title,'我的笔记{Enter}');
  expect(document.activeElement).toBe(dialog.getByLabelText('正文'));
  await userEvent.keyboard('内容');
  await userEvent.click(dialog.getByRole('button',{name:'资料集'}));
  await userEvent.type(dialog.getByLabelText('添加资料集'),'项目 A{Enter}');
  await userEvent.click(dialog.getByRole('button',{name:'保存笔记'}));
  expect((await dialog.findByRole('alert')).textContent).toContain('连接失败');
  await userEvent.click(dialog.getByRole('button',{name:'关闭'}));
  dialog=await openCreateDialog();
  await userEvent.click(dialog.getByRole('tab',{name:'记一篇笔记'}));
  expect(await dialog.findByLabelText('正文')).toHaveProperty('value','内容');
  await userEvent.click(dialog.getByRole('button',{name:'保存笔记'}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(writes[0]).toEqual({draft_id:expect.any(String),title:'我的笔记',content:'内容',collections:['项目 A']});
  expect(writes).toEqual([writes[0],writes[0]]);
  expect(sessionStorage.getItem('wiki.quickNoteDraft')).toBeNull();
  expect(sessionStorage.getItem('wiki.noteDraft')).toBe(originalDraft);
  expect(location.pathname).toBe('/note-new');
});
it('validates external links in place and cancels without starting a task',async()=>{
  history.replaceState(null,'','/doc/abc123');
  render(<App/>);
  await screen.findByText('笔记卡片正文');
  const dialog=await openCreateDialog();
  const input=dialog.getByRole('textbox',{name:'资料链接'});
  await waitFor(()=>expect(document.activeElement).toBe(input));
  expect(input).toHaveProperty('value','');
  const submit=dialog.getByRole('button',{name:'收录'});
  expect(submit).toHaveProperty('disabled',true);
  fireEvent.change(input,{target:{value:'file:///tmp/example.md'}});
  await userEvent.click(submit);
  await userEvent.click(dialog.getByRole('button',{name:'取消'}));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(location.pathname).toBe('/doc/abc123');
  expect(fetchMock.mock.calls.some(([url])=>url==='/api/agent/send')).toBe(false);
});
it('opens the accepted Wiki thread after a retry and keeps the regular project draft unchanged',async()=>{
  state.workspaces=['Wiki','项目 A'];
  render(<App/>);
  await screen.findByText(/^已连接/);
  const sends=()=>fetchMock.mock.calls.filter(([url])=>url==='/api/agent/send').map(([,init])=>JSON.parse(init.body));
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'工作目录'}),'项目 A');
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'普通草稿');
  await userEvent.click(screen.getByRole('link',{name:'返回 Wiki'}));
  const reading=location.href;
  const dialog=await openCreateDialog();
  const input=dialog.getByRole('textbox',{name:'资料链接'});
  const url='https://example.org/a?q=1';
  fireEvent.change(input,{target:{value:url}});
  expect(sends()).toHaveLength(0);
  const submit=dialog.getByRole('button',{name:'收录'});
  await userEvent.click(submit);
  expect(submit).toHaveProperty('disabled',true);
  await waitFor(()=>expect(sends()).toHaveLength(1));
  const [submitted]=sends();
  expect(submitted.workspace??'Wiki').toBe('Wiki');
  expect(submitted).not.toHaveProperty('thread_id');
  expect(submitted).not.toHaveProperty('context_doc');
  expect(submitted.text).toContain(url);
  expect(submitted.text).toContain('收录');
  await act(async()=>sendResolve(new Response('{"error":"稍后重试"}',{status:503})));
  expect(location.href).toBe(reading);
  expect(input).toHaveProperty('value',url);
  await userEvent.click(dialog.getByRole('button',{name:'收录'}));
  await waitFor(()=>expect(sends()).toEqual([submitted,submitted]));
  state.sessions=[{id:'intake',title:'收录外部资料',state:'running',updated_at:1}];
  state.active=['intake'];
  state.thread={id:'intake',turns:[]};
  await act(async()=>sendResolve(json({thread_id:'intake'})));
  expect(location.pathname+location.search).toBe('/agent/intake');
  expect(screen.queryByRole('dialog')).toBeNull();
  await screen.findByText(/^已连接/);
  expect(screen.getByRole('link',{name:'返回 Wiki'}).getAttribute('href')).toBe('/');
  await userEvent.click(screen.getByRole('link',{name:'新建会话'}));
  expect(screen.getByRole('textbox',{name:'你想做什么？'})).toHaveProperty('value','普通草稿');
  expect(screen.getByRole('combobox',{name:'工作目录'})).toHaveProperty('value','项目 A');
});
it('reopens the accepted intake thread without resending when an editor blocked navigation',async()=>{
  history.replaceState(null,'','/note-new');
  vi.stubGlobal('confirm',vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true));
  render(<App/>);
  await userEvent.type(await screen.findByLabelText('标题（可选）'),'未保存的标题');
  const dialog=await openCreateDialog();
  fireEvent.change(dialog.getByRole('textbox',{name:'资料链接'}),{target:{value:'https://example.org/article'}});
  await userEvent.click(dialog.getByRole('button',{name:'收录'}));
  state.sessions=[{id:'accepted',title:'收录外部资料',state:'running',updated_at:1}];
  state.thread={id:'accepted',turns:[]};
  await act(async()=>sendResolve(json({thread_id:'accepted'})));
  expect(location.pathname).toBe('/note-new');
  await userEvent.click(dialog.getByRole('button',{name:'打开会话'}));
  expect(location.pathname+location.search).toBe('/agent/accepted');
  expect(fetchMock.mock.calls.filter(([url])=>url==='/api/agent/send')).toHaveLength(1);
});
it('filters collections and topics in library and switches to another list from the rail',async()=>{
  history.replaceState(null,'','/library');
  const data={...library,documents:library.documents.map((doc,i)=>i===0?{...doc,collections:['dots']}:doc)};
  const original=fetchMock.getMockImplementation() as (url:string,options?:RequestInit)=>Promise<Response>;
  fetchMock.mockImplementation((url:string,options?:RequestInit)=>url==='/api/library'?Promise.resolve(json(data)):original(url,options));
  render(<App/>);
  await screen.findByRole('heading',{name:'全部资料',level:2});
  const rail=screen.getByRole('navigation',{name:'快捷导航'});
  expect(within(rail).getByRole('link',{name:'专题文章'})).toBeTruthy();
  expect(document.getElementById('space-navigation')).toBeNull();
  // 通过资料列表筛选栏直接切到资料集与主题
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'按资料集筛选'}),'dots');
  await screen.findByRole('heading',{name:'dots',level:2});
  expect(screen.getByRole('searchbox',{name:'搜索知识库'}).closest('.document-list')).toBeTruthy();
  expect(screen.getByRole('heading',{name:'测试笔记',level:3})).toBeTruthy();
  expect(screen.queryByRole('heading',{name:'相关资料',level:3})).toBeNull();
  expect(within(rail).getByRole('link',{name:'外部资料'}).getAttribute('aria-current')).toBeNull();
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'按主题筛选'}),'agent');
  await screen.findByRole('heading',{name:'Agent 工程',level:2});
  // 直接从常驻窄栏切到外部资料
  await userEvent.click(within(rail).getByRole('link',{name:'外部资料'}));
  await screen.findByRole('heading',{name:'外部资料',level:2});
});
it('toggles the list from the rail and keyboard without a duplicate header button',async()=>{
  history.replaceState(null,'','/notes');
  localStorage.setItem('sspace.listCollapsed','true');
  render(<App/>);
  const rail=within(await screen.findByRole('navigation',{name:'快捷导航'}));
  expect(await screen.findByRole('region',{name:'资料列表'})).toBeTruthy();
  expect(rail.getAllByRole('group').map(group=>[
    group.getAttribute('aria-label'),
    within(group).getAllByRole('link').map(link=>[link.getAttribute('aria-label'),link.getAttribute('aria-expanded')]),
  ])).toEqual([
    ['资料与随笔',[['外部资料','false'],['专题文章','false'],['笔记','true'],['随笔','false']]],
    ['独立页面',[['关系图谱',null],['批注与阅读笔记',null]]],
  ]);
  for(const name of ['专题文章','外部资料','笔记']){
    const link=rail.getByRole('link',{name});
    await userEvent.click(link);
    await screen.findByRole('heading',{name,level:2});
    expect(link.getAttribute('aria-expanded')).toBe('true');
    expect(link.dataset.label).toBe(name);
    await userEvent.click(link);
    expect(link.getAttribute('aria-expanded')).toBe('false');
    expect(link.dataset.label).toBe(name);
    expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
    await userEvent.click(link);
    expect(screen.getByRole('heading',{name,level:2})).toBeTruthy();
  }
  expect(screen.queryByRole('button',{name:'收起资料列表'})).toBeNull();
  await userEvent.keyboard(']');
  expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
  expect(screen.queryByRole('button',{name:'展开资料列表'})).toBeNull();
  await userEvent.keyboard(']');
  expect(screen.getByRole('region',{name:'资料列表'})).toBeTruthy();
});
it('dismisses the list on selection, outside click and Escape, keeping its filters and reading position',async()=>{
  history.replaceState(null,'','/notes');
  render(<App/>);
  const notes=await screen.findByRole('link',{name:'笔记'});
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'按主题筛选'}),'agent');
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'排列方式'}),'title');
  await userEvent.click(screen.getByRole('heading',{name:'测试笔记',level:3}));
  await screen.findByText('笔记卡片正文');
  expect(location.pathname+location.search).toBe('/doc/abc123');
  expect(notes.getAttribute('aria-expanded')).toBe('false');
  await userEvent.click(screen.getByRole('link',{name:'原文'}));
  await screen.findByText('笔记原文正文');
  const reader=screen.getByRole('region',{name:'阅读区域'});
  reader.scrollTop=132;
  expect(location.pathname+location.search).toBe('/doc/abc123/source');
  const reading=location.href;
  for(const dismiss of [
    ()=>userEvent.click(screen.getByRole('button',{name:'关闭列表浮层'})),
    ()=>userEvent.keyboard('{Escape}'),
    ()=>userEvent.click(screen.getByRole('heading',{name:'测试笔记',level:3})),
  ]){
    await userEvent.click(notes);
    const list=screen.getByRole('region',{name:'资料列表'});
    expect(notes.getAttribute('aria-expanded')).toBe('true');
    expect(within(list).getByDisplayValue('Agent 工程')).toBeTruthy();
    expect(within(list).getByDisplayValue('标题排序')).toBeTruthy();
    await dismiss();
    expect(notes.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(notes);
    expect(screen.queryByRole('button',{name:'关闭列表浮层'})).toBeNull();
    expect(location.href).toBe(reading);
    expect(screen.getByRole('region',{name:'阅读区域'})).toBe(reader);
    expect(reader.scrollTop).toBe(132);
  }
});
async function openNoteFromList(){
  history.replaceState(null,'','/notes');
  render(<App/>);
  await userEvent.click(await screen.findByRole('heading',{name:'测试笔记',level:3}));
  await screen.findByText('笔记卡片正文');
  expect(location.pathname+location.search).toBe('/doc/abc123');
}
it('opens search with /, lets the user type ] and keeps the drawer dismissed after a delayed search',async()=>{
  await openNoteFromList();
  await userEvent.keyboard('/');
  const search=await screen.findByRole('searchbox',{name:'搜索知识库'});
  await waitFor(()=>expect(document.activeElement).toBe(search));
  await userEvent.keyboard(']');
  expect(screen.getByDisplayValue(']')).toBe(search);
  expect(screen.getByRole('region',{name:'资料列表'})).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
  await waitFor(()=>expect(fetchMock.mock.calls.some(([url])=>url.startsWith('/api/search?'))).toBe(true));
  expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
  await userEvent.click(screen.getByRole('link',{name:'笔记'}));
  expect(screen.getByRole('searchbox',{name:'搜索知识库'})).toHaveProperty('value',']');
});
it('switches lists without replacing the document until a journal entry is chosen',async()=>{
  await openNoteFromList();
  expect(screen.queryByRole('region',{name:'资料列表'})).toBeNull();
  const notes=screen.getByRole('link',{name:'笔记'});
  const journal=screen.getByRole('link',{name:'随笔'});
  await userEvent.keyboard(']');
  expect(notes.getAttribute('aria-expanded')).toBe('true');
  await userEvent.click(journal);
  const entry=await screen.findByRole('link',{name:/测试随笔/});
  expect(notes.getAttribute('aria-expanded')).toBe('false');
  expect(journal.getAttribute('aria-expanded')).toBe('true');
  expect(journal.dataset.label).toBe('随笔');
  expect(location.pathname).toBe('/doc/abc123');
  await userEvent.click(entry);
  await screen.findByRole('heading',{level:1,name:'测试随笔'});
  expect(journal.getAttribute('aria-expanded')).toBe('false');
  expect(journal.dataset.label).toBe('随笔');
  expect(screen.queryByRole('button',{name:'展开随笔列表'})).toBeNull();
  await userEvent.click(journal);
  expect(screen.getByRole('region',{name:'随笔列表'})).toBeTruthy();
  await userEvent.click(journal);
  expect(screen.queryByRole('region',{name:'随笔列表'})).toBeNull();
  expect(location.pathname+location.search).toBe('/journal/entry');
});
it('returns to the previous Wiki document and view after collapsing the workbench sidebar',async()=>{
  const path='/doc/abc123/source';
  history.replaceState(null,'',path);
  render(<App/>);
  await screen.findByText('笔记原文正文');
  await userEvent.click(screen.getByRole('link',{name:'工作台'}));
  await userEvent.click(await screen.findByRole('button',{name:'收起侧边栏'}));
  const back=screen.getByRole('link',{name:'返回 Wiki'});
  expect(back.getAttribute('href')).toBe(path);
  await userEvent.click(back);
  await screen.findByText('笔记原文正文');
  expect(location.pathname+location.search).toBe(path);
});
it('keeps separate drafts when leaving and returning to the conversation',async()=>{
  render(<App/>);
  await screen.findByText(/^已连接/);
  expect(screen.queryByRole('navigation',{name:'快捷导航'})).toBeNull();
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'尚未发送的草稿');
  await userEvent.click(screen.getByRole('link',{name:'返回 Wiki'}));
  await screen.findByRole('heading',{name:'知识总览'});
  await userEvent.click(screen.getByRole('link',{name:"工作台"}));
  await screen.findByText(/^已连接/);
  expect((screen.getByRole('textbox',{name:'你想做什么？'}) as HTMLTextAreaElement).value).toBe('尚未发送的草稿');
});
it('does not send duplicate turns and does not redirect when send finishes after navigation',async()=>{
  render(<App/>);await screen.findByText(/^已连接/);
  const input=screen.getByRole('textbox',{name:'你想做什么？'});
  await userEvent.type(input,'只读提问');
  fireEvent.keyDown(input,{key:'Enter'});
  fireEvent.keyDown(input,{key:'Enter'});
  await waitFor(()=>expect(fetchMock.mock.calls.filter(call=>call[0]==='/api/agent/send')).toHaveLength(1));
  await userEvent.click(screen.getByRole('link',{name:'返回 Wiki'}));
  await screen.findByRole('heading',{name:'知识总览'});
  await act(async()=>sendResolve(json({thread_id:'new-thread'})));
  expect(location.pathname+location.search).toBe('/');
  expect(screen.getByRole('heading',{name:'知识总览'})).toBeTruthy();
});
it('uses one workbench entry and sends follow-up tasks in the existing conversation',async()=>{
  history.replaceState(null,'','/agent/existing');
  state.sessions=[{id:'existing',title:'之前的核验',state:'completed',updated_at:1}];
  state.thread={id:'existing',turns:[]};
  render(<App/>);await screen.findByText(/^已连接/);
  expect(screen.queryByRole('link',{name:'工作台'})).toBeNull();
  expect(screen.getByRole('link',{name:'返回 Wiki'}).textContent).toBe('');
  expect(screen.queryByRole('link',{name:'收录资料'})).toBeNull();
  expect(screen.getByRole('combobox',{name:'模型'})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'添加资料'})).toBeNull();
  expect(screen.queryByRole('button',{name:'查看维护状态'})).toBeNull();
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'请修复刚才发现的问题');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  const call=fetchMock.mock.calls.find(call=>call[0]==='/api/agent/send')!;
  expect(JSON.parse(call[1].body)).toEqual({thread_id:'existing',text:'请修复刚才发现的问题'});
  await act(async()=>sendResolve(json({thread_id:'existing'})));
});
it('directs waiting users to the question form instead of a second message',async()=>{
  history.replaceState(null,'','/agent/existing');
  state.active=['existing'];
  state.sessions=[{id:'existing',title:'正在处理',state:'waiting',updated_at:1}];
  state.requests=[{id:7,method:'item/tool/requestUserInput',params:{threadId:'existing',questions:[{id:'scope',question:'处理哪些资料？'}]}}];
  render(<App/>);await screen.findByText(/^已连接/);
  expect((screen.getByRole('textbox',{name:'你想做什么？'}) as HTMLTextAreaElement).disabled).toBe(true);
  expect((screen.getByRole('textbox',{name:'处理哪些资料？'}) as HTMLInputElement).disabled).toBe(false);
  expect(screen.queryByRole('button',{name:'发送'})).toBeNull();
  expect(screen.getByRole('button',{name:'停止任务'})).toBeTruthy();
});
it('includes a chosen skill in the send request',async()=>{
  const skill={name:'ingest',description:'收录资料',path:'/skills/ingest/SKILL.md'};
  const original=fetchMock.getMockImplementation() as (url:string,options?:RequestInit)=>Promise<Response>;
  fetchMock.mockImplementation((url:string,options?:RequestInit)=>url==='/api/agent/skills'
    ?Promise.resolve(json({skills:[skill],errors:[]})):original(url,options));
  render(<App/>);await screen.findByText(/^已连接/);
  const input=screen.getByRole('textbox',{name:'你想做什么？'});
  await userEvent.type(input,'/ing');
  await userEvent.click(await screen.findByRole('option',{name:/ingest/}));
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  const call=fetchMock.mock.calls.find(call=>call[0]==='/api/agent/send')!;
  expect(JSON.parse(call[1].body)).toEqual({text:'/ingest ',skills:[skill]});
  await act(async()=>sendResolve(json({thread_id:'new-thread'})));
});
it('sends selected model and Fast, and disables Fast for unsupported models',async()=>{
  render(<App/>);await screen.findByText(/^已连接/);
  await screen.findByRole('option',{name:'Other Model'});
  await userEvent.click(screen.getByRole('checkbox',{name:'Fast'}));
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'模型'}),'other-model');
  const fast=screen.getByRole('checkbox',{name:'Fast'}) as HTMLInputElement;
  expect(fast.checked).toBe(false);expect(fast.disabled).toBe(true);
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'模型'}),'test-model');
  await userEvent.selectOptions(screen.getByLabelText('推理强度'),'high');
  await userEvent.click(fast);
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'继续');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  const call=fetchMock.mock.calls.find(call=>call[0]==='/api/agent/send')!;
  expect(JSON.parse(call[1].body)).toEqual({text:'继续',model:'test-model',effort:'high',fast:true});
  await act(async()=>sendResolve(json({thread_id:'new-thread'})));
});
it('restores model and Fast from an existing conversation',async()=>{
  history.replaceState(null,'','/agent/existing');
  state.sessions=[{id:'existing',title:'之前的会话',state:'completed',updated_at:1,model:'test-model',service_tier:'priority'}];
  render(<App/>);await screen.findByText(/^已连接/);
  await screen.findByRole('option',{name:'Other Model'});
  expect((screen.getByRole('checkbox',{name:'Fast'}) as HTMLInputElement).checked).toBe(true);
  await userEvent.click(screen.getByRole('checkbox',{name:'Fast'}));
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'关闭加速继续');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  const call=fetchMock.mock.calls.find(call=>call[0]==='/api/agent/send')!;
  expect(JSON.parse(call[1].body)).toEqual({thread_id:'existing',text:'关闭加速继续',fast:false});
  await act(async()=>sendResolve(json({thread_id:'existing'})));
});

it('keeps a standard historical session standard when the global default is Fast',async()=>{
  history.replaceState(null,'','/agent/existing');
  state.service_tier='priority';
  state.sessions=[{id:'existing',title:'普通会话',state:'completed',updated_at:1,model:'test-model',service_tier:null}];
  render(<App/>);await screen.findByText(/^已连接/);
  expect((screen.getByRole('checkbox',{name:'Fast'}) as HTMLInputElement).checked).toBe(false);
});

it('shows the sent message immediately and keeps it through new-thread navigation',async()=>{
  render(<App/>);await screen.findByText(/^已连接/);
  const input=screen.getByRole('textbox',{name:'你想做什么？'}) as HTMLTextAreaElement;
  await userEvent.type(input,'立即显示这条消息');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(document.querySelector('.agent-user-text')?.textContent).toBe('立即显示这条消息');
  expect(input.value).toBe('');
  expect(screen.queryByText('从一个问题开始')).toBeNull();
  await act(async()=>sendResolve(json({thread_id:'new-thread'})));
  await waitFor(()=>expect(location.pathname+location.search).toBe('/agent/new-thread'));
  expect(document.querySelector('.agent-user-text')?.textContent).toBe('立即显示这条消息');
});
it('retains a failed message and restores its input for retry',async()=>{
  render(<App/>);await screen.findByText(/^已连接/);
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'失败后不要丢失');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  await act(async()=>sendResolve(new Response(JSON.stringify({error:'服务暂不可用'}),{status:503})));
  expect(document.querySelector('.agent-user-text')?.textContent).toBe('失败后不要丢失');
  expect((screen.getByRole('textbox',{name:'你想做什么？'}) as HTMLTextAreaElement).value).toBe('失败后不要丢失');
  expect(screen.getByRole('alert').textContent).toContain('发送失败');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(document.querySelectorAll('.agent-user-text')).toHaveLength(1);
});
it('reconciles the optimistic bubble with a new turn even when an earlier message has identical text',async()=>{
  history.replaceState(null,'','/agent/existing');
  const user={id:'old-user',type:'userMessage' as const,content:[{type:'text',text:'继续'}]};
  state.sessions=[{id:'existing',title:'之前的会话',state:'completed',updated_at:1}];
  state.thread={id:'existing',turns:[{id:'old',status:'completed',items:[user]}]};
  let pollResolve:(response:Response)=>void=()=>{};
  const original=fetchMock.getMockImplementation() as (url:string,options?:RequestInit)=>Promise<Response>;
  fetchMock.mockImplementation((url:string,options?:RequestInit)=>url.includes('/api/agent/state?')&&url.includes('after=')
    ?new Promise<Response>(resolve=>{pollResolve=resolve;}):original(url,options));
  render(<App/>);await screen.findByText(/^已连接/);
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'继续');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(document.querySelectorAll('.agent-user-text')).toHaveLength(2);
  state.thread.turns.push({id:'new',status:'inProgress',items:[{...user,id:'new-user'}]});
  await act(async()=>pollResolve(json({...state,revision:2})));
  expect(document.querySelectorAll('.agent-user-text')).toHaveLength(2);
  await act(async()=>sendResolve(json({thread_id:'existing'})));
  expect(document.querySelectorAll('.agent-user-text')).toHaveLength(2);
});

it('starts a conversation in the selected project and keeps the project visible in history',async()=>{
  state.workspaces=['Wiki','项目 A','项目 B'];
  state.sessions=[{id:'old',workspace:'项目 A',title:'查看结构',state:'completed',updated_at:1}];
  render(<App/>);
  const group=(await screen.findByText('项目 A',{selector:'strong'})).closest('details')!;
  expect(group.open).toBe(true);
  await userEvent.click(within(group).getByText('项目 A'));
  expect(group.open).toBe(false);
  await userEvent.selectOptions(screen.getByRole('combobox',{name:'工作目录'}),'项目 B');
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'pwd');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  const call=fetchMock.mock.calls.find(call=>call[0]==='/api/agent/send')!;
  expect(JSON.parse(call[1].body)).toEqual({workspace:'项目 B',text:'pwd'});
  await act(async()=>sendResolve(json({thread_id:'new-thread'})));
});

it('starts DSH while another session runs and Codex is offline',async()=>{
  state.connected=false;
  state.active=['existing'];
  state.cli_defaults={dsh:{model:'flash',effort:'high'}};
  state.sessions=[{id:'existing',title:'其他任务',state:'running',updated_at:1}];
  render(<App/>);
  await userEvent.selectOptions(await screen.findByLabelText('运行时'),'dsh');
  expect(localStorage.getItem('wiki.runtime')).toBe('dsh');
  expect((screen.getByLabelText('Fast') as HTMLInputElement).disabled).toBe(true);
  await screen.findByRole('option',{name:'Flash'});
  expect((screen.getByLabelText('模型') as HTMLSelectElement).value).toBe('flash');
  expect((screen.getByLabelText('推理强度') as HTMLSelectElement).value).toBe('high');
  await userEvent.selectOptions(screen.getByLabelText('模型'),'pro');
  expect((screen.getByLabelText('推理强度') as HTMLSelectElement).value).toBe('low');
  await userEvent.selectOptions(screen.getByLabelText('推理强度'),'max');
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'新问题');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  const call=fetchMock.mock.calls.find(call=>call[0]==='/api/agent/send')!;
  expect(JSON.parse(call[1].body)).toEqual({runtime:'dsh',model:'pro',effort:'max',text:'新问题'});
});
it('opens a saved agy session without starting Codex',async()=>{
  history.replaceState(null,'','/agent/other');
  state.connected=false;
  state.sessions=[{id:'other',runtime:'agy',title:'原会话',state:'completed',updated_at:1}];
  render(<App/>);
  await screen.findByText(/^已安装/);
  expect((screen.getByLabelText('运行时') as HTMLSelectElement).disabled).toBe(true);
  expect(fetchMock.mock.calls.some(([url])=>url==='/api/agent/connect')).toBe(false);
  expect(fetchMock.mock.calls.some(([url])=>url==='/api/agent/models?runtime=agy')).toBe(true);
});

it('keeps the model list usable during manual refresh and on failure',async()=>{
  render(<App/>);
  await screen.findByRole('option',{name:'Other Model'});
  const model=screen.getByLabelText('模型') as HTMLSelectElement;
  const original=model.value;
  let finish!:(response:Response)=>void;
  fetchMock.mockImplementationOnce(()=>new Promise<Response>(resolve=>{finish=resolve;}));
  await userEvent.selectOptions(model,':refresh');
  expect(model.value).toBe(original);
  expect(screen.getByRole('status',{name:'正在刷新模型列表'})).toBeTruthy();
  expect((screen.getByLabelText('模型') as HTMLSelectElement).disabled).toBe(false);
  const call=fetchMock.mock.calls.find(([url])=>url==='/api/agent/models/refresh')!;
  expect(call[1].method).toBe('POST');
  expect(JSON.parse(call[1].body)).toEqual({runtime:'codex'});
  await act(async()=>finish(json({models:[{model:'latest',name:'Latest'}]})));
  await screen.findByRole('option',{name:'Latest'});
  expect(screen.queryByRole('option',{name:'Other Model'})).toBeNull();
  fetchMock.mockResolvedValueOnce(new Response('{"error":"offline"}',{status:502}));
  await userEvent.selectOptions(model,':refresh');
  await screen.findByText(/仍显示上次的模型列表/);
  expect(screen.getByRole('option',{name:'Latest'})).toBeTruthy();
  expect((screen.getByRole('option',{name:/刷新模型列表/}) as HTMLOptionElement).disabled).toBe(false);
});

it('allows renaming a running session but blocks archiving and deleting it',async()=>{
  state.sessions=[{id:'busy',title:'旧标题',state:'running',updated_at:1}];
  render(<App/>);
  const more=await screen.findByLabelText('会话操作 旧标题');
  await userEvent.click(more);
  for(const label of ['归档','删除'])expect((screen.getByRole('button',{name:label}) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(screen.getByRole('button',{name:'重命名'}));
  await userEvent.keyboard('试写{Escape}');
  expect(screen.queryByLabelText('会话名称')).toBeNull();
  await userEvent.click(screen.getByLabelText('会话操作 旧标题'));
  await userEvent.click(screen.getByRole('button',{name:'重命名'}));
  // 未修改直接点外部：退出重命名且不发请求
  await userEvent.click(document.body);
  expect(screen.queryByLabelText('会话名称')).toBeNull();
  expect(fetchMock.mock.calls.filter(([url])=>url==='/api/agent/sessions')).toHaveLength(0);
  // 修改后点外部：自动保存
  await userEvent.click(screen.getByLabelText('会话操作 旧标题'));
  await userEvent.click(screen.getByRole('button',{name:'重命名'}));
  fetchMock.mockResolvedValueOnce(json({ok:true}));
  await userEvent.keyboard('失焦保存');
  await userEvent.click(document.body);
  await waitFor(()=>expect(fetchMock.mock.calls.filter(([url])=>url==='/api/agent/sessions')).toHaveLength(1));
  expect(JSON.parse(fetchMock.mock.calls.find(([url])=>url==='/api/agent/sessions')![1].body)).toEqual({thread_id:'busy',action:'rename',title:'失焦保存'});
  // 回车保存同样生效
  await userEvent.click(screen.getByLabelText('会话操作 旧标题'));
  await userEvent.click(screen.getByRole('button',{name:'重命名'}));
  fetchMock.mockResolvedValueOnce(json({ok:true}));
  await userEvent.keyboard('新名称{Enter}');
  const calls=fetchMock.mock.calls.filter(([url])=>url==='/api/agent/sessions');
  expect(calls).toHaveLength(2);
  expect(JSON.parse(calls[1][1].body)).toEqual({thread_id:'busy',action:'rename',title:'新名称'});
});
it('shows archived sessions separately and asks before deleting the current one',async()=>{
  history.replaceState(null,'','/agent/saved');
  state.sessions=[{id:'saved',title:'留档',state:'completed',archived:true,updated_at:1}];
  render(<App/>);
  await screen.findByText('已归档会话');
  expect(document.querySelector('.project-group .agent-history-item')).toBeNull();
  await userEvent.click(screen.getByLabelText('会话操作 留档'));
  expect(screen.getByRole('button',{name:'取消归档'})).toBeTruthy();
  await userEvent.click(screen.getByRole('button',{name:'删除'}));
  const dialog=screen.getByRole('dialog',{name:'删除会话'});
  expect(dialog.textContent).toContain('原生 CLI 会话和项目文件会保留');
  await userEvent.click(within(dialog).getByRole('button',{name:'取消'}));
  expect(fetchMock.mock.calls.some(([url])=>url==='/api/agent/sessions')).toBe(false);
  await userEvent.click(screen.getByLabelText('会话操作 留档'));
  await userEvent.click(screen.getByRole('button',{name:'删除'}));
  fetchMock.mockResolvedValueOnce(json({ok:true}));
  await userEvent.click(within(screen.getByRole('dialog',{name:'删除会话'})).getByRole('button',{name:'确认删除'}));
  await waitFor(()=>expect(location.pathname+location.search).toBe('/agent'));
  expect(JSON.parse(fetchMock.mock.calls.find(([url])=>url==='/api/agent/sessions')![1].body)).toEqual({thread_id:'saved',action:'delete'});
});

it('filters sessions and toggles the desktop sidebar without flickering on switch',async()=>{
  state.workspaces=['Wiki','项目 A'];
  state.sessions=[
    {id:'s1',workspace:'Wiki',title:'整理读书笔记',state:'completed',updated_at:2},
    {id:'s2',workspace:'项目 A',title:'修复构建脚本',state:'running',updated_at:1},
  ];
  render(<App/>);
  await screen.findByText('整理读书笔记');
  const search=screen.getByRole('searchbox',{name:'筛选会话'});
  await userEvent.type(search,'构建');
  expect(screen.queryByText('整理读书笔记')).toBeNull();
  expect(screen.getByText('修复构建脚本')).toBeTruthy();
  await userEvent.click(screen.getByRole('button',{name:'清空筛选'}));
  expect(screen.getByText('整理读书笔记')).toBeTruthy();
  const toggle=screen.getByRole('button',{name:'收起侧边栏'});
  await userEvent.click(toggle);
  expect(document.querySelector('.agent-view')!.classList.contains('sidebar-collapsed')).toBe(true);
  expect(screen.getByRole('button',{name:'展开侧边栏'})).toBeTruthy();
  await userEvent.click(screen.getByRole('button',{name:'展开侧边栏'}));
  expect(document.querySelector('.agent-view')!.classList.contains('sidebar-collapsed')).toBe(false);
});

it('opens skills from the workbench without replacing the draft or opening search',async()=>{
  render(<App/>);
  await screen.findByText(/^已连接/);
  const input=screen.getByRole('textbox',{name:'你想做什么？'}) as HTMLTextAreaElement;
  await userEvent.type(input,'草稿');
  input.blur();
  await userEvent.keyboard('/');
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('草稿 /');
  expect(input.getAttribute('aria-controls')).toBe('skill-options');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('separates agy effort from the model and submits the native ID',async()=>{
  state.cli_defaults={agy:{model:'gemini-4-hydrogen-high'}};
  render(<App/>);
  await userEvent.selectOptions(await screen.findByLabelText('运行时'),'agy');
  await screen.findByRole('option',{name:'Gemini 4 Hydrogen'});
  const effort=screen.getByLabelText('推理强度') as HTMLSelectElement;
  expect(effort.value).toBe('high');
  expect((screen.getByLabelText('Fast') as HTMLInputElement).disabled).toBe(true);
  await userEvent.selectOptions(screen.getByLabelText('模型'),'orchestrator-neon');
  expect(effort.disabled).toBe(true);
  await userEvent.selectOptions(screen.getByLabelText('模型'),'gemini-4-hydrogen');
  await userEvent.selectOptions(effort,'low');
  await userEvent.type(screen.getByRole('textbox',{name:'你想做什么？'}),'你好');
  await userEvent.click(screen.getByRole('button',{name:'发送'}));
  const call=fetchMock.mock.calls.find(call=>call[0]==='/api/agent/send')!;
  expect(JSON.parse(call[1].body)).toEqual({runtime:'agy',model:'gemini-4-hydrogen-low',text:'你好'});
  await act(async()=>sendResolve(json({thread_id:'new-thread'})));
});

it('closes mobile history and clears the draft when starting a new session',async()=>{
  render(<App/>);
  await screen.findByText(/^已连接/);
  const input=screen.getByRole('textbox',{name:'你想做什么？'}) as HTMLTextAreaElement;
  await userEvent.type(input,'草稿');
  const historyButton=screen.getByRole('button',{name:'历史'});
  await userEvent.click(historyButton);
  expect(historyButton.getAttribute('aria-expanded')).toBe('true');
  await userEvent.click(screen.getByRole('link',{name:'新建会话'}));
  await waitFor(()=>expect(historyButton.getAttribute('aria-expanded')).toBe('false'));
  expect(input.value).toBe('');
  expect(screen.queryByRole('heading',{name:'Agent 工作台'})).toBeNull();
});
