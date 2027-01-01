import {describe,expect,it,vi} from 'vitest';
import {fireEvent,render,within} from '@testing-library/react';
import {Markdown,readingDifference,renderMarkdown} from './Markdown';
import {markdownExcerpt} from './excerpt';
import {library} from './testFixtures';

describe('Markdown rendering',()=>{
  it('locates the first changed paragraph and ignores list markers in code',()=>{
    const prefix='~~~md\n1. 示例\n  2. 示例\n~~~\n\n';
    const issue=readingDifference(prefix+'**文字**',prefix+'文字');
    expect(issue.lines).toEqual([6]);
    expect(issue.message).toContain('检查附近');
  });
  it('pairs adjacent Chinese bold phrases with parenthesized labels',()=>{
    const {html}=renderMarkdown('在**白盒（white-box）**环境和**黑盒（black-box）**环境','source.md',library,{},'http://localhost');
    expect(html).toContain('在<strong>白盒（white-box）</strong>环境和<strong>黑盒（black-box）</strong>环境');
  });
  it('renders formatting tags in table cells and keeps attributed tags and code literal',()=>{
    const source='| 值 |\n|---|\n| x<sup>2</sup><br/>y<sub>i</sub> |\n\n`<br>` <sup title="literal"> \\<br>';
    const {html}=renderMarkdown(source,'source.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    expect(body.querySelector('td')?.innerHTML).toMatch(/x<sup>2<\/sup><br>\s*y<sub>i<\/sub>/);
    expect(body.querySelector('p')?.textContent).toBe('<br> <sup title="literal"> <br>');
  });
  it('renders standalone GitHub alert markers and preserves their paragraphs and lists',()=>{
    const source='> [!NOTE]\n> **说明**\n>\n> - 内容\n\n> [!TIP]\n>\n> 提示正文\n\n> \\[!NOTE]';
    const {html}=renderMarkdown(source,'source.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    expect(body.querySelectorAll('aside.callout')).toHaveLength(2);
    expect(body.querySelector('aside > strong')?.textContent).toBe('备注');
    expect(body.querySelector('aside p strong')?.textContent).toBe('说明');
    expect(body.querySelector('aside li')?.textContent).toBe('内容');
    expect(body.querySelector('blockquote p')?.textContent).toBe('[!NOTE]');
  });
  it('closes a bold Chinese label before adjacent text and preserves literal markers',()=>{
    const source='* **连续：**用户可以直接在 IM 聊天\n\n`**连续：**用户`\n\n\\*\\*连续：\\*\\*用户';
    const {html}=renderMarkdown(source,'source.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    expect(body.querySelector('li')?.innerHTML).toBe('<strong>连续：</strong>用户可以直接在 IM 聊天');
    expect(body.querySelector('code')?.textContent).toBe('**连续：**用户');
    expect(body.querySelector('p:last-child')?.innerHTML).toBe('**连续：**用户');
  });
  it('groups only images in the same paragraph and preserves the shared caption and order',()=>{
    const text='![Left](left.svg) ![Middle](middle.svg)\n![Right](right.svg)\n\nFigure 2: Shared caption.\n\n![Separate](separate.svg)\n\nText ![Inline](inline.svg) ![Inline 2](inline2.svg)';
    const {html}=renderMarkdown(text,'source/paper.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    expect(body.querySelectorAll('.image-group')).toHaveLength(1);
    const group=body.querySelector('.image-group')!;
    expect([...group.querySelectorAll('img')].map(img=>img.alt)).toEqual(['Left','Middle','Right']);
    expect(group.querySelector('img')?.src).toBe('http://localhost/source/left.svg');
    expect(group.nextElementSibling?.textContent).toBe('Figure 2: Shared caption.');
    expect(body.querySelectorAll('img')).toHaveLength(6);
    expect([...body.querySelectorAll<HTMLImageElement>('img.inline-icon')].map(img=>img.alt)).toEqual(['Inline','Inline 2']);
    expect(body.querySelector('img[alt="Separate"]')?.classList.contains('inline-icon')).toBe(false);
  });
  it('renders task status without making reading mode editable',()=>{
    const {html}=renderMarkdown('- [ ] 待做\n- [x] 完成','README.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    const checkboxes=[...body.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(checkboxes.map(input=>input.checked)).toEqual([false,true]);
    expect(checkboxes.every(input=>input.disabled)).toBe(true);
  });
  it('renders empty tasks while keeping escaped, linked and code markers literal',()=>{
    const {html}=renderMarkdown('- [ ]\n- [x]  \n\n- \\[x]\n- \\[ ] literal\n- `[x]`\n- [x](target.md)','README.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    const checkboxes=[...body.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(checkboxes.map(input=>input.checked)).toEqual([false,true]);expect(checkboxes.every(input=>input.disabled)).toBe(true);
    expect([...body.querySelectorAll('li')].map(item=>item.textContent?.trim())).toEqual(['','','[x]','[ ] literal','[x]','x']);
  });
  it('renders math and code while blocking HTML and unsafe links',()=>{
    const {html}=renderMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n$x^2$\n\n```python\ndef hello():\n    return 1\n```','README.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    expect(body.querySelector('script')).toBeNull();
    expect(body.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(body.querySelector('.katex')).not.toBeNull();
    expect(body.querySelector('.hljs-keyword')).not.toBeNull();
  });
  it('resolves relative and absolute citations and preserves duplicate heading anchors',()=>{
    const {html,headings}=renderMarkdown('[relative](wiki/cards/abc123-test.md)\n\n[absolute](/repo/wiki/cards/abc123-test.md:12)\n\n[web](https://example.com)\n\n## 标题\n\n## 标题\n\n| A | B |\n| - | - |\n| 1 | 2 |','README.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    expect([...body.querySelectorAll('a')].slice(0,2).map(a=>a.getAttribute('href'))).toEqual(['/doc/abc123','/doc/abc123']);
    expect(body.querySelector('a[href="https://example.com"]')?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(headings.map(h=>h.id)).toEqual(['标题','标题-1']);
    expect(body.querySelector('.table-scroll table')).not.toBeNull();
  });
  it('turns foldable callouts into details and keeps plain quotes',()=>{
    const {html}=renderMarkdown('> [!note]- 定理 $x$\n>\n> 正文\n\n> [!tip]+ 展开\n> 同段正文\n\n> [!note] 不折叠\n\n> 普通引用','README.md',library,{},'http://localhost');
    const body=new DOMParser().parseFromString(html,'text/html');
    const [folded,opened]=[...body.querySelectorAll<HTMLDetailsElement>('details.callout')];
    expect(folded.open).toBe(false);
    expect(folded.querySelector('summary')?.textContent).toMatch(/^定理 /);
    expect(folded.querySelector('summary .katex')).not.toBeNull();
    expect(folded.querySelector('p')?.textContent).toBe('正文');
    expect(opened.open).toBe(true);
    expect(opened.querySelector('summary')?.textContent).toBe('展开');
    expect(opened.querySelector('p')?.textContent).toBe('同段正文');
    expect(body.querySelectorAll('details').length).toBe(2);
    expect(body.querySelectorAll('blockquote').length).toBe(2);
  });
});

it('places the directory outside the article and scrolls to the matching duplicate heading',()=>{
  const slot=document.createElement('div');
  document.body.append(slot);
  const view=render(<Markdown text={'## 章节\n\n### 章节'} library={library} tocTarget={slot}/>);
  const headings=view.container.querySelectorAll('article h2,article h3');
  const scroll=vi.fn();
  headings[1].scrollIntoView=scroll;
  expect(view.container.querySelector('nav')).toBeNull();
  const sidebar=within(slot).getByRole('complementary',{name:'本页目录'});
  fireEvent.click(within(sidebar).getAllByRole('link',{name:'章节'})[1]);
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledWith({block:'start'});
  view.rerender(<Markdown text="没有章节" library={library} tocTarget={slot}/>);
  expect(slot.childElementCount).toBe(0);
  view.unmount();
  slot.remove();
});
it.each(['$ x$','$x $','$ x $','$x\\ $','$\tx\t$','$12131\\times 1223 $'])('renders padded inline math: %s',source=>{
  const {html}=renderMarkdown(source,'README.md',library,{},'http://localhost');
  const body=new DOMParser().parseFromString(html,'text/html');
  expect(body.querySelectorAll('.katex')).toHaveLength(1);expect(body.querySelector('.katex-error')).toBeNull();
});
it.each(['$ $','$x\ny$','\\$ x $','`$ x $`','```latex\n$ x $\n```','2$ x $','$ x $2'])('does not treat literal or unsupported dollar text as padded math: %s',source=>{
  const {html}=renderMarkdown(source,'README.md',library,{},'http://localhost');
  expect(new DOMParser().parseFromString(html,'text/html').querySelector('.katex')).toBeNull();
});

it('does not crash on malformed link or image URLs',()=>{
  const {html}=renderMarkdown('[坏链接](http://:bad) 和 ![坏图](http://) 与 [端口](http://example.com:99999)','README.md',library,{},'http://localhost');
  expect(html).toContain('坏链接');
  expect(html).toContain('坏图');
});

it('extracts readable activity text from excerpt helper',()=>{
  expect(markdownExcerpt('# 标题\n\n**重点**，见[笔记](note.md)。')).toBe('标题 重点，见笔记。');
});
