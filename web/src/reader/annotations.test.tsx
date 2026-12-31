import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {locateRange,paintAnnotations,selectionAnchor,type Annotation} from './annotations';
import {Markdown} from '../Markdown';
import {library} from '../testFixtures';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const anchor={quote:'目标文字',prefix:'前文',suffix:'后文',start:2};
const item:Annotation={id:'one',anchor,comments:[{id:'c',text:'我的评论'}]};
describe('annotation anchors',()=>{
  it('keeps paragraph separators in cross-paragraph anchors without painting them',()=>{
    const root=document.createElement('article');
    root.innerHTML='<p>首段</p>\n<p>次段</p>\n<p>后文</p>';
    const original=root.textContent;
    const crossParagraph={...item,anchor:{quote:'首段\n次段\n',prefix:'',suffix:'后文',start:0}};
    const later={...item,id:'two',anchor:{quote:'后文',prefix:crossParagraph.anchor.quote,suffix:'',start:6}};
    paintAnnotations(root,[crossParagraph,later]);
    expect(root.textContent).toBe(original);
    expect([...root.querySelectorAll('mark')].map(mark=>mark.textContent)).toEqual(['首段','次段','后文']);
  });
  it('relocates after edits and refuses ambiguous or deleted text',()=>{
    expect(locateRange('新增前文目标文字后文',anchor)?.start).toBe(4);
    expect(locateRange('前文目标文字后文；前文目标文字后文',anchor)).toBeNull();
    expect(locateRange('前文已删除后文',anchor)).toBeNull();
  });
  it('excludes code-copy button text from annotation anchors',()=>{
    const root=document.createElement('article');
    root.innerHTML='<pre><code>const x = 1;</code><button class="code-copy">复制</button></pre><p>后文</p>';
    const codeText=root.querySelector('code')!.firstChild!;
    const range=document.createRange();
    range.setStart(codeText,6);range.setEnd(codeText,12);
    const result=selectionAnchor(root,range);
    expect(result?.quote).toBe('x = 1;');
    expect(result?.suffix).not.toContain('复制');
  });
  it('selects across inline formatting and paints overlapping marks without losing content',()=>{
    const root=document.createElement('article');root.innerHTML='<p>前文<strong>目标</strong>文字后文</p>';
    const range=document.createRange();range.setStart(root.querySelector('strong')!.firstChild!,0);range.setEnd(root.querySelector('p')!.lastChild!,2);
    expect(selectionAnchor(root,range)).toEqual(anchor);
    const second={...item,id:'two',anchor:{quote:'文字后文',prefix:'前文目标',suffix:'',start:4}};
    paintAnnotations(root,[item,second]);
    expect(root.querySelector('[data-annotations="one two"]')?.textContent).toBe('文字');
    expect(root.textContent).toBe('前文目标文字后文');
    paintAnnotations(root,[]);expect(root.querySelector('mark')).toBeNull();expect(root.querySelector('strong')?.textContent).toBe('目标');
  });
  it('paints the full matched span when whitespace expands in fuzzy relocation',()=>{
    const root=document.createElement('article');
    root.innerHTML='<p>prefix foo   bar suffix</p>';
    const fuzzy:Annotation={id:'ws',anchor:{quote:'foo bar',prefix:'prefix ',suffix:' suffix',start:7},comments:[]};
    paintAnnotations(root,[fuzzy]);
    expect(root.querySelector('mark')?.textContent).toBe('foo   bar');
  });
});
it('loads persisted comments, marks text and adds comments through the write API',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>[item]}).mockResolvedValueOnce({ok:true,json:async()=>[{...item,comments:[...item.comments,{id:'d',text:'新增评论'}]}]});vi.stubGlobal('fetch',fetch);
  const view=render(<Markdown text="前文**目标**文字后文" library={library} annotationKey="doc:a:card"/>);
  await waitFor(()=>expect(view.container.querySelector('mark')).not.toBeNull());
  fireEvent.click(view.container.querySelector('mark')!);
  expect(view.getByText('我的评论')).toBeTruthy();
  fireEvent.change(view.getByRole('textbox',{name:'评论内容'}),{target:{value:'新增评论'}});
  fireEvent.click(view.getByRole('button',{name:'添加评论'}));
  await waitFor(()=>expect(view.getByText('新增评论')).toBeTruthy());
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({key:'doc:a:card',action:'comment',id:'one',text:'新增评论'});
  expect(fetch.mock.calls[1][1].headers['X-Wiki-Request']).toBe('agent-wiki');
});
it('keeps orphan comments accessible after content changes',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>[item]}));
  const view=render(<Markdown text="原文已经改写" library={library} annotationKey="doc:a:source"/>);
  await waitFor(()=>expect(view.getByRole('button',{name:'批注（1）'})).toBeTruthy());
  fireEvent.click(view.getByRole('button',{name:'批注（1）'}));
  expect(view.getByText('我的评论')).toBeTruthy();expect(view.getByText(/暂时无法定位/)).toBeTruthy();
});
it('creates a selected underline and keeps the selection available after a save error',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>[]}).mockRejectedValueOnce(new Error('保存失败')).mockResolvedValueOnce({ok:true,json:async()=>[item]});vi.stubGlobal('fetch',fetch);
  const view=render(<Markdown text="前文**目标**文字后文" library={library} annotationKey="doc:a:card"/>);
  await waitFor(()=>expect(view.getByText('选中文字可划线或评论')).toBeTruthy());
  const strong=view.container.querySelector('strong')!,p=strong.parentElement!;
  const range=document.createRange();range.setStart(strong.firstChild!,0);range.setEnd(p.lastChild!,2);
  range.getBoundingClientRect=()=>({left:100,bottom:100}) as DOMRect;
  window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range);
  fireEvent.mouseUp(p);fireEvent.click(view.getByRole('button',{name:'划线'}));
  await waitFor(()=>expect(view.getByRole('alert').textContent).toContain('保存失败'));
  fireEvent.click(view.getByRole('button',{name:'划线'}));
  await waitFor(()=>expect(view.container.querySelector('mark')).not.toBeNull());
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({key:'doc:a:card',action:'create',anchor:{...anchor,suffix:'后文\n'}});
});
it('ignores a late response from the previous document',async()=>{
  let resolve!:(value:unknown)=>void;
  const fetch=vi.fn().mockReturnValueOnce(new Promise(r=>{resolve=r;})).mockResolvedValueOnce({ok:true,json:async()=>[]});vi.stubGlobal('fetch',fetch);
  const view=render(<Markdown text="前文目标文字后文" library={library} annotationKey="doc:a:card"/>);
  view.rerender(<Markdown text="另一篇原文" library={library} annotationKey="doc:b:source"/>);
  await waitFor(()=>expect(view.getByText('选中文字可划线或评论')).toBeTruthy());
  resolve({ok:true,json:async()=>[item]});
  await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));
  expect(view.container.querySelector('mark')).toBeNull();expect(view.getByRole('button',{name:'批注（0）'})).toBeTruthy();
});
it('opens all page annotations from the reader toolbar and removes the entry on unmount',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>[item]}));
  const toolbar=document.createElement('div');document.body.append(toolbar);
  const view=render(<Markdown text="前文目标文字后文" library={library} annotationKey="doc:a:card" annotationTarget={toolbar}/>);
  try {
    await waitFor(()=>expect(toolbar.querySelector('button')?.getAttribute('aria-label')).toBe('批注（1）'));
    expect(view.container.querySelector('.annotations-tools')).toBeNull();
    fireEvent.click(toolbar.querySelector('button')!);
    expect(view.getByRole('complementary',{name:'阅读批注'})).toBeTruthy();
    expect(view.getByText('我的评论')).toBeTruthy();
    expect(view.getByRole('button',{name:'定位原文'})).toBeTruthy();
    fireEvent.click(view.getByRole('button',{name:'关闭'}));
    expect(toolbar.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    view.unmount();expect(toolbar.childElementCount).toBe(0);
  } finally {toolbar.remove();}
});
it('orders annotations by current text position and retains numbering in the detail view',async()=>{
  const annotation=(id:string,quote:string,start:number):Annotation=>({id,anchor:{quote,start,prefix:'',suffix:''},comments:[]});
  const items=[annotation('missing','已删除',0),annotation('last','末段',0),annotation('first','首段',99)];
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>items}));
  const view=render(<Markdown text="新增文字 首段 中段 末段" library={library} annotationKey="doc:a:card"/>);
  await waitFor(()=>expect(view.container.querySelectorAll('mark').length).toBe(2));
  fireEvent.click(view.getByRole('button',{name:'批注（3）'}));
  const cards=[...view.container.querySelectorAll('.annotation-entry')];
  expect(cards.map(card=>card.querySelector('blockquote')?.textContent)).toEqual(['首段','末段','已删除']);
  expect(cards.map(card=>card.querySelector('strong')?.textContent)).toEqual(['划线 1','划线 2','划线 3']);
  fireEvent.click(view.getByRole('button',{name:'关闭'}));
  fireEvent.click(view.container.querySelector('mark[data-annotations="last"]')!);
  expect(view.getByText('划线 2')).toBeTruthy();
  expect(view.container.querySelectorAll('.annotation-entry').length).toBe(1);
});
it('opens a requested annotation and scrolls to its text',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>[item]}));
  const scroll=vi.fn();Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{configurable:true,value:scroll});
  const view=render(<Markdown text="前文目标文字后文" library={library} annotationKey="doc:a:card" route={{annotation:'one'}}/>);
  await waitFor(()=>expect(view.getByText('我的评论')).toBeTruthy());
  expect(scroll).toHaveBeenCalledWith({block:'center',behavior:'smooth'});
  Reflect.deleteProperty(HTMLElement.prototype,'scrollIntoView');
});
