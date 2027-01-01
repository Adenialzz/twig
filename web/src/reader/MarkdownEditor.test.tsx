import {StrictMode,useState} from 'react';
import {afterEach,beforeAll,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MarkdownEditor} from './MarkdownEditor';
import {library} from '../testFixtures';

beforeAll(()=>{Range.prototype.getClientRects=()=>[] as unknown as DOMRectList;Range.prototype.getBoundingClientRect=()=>new DOMRect();HTMLElement.prototype.scrollIntoView=vi.fn();});
beforeEach(()=>localStorage.clear());
afterEach(cleanup);
function Host({change=vi.fn(),initial='* 条目\n\n\n正文'}:{change?:(value:string)=>void;initial?:string}){
  const [value,setValue]=useState(initial);
  return <MarkdownEditor value={value} onChange={next=>{change(next);setValue(next);}} label="正文" placeholder="写正文" path="source/notes/test.md" library={library}><button>完成</button></MarkdownEditor>;
}
it('survives StrictMode setup and cleanup without duplicate editor DOM or accidental edits',async()=>{
  const change=vi.fn();const view=render(<StrictMode><Host change={change}/></StrictMode>);
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'正文'}).getAttribute('contenteditable')).toBe('true'),{timeout:3000});
  expect(view.container.querySelectorAll('.ProseMirror')).toHaveLength(1);
  fireEvent.click(screen.getByText('源码'));expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toBe('* 条目\n\n\n正文');
  fireEvent.click(screen.getByText('可视'));
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'正文'}).getAttribute('contenteditable')).toBe('true'));
  expect(view.container.querySelectorAll('.ProseMirror')).toHaveLength(1);expect(change).not.toHaveBeenCalled();
});
it('retains edits across source and visual mode, including immediate DOM input',async()=>{
  render(<Host initial="原文"/>);
  const input=await screen.findByRole('textbox',{name:'正文'});
  await act(async()=>{input.querySelector('p')!.textContent='即时输入';fireEvent.input(input);});
  fireEvent.click(screen.getByText('源码'));expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toContain('即时输入');
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'**源码新输入**'}});
  fireEvent.click(screen.getByText('可视'));await waitFor(()=>expect(screen.getByRole('textbox',{name:'正文'}).querySelector('strong')?.textContent).toBe('源码新输入'));
});
it('falls back before importing unsupported content and preserves the exact original',async()=>{
  const change=vi.fn();render(<Host change={change} initial={'公式 \\(x\\)'}/>);
  await waitFor(()=>expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toBe('公式 \\(x\\)'));
  expect(screen.getByRole('button',{name:'第 1 行'})).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('源码');expect(change).not.toHaveBeenCalled();
});

it('edits a formula in place and synchronously commits before switching to source',async()=>{
  const change=vi.fn();render(<Host initial="$x$" change={change}/>);
  fireEvent.click(await screen.findByRole('button',{name:'编辑公式'}));
  const field=screen.getByRole('textbox',{name:'原地编辑 Markdown'});
  expect(screen.queryByRole('group',{name:'编辑公式'})).toBeNull();
  fireEvent.input(field,{target:{value:'$\\alpha$'}});fireEvent.click(screen.getByRole('button',{name:'源码'}));
  expect((screen.getByRole('textbox',{name:'正文'}) as HTMLTextAreaElement).value.trim()).toBe('$\\alpha$');
  expect(change).toHaveBeenLastCalledWith(expect.stringContaining('$\\alpha$'));
});
it('shows only actual Milkdown keymaps on toolbar button titles and focuses body start',async()=>{
  let handle:import('./MarkdownEditor').MarkdownEditorHandle|null=null;
  function Probe(){
    const [value,setValue]=useState('第一行\n\n第二行');
    return <MarkdownEditor ref={el=>{handle=el;}} value={value} onChange={setValue} label="正文" placeholder="写正文" path="source/notes/test.md" library={library}><button>完成</button></MarkdownEditor>;
  }
  render(<Probe/>);
  const bold=await screen.findByRole('button',{name:'粗体'});
  await waitFor(()=>expect(bold.hasAttribute('disabled')).toBe(false));
  expect(bold.getAttribute('title')).toMatch(/粗体（(?:⌘|Ctrl\+)B）/);
  expect(screen.getByRole('button',{name:'斜体'}).getAttribute('title')).toMatch(/斜体（(?:⌘|Ctrl\+)I）/);
  expect(screen.getByRole('button',{name:'引用'}).getAttribute('title')).toMatch(/引用（(?:⌘⇧|Ctrl\+Shift\+)B）/);
  expect(screen.getByRole('button',{name:'撤销'}).getAttribute('title')).toMatch(/撤销（(?:⌘|Ctrl\+)Z）/);
  expect(screen.getByRole('button',{name:'重做'}).getAttribute('title')).toMatch(/重做（/);
  expect(screen.getByRole('button',{name:'任务列表'}).getAttribute('title')).toBe('任务列表');
  expect(screen.getByRole('button',{name:'链接'}).getAttribute('title')).toBe('链接');
  expect(screen.getByRole('button',{name:'图片'}).getAttribute('title')).toBe('图片');
  expect(screen.getByRole('button',{name:'公式'}).getAttribute('title')).toBe('公式');
  expect(screen.getByRole('button',{name:'插入表格'}).getAttribute('title')).toBe('插入表格');

  handle!.focus();
  expect(document.activeElement).toBe(screen.getByRole('textbox',{name:'正文'}));

  fireEvent.click(screen.getByRole('button',{name:'源码'}));
  const area=screen.getByLabelText('正文') as HTMLTextAreaElement;
  area.setSelectionRange(3,3);
  area.blur();
  handle!.focus();
  expect(document.activeElement).toBe(area);
  expect(area.selectionStart).toBe(0);
  expect(area.selectionEnd).toBe(0);
});

