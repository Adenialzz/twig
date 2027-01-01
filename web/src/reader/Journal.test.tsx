import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {Journal} from './Journal';
import {library} from '../testFixtures';

beforeEach(()=>{localStorage.clear();localStorage.setItem('wiki.editorMode','source');Element.prototype.scrollTo=vi.fn();Element.prototype.scrollIntoView=vi.fn();});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();history.replaceState(null,'','/');});

it('moves focus to body on title Enter and handles Ctrl+S / Ctrl+Enter and save state text',async()=>{
  let resolveSave!:(value:unknown)=>void;
  let saveCalls=0;
  const fetch=vi.fn((url:string,options?:RequestInit)=>{
    if(url==='/api/journal'&&!options?.method)return Promise.resolve({ok:true,json:async()=>[]});
    if(url.startsWith('/api/journal?id='))return Promise.resolve({ok:true,json:async()=>({title:'',body:'',revision:''})});
    saveCalls++;
    if(saveCalls===1)return new Promise(resolve=>{resolveSave=resolve;});
    return Promise.resolve({ok:true,json:async()=>({title:'今日随笔',body:'完成内容',revision:'r2'})});
  });
  vi.stubGlobal('fetch',fetch);

  render(<Journal id="11111111-1111-1111-1111-111111111111" library={library} newEntry={true}/>);
  const title=await screen.findByLabelText('随笔标题') as HTMLInputElement;
  const body=screen.getByLabelText('随笔正文') as HTMLTextAreaElement;
  expect(screen.getByText('已保存')).toBeTruthy();

  fireEvent.change(title,{target:{value:'今日随笔'}});
  title.focus();
  fireEvent.keyDown(title,{key:'Enter',isComposing:true});
  expect(document.activeElement).toBe(title);

  fireEvent.keyDown(title,{key:'Enter'});
  expect(document.activeElement).toBe(body);
  expect(body.selectionStart).toBe(0);

  fireEvent.change(body,{target:{value:'正文第一句'}});
  expect(screen.getByText('编辑中…')).toBeTruthy();
  const saveEvent=new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true});
  body.dispatchEvent(saveEvent);
  expect(saveEvent.defaultPrevented).toBe(true);
  await waitFor(()=>expect(screen.getByText('正在保存…')).toBeTruthy());

  await act(async()=>resolveSave({ok:true,json:async()=>({title:'今日随笔',body:'正文第一句',revision:'r1'})}));
  await waitFor(()=>expect(screen.getByText(/^已保存 · \d{2}:\d{2}$/)).toBeTruthy());
  expect(screen.getByLabelText('随笔正文')).toBeTruthy();

  fireEvent.change(body,{target:{value:'完成内容'}});
  fireEvent.keyDown(body,{key:'Enter',ctrlKey:true});
  await screen.findByRole('button',{name:'编辑随笔'});
  expect(saveCalls).toBe(2);
});

it('handles back button cleanly for clean and dirty journal edits and toggles list pane',async()=>{
  const rows=[{id:'11111111-1111-1111-1111-111111111111',title:'已有随笔',preview:'已有正文',modified:1700000000}];
  const fetch=vi.fn((url:string)=>url==='/api/journal'
    ?Promise.resolve({ok:true,json:async()=>rows})
    :Promise.resolve({ok:true,json:async()=>({title:'已有随笔',body:'已有正文',revision:'r1'})}));
  vi.stubGlobal('fetch',fetch);
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);

  render(<Journal id="11111111-1111-1111-1111-111111111111" library={library} newEntry={false}/>);
  await screen.findByLabelText('随笔正文');
  fireEvent.click(screen.getByRole('button',{name:'完成'}));
  await screen.findByRole('heading',{name:'已有随笔',level:1});
  expect(screen.getByRole('region',{name:'随笔列表'})).toBeTruthy();

  fireEvent.click(screen.getByRole('button',{name:'收起随笔列表'}));
  expect(document.querySelector('.library')!.classList.contains('list-collapsed')).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'展开随笔列表'}));
  expect(document.querySelector('.library')!.classList.contains('list-collapsed')).toBe(false);

  fireEvent.click(screen.getByRole('button',{name:'编辑随笔'}));
  expect(screen.getByRole('heading',{name:'编辑随笔',level:1})).toBeTruthy();

  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  expect(confirm).not.toHaveBeenCalled();
  await screen.findByRole('button',{name:'编辑随笔'});

  fireEvent.click(screen.getByRole('button',{name:'编辑随笔'}));
  fireEvent.change(screen.getByLabelText('随笔正文'),{target:{value:'未保存修改'}});
  expect(screen.queryByText('放弃未保存修改')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('随笔正文')).toBeTruthy();

  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button',{name:'返回'}));
  await screen.findByRole('button',{name:'编辑随笔'});
  expect(within(screen.getByRole('region',{name:'随笔阅读区域'})).getByText('已有正文')).toBeTruthy();
});
it('offers a link back to the journal list on load failure and ignores stale list responses',async()=>{
  let resolveFirstList!:(value:unknown)=>void;
  let listCalls=0;
  const fetch=vi.fn((url:string)=>{
    if(url==='/api/journal'){
      listCalls++;
      if(listCalls===1)return new Promise(resolve=>{resolveFirstList=resolve;});
      return Promise.resolve({ok:true,json:async()=>[{id:'new',title:'最新标题',preview:'',modified:1700000100}]});
    }
    return Promise.resolve({ok:true,json:async()=>({title:'',body:'',revision:''})});
  });
  vi.stubGlobal('fetch',fetch);

  render(<Journal id="missing-id" library={library} newEntry={false}/>);
  expect(await screen.findByRole('link',{name:/返回随笔列表/})).toBeTruthy();
  await act(async()=>resolveFirstList({ok:true,json:async()=>[{id:'old',title:'旧标题',preview:'',modified:1700000000}]}));
  expect(await screen.findByText('旧标题')).toBeTruthy();
});