it('shows active formatting state, insertion-only more menu, table bar, word count and edit-only switch notice',async()=>{
  render(<Host initial={'## 二级标题\n\n**粗体**\n\n| 列 |\n| --- |\n| 值 |'}/>);
  const editor=await screen.findByRole('textbox',{name:'正文'});
  await waitFor(()=>expect(screen.getByRole('button',{name:'粗体'}).hasAttribute('disabled')).toBe(false));

  // Word count in footer.
  expect(document.querySelector('.editor-word-count')?.textContent).toContain('字');

  // More menu no longer contains table operations.
  expect(screen.queryByText('表格操作')).toBeNull();
  expect(screen.queryByRole('button',{name:'下方加行'})).toBeNull();

  // Switching mode WITHOUT editing shows no undo-history reset notice.
  fireEvent.click(screen.getByRole('button',{name:'源码'}));
  expect(screen.queryByText(/撤销历史/)).toBeNull();

  // Edit in source mode, then switch back -> shows notice once.
  const source=screen.getByLabelText('正文') as HTMLTextAreaElement;
  fireEvent.change(source,{target:{value:'## 二级标题\n\n**粗体修改**\n\n| 列 |\n| --- |\n| 值 |'}});
  fireEvent.click(screen.getByRole('button',{name:'可视'}));
  expect(await screen.findByText(/撤销历史已重置/)).toBeTruthy();

  // Second edit + switch does not show the notice again.
  const visual2=await screen.findByRole('textbox',{name:'正文'});
  await act(async()=>{visual2.querySelector('h2')!.textContent='再改一次';fireEvent.input(visual2);});
  fireEvent.click(screen.getByRole('button',{name:'源码'}));
  expect(screen.queryByText(/撤销历史已重置/)).toBeNull();
  expect(editor).toBeTruthy();
});

it('shows word count near-limit warning and wide-screen split toggle in source mode',async()=>{
  localStorage.setItem('wiki.editorMode','source');
  Object.defineProperty(HTMLElement.prototype,'clientWidth',{configurable:true,get:()=>1200});
  function WideHost(){
    const [value,setValue]=useState('x'.repeat(90));
    return <div className="note-page"><MarkdownEditor value={value} onChange={setValue} label="正文" placeholder="写正文" path="source/notes/test.md" library={library} maxLength={100}><button>完成</button></MarkdownEditor></div>;
  }
  render(<WideHost/>);
  expect(document.querySelector('.editor-word-count')?.textContent).toBe('90 / 100 字');
  expect(document.querySelector('.editor-word-count')?.className).toContain('near-limit');

  const splitBtn=screen.getByRole('button',{name:'分栏'});
  expect(splitBtn.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(splitBtn);
  expect(splitBtn.getAttribute('aria-pressed')).toBe('true');
  expect(localStorage.getItem('wiki.editorSplit')).toBe('1');
  expect(document.querySelector('.editor-split-preview')).toBeTruthy();
  Reflect.deleteProperty(HTMLElement.prototype,'clientWidth');
});

it('renders live editor TOC into tocTarget and jumps cursor + scroll in source and visual modes',async()=>{
  localStorage.setItem('wiki.editorMode','source');
  const tocTarget=document.createElement('div');
  document.body.append(tocTarget);
  const pane=document.createElement('div');
  pane.scrollTo=vi.fn();
  document.body.append(pane);

  function TocHost(){
    const [value,setValue]=useState('## 第一节\n\n正文\n\n## 重复\n\n中间\n\n## 重复');
    return <MarkdownEditor value={value} onChange={setValue} label="正文" placeholder="写正文" path="source/notes/test.md" library={library}
      tocTarget={tocTarget} positionPane={{current:pane}}><button>完成</button></MarkdownEditor>;
  }
  render(<TocHost/>);

  const buttons=()=>[...tocTarget.querySelectorAll<HTMLButtonElement>('.page-toc .toc-links button')];
  expect(buttons().map(b=>b.textContent)).toEqual(['第一节','重复','重复']);

  // Clicking the second duplicate heading moves textarea caret to its exact offset and scrolls pane.
  const source=screen.getByLabelText('正文') as HTMLTextAreaElement;
  fireEvent.click(buttons()[2]);
  expect(document.activeElement).toBe(source);
  expect(source.selectionStart).toBe(source.value.lastIndexOf('## 重复'));
  expect(pane.scrollTo).toHaveBeenCalled();

  // Updating content updates TOC immediately; clearing headings removes TOC.
  fireEvent.change(source,{target:{value:'# 新标题\n\n内容'}});
  expect(buttons().map(b=>b.textContent)).toEqual(['新标题']);

  // Visual mode jump focuses heading and scrolls pane.
  fireEvent.click(screen.getByRole('button',{name:'可视'}));
  const visual=await screen.findByRole('textbox',{name:'正文'});
  await waitFor(()=>expect(screen.getByRole('button',{name:'粗体'}).hasAttribute('disabled')).toBe(false));
  (pane.scrollTo as ReturnType<typeof vi.fn>).mockClear();
  fireEvent.click(buttons()[0]);
  expect(document.activeElement).toBe(visual);
  expect(pane.scrollTo).toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button',{name:'源码'}));
  fireEvent.change(screen.getByLabelText('正文'),{target:{value:'没有标题的纯正文'}});
  expect(tocTarget.querySelector('.page-toc')).toBeNull();
  tocTarget.remove();pane.remove();
});

it('keeps 编辑提示 open when clicking inside cheatsheet and closes on outside pointerdown',()=>{
  const view=render(<Host initial="正文"/>);
  const details=view.container.querySelector('details.editor-help') as HTMLDetailsElement;
  fireEvent.click(details.querySelector('summary')!);
  expect(details.open).toBe(true);
  fireEvent.pointerDown(details.querySelector('.editor-cheatsheet strong')!);
  expect(details.open).toBe(true);
  fireEvent.pointerDown(document.body);
  expect(details.open).toBe(false);
});

it('locates misaligned sibling list items without editing source',async()=>{
  const change=vi.fn(),initial='前言\n\n1. 第一项\n     - 甲\n  2. 第二项\n    - 乙\n  3. 第三项\n    - 丙';
  render(<Host change={change} initial={initial}/>);
  const second=await screen.findByRole('button',{name:'第 5 行'});
  expect(screen.getByText('列表缩进可能影响排版')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('删去行首 2 个空格');
  const input=screen.getByLabelText('正文') as HTMLTextAreaElement;
  fireEvent.click(second);
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(initial.indexOf('  2.'));
  fireEvent.click(screen.getByRole('button',{name:'第 7 行'}));
  expect(input.selectionStart).toBe(initial.indexOf('  3.'));
  expect(input.value).toBe(initial);
  expect(change).not.toHaveBeenCalled();
  fireEvent.change(input,{target:{value:initial.replace(/^  (?=\d)/gm,'')}});
  expect(screen.queryByText('第 5 行')).toBeNull();
  fireEvent.click(screen.getByText('可视'));
  await waitFor(()=>expect(screen.getByRole('textbox').getAttribute('contenteditable')).toBe('true'));
});

it('dismisses the syntax notice without changing the source or cursor',async()=>{
  const change=vi.fn(),initial='前言\n\n1. 第一项\n     - 甲\n  2. 第二项\n    - 乙';
  render(<Host change={change} initial={initial}/>);
  fireEvent.click(await screen.findByRole('button',{name:'第 5 行'}));
  fireEvent.click(screen.getByRole('button',{name:'关闭语法提示'}));
  expect(screen.queryByRole('status')).toBeNull();
  const input=screen.getByLabelText('正文') as HTMLTextAreaElement;
  expect(input.value).toBe(initial);
  expect(input.selectionStart).toBe(initial.indexOf('  2.'));
  expect(change).not.toHaveBeenCalled();
});