it('keeps scroll position in the journal editor across autosave and restores saved editor position',async()=>{
  const id='22222222-2222-2222-2222-222222222222';
  localStorage.setItem(`wiki.editorPosition.journal/${id}.md.source`,JSON.stringify({page:360}));
  const fetch=vi.fn((url:string,options?:RequestInit)=>{
    if(url==='/api/journal'&&!options?.method)return Promise.resolve({ok:true,json:async()=>[{id,title:'长随笔',preview:'第一段',modified:1700000000}]});
    if(url.startsWith('/api/journal?id='))return Promise.resolve({ok:true,json:async()=>({title:'长随笔',body:'第一段',revision:'r1'})});
    return Promise.resolve({ok:true,json:async()=>({title:'长随笔',body:'第一段\n新增内容',revision:'r2'})});
  });
  vi.stubGlobal('fetch',fetch);

  const protoScrollTo=vi.fn(function(this:Element,arg?:ScrollToOptions|number){
    if(typeof arg==='object'&&arg&&typeof arg.top==='number')this.scrollTop=arg.top;
  });
  Element.prototype.scrollTo=protoScrollTo as typeof Element.prototype.scrollTo;
  render(<Journal id={id} library={library} newEntry={false}/>);
  await screen.findByLabelText('随笔正文');
  const readerPane=screen.getByRole('region',{name:'随笔阅读区域'});
  const readerScrollTo=vi.fn();
  readerPane.scrollTo=readerScrollTo as typeof readerPane.scrollTo;

  const body=screen.getByLabelText('随笔正文') as HTMLTextAreaElement;
  const scrollBody=document.querySelector('.editor-scroll-body') as HTMLDivElement;
  expect(scrollBody.scrollTop).toBe(360);

  protoScrollTo.mockClear();
  readerScrollTo.mockClear();
  scrollBody.scrollTop=520;
  fireEvent.change(body,{target:{value:'第一段\n新增内容'}});
  await waitFor(()=>expect(screen.getByText(/^已保存 · \d{2}:\d{2}$/)).toBeTruthy(),{timeout:3000});
  expect(protoScrollTo).not.toHaveBeenCalled();
  expect(readerScrollTo).not.toHaveBeenCalled();
  expect(scrollBody.scrollTop).toBe(520);
});

it('sorts journal titles and searches only journal entries',async()=>{
  const rows=[{id:'b',title:'B',preview:'',modified:2},{id:'a',title:'A',preview:'',modified:1}];
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>new Response(JSON.stringify(url==='/api/journal?q=park'?rows.slice(1):rows))));
  render(<Journal library={library} newEntry={false}/>);
  const list=within(screen.getByRole('region',{name:'随笔列表'}));
  await list.findByText('B');
  fireEvent.click(list.getByText('标题排序'));
  expect(list.getAllByRole('heading',{level:3}).map(el=>el.textContent)).toEqual(['A','B']);
  fireEvent.click(list.getByText('手动排序'));
  fireEvent.click(list.getAllByRole('button',{name:'下移'})[0]);
  expect(list.getAllByRole('heading',{level:3}).map(el=>el.textContent)).toEqual(['A','B']);
  fireEvent.click(list.getByRole('button',{name:'置顶 B'}));
  expect(list.getAllByRole('heading',{level:3}).map(el=>el.textContent)).toEqual(['B','A']);
  const input=list.getByRole('searchbox',{name:'搜索随笔'});
  fireEvent.change(input,{target:{value:'park'}});
  fireEvent.keyDown(input,{key:'Enter'});
  await list.findByText('1 篇');
  expect(list.queryByText('B')).toBeNull();
  fireEvent.click(list.getByLabelText('清空搜索'));
  await list.findByText('B');
});
