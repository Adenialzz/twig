import {beforeAll,afterAll,expect,it} from 'vitest';
import {parserCtx,serializerCtx} from '@milkdown/kit/core';
import {syntaxEditor,sourceModeReason} from './editorSyntax';
import {renderMarkdown} from '../Markdown';
import {library} from '../testFixtures';

const root=document.createElement('div');
const editor=syntaxEditor(root);
beforeAll(async()=>{document.body.append(root);await editor.create();});
afterAll(async()=>{await editor.destroy();root.remove();});
const round=(source:string)=>editor.action(ctx=>ctx.get(serializerCtx)(ctx.get(parserCtx)(source)));
const reason=(source:string)=>editor.action(ctx=>sourceModeReason(ctx,source));
const html=(source:string)=>renderMarkdown(source,'source/notes/test.md',library,{},'http://localhost').html;

const samples=[
  '# 标题\n\n**粗体**、*强调*、~~删除~~、`行内代码`。\n\n---',
  '- [ ] 待做\n- [x] 完成\n\n1. 第一项\n2. 第二项',
  '| 中文 | 右对齐 |\n| :--- | ---: |\n| 第一列 | **第二列** |',
  '[相关笔记](<另一篇 中文笔记.md#标题> "悬停标题")',
  '![机制示意图](<../../wiki/figures/图 一.svg> "图题")',
  '[引用][ref]\n\n[ref]: <另一篇 中文笔记.md> "参考标题"\n\n[unused]: https://example.com/unused',
  '<!-- 保留注释 -->\n\n<center>文字 <font color="red">红色</font></center>',
  '硬换行  \n下一行\n\n普通\n换行',
  '$x^2$ 与 $\\color{red}{y}$。\n\n$$x = y$$',
  '$$\n\\begin{aligned}\nx&=y\\\\\ny&=z\n\\end{aligned}\\tag{1}\n$$',
  '> [!note]- 证明\n>\n> $$\\begin{aligned} x&=y\\\\ y&=z\\end{aligned}\\tag{1}$$\n>\n> 保留正文',
  '```latex\n\\begin{aligned}x=y\\end{aligned}\n```',
  '```mermaid\nflowchart LR\n A-->B\n```',
  '```typescript title="demo.ts"\nconst value = 1;\n```',
  '$$\nx=y \\\\\n$$',
];
it.each(samples)('keeps three round trips stable: %s',source=>{
  expect(reason(source)).toBe('');
  const once=round(source), twice=round(once), third=round(twice);
  expect(twice).toBe(once);expect(third).toBe(once);
});
it('preserves independent link, image, raw HTML and code expectations',()=>{
  const output=round(samples.slice(3,7).join('\n\n')+'\n\n'+samples[13]);
  expect(output).toContain('另一篇 中文笔记.md#标题');
  expect(output).toContain('![机制示意图]');expect(output).toContain('图 一.svg');expect(output).toContain('"图题"');
  expect(output).toContain('参考标题');expect(output).toContain('[unused]: https://example.com/unused');
  expect(output).toContain('<!-- 保留注释 -->');expect(output).toContain('<center>文字 <font color="red">红色</font></center>');
  expect(output).toContain('typescript title="demo.ts"');
});
it('preserves math display, TeX, callout state and reader rendering',()=>{
  for(const source of [...samples.slice(8,12),samples[14]]){
    const output=round(source);
    expect(html(output)).toBe(html(source));
  }
  expect(round(samples[10])).toContain('> $$\\begin{aligned} x&=y\\\\ y&=z\\end{aligned}\\tag{1}$$');
  expect(round(samples[11])).toContain('```latex');
  expect(html(round(samples[7]))).toContain('<br>');
});
it('does not invent HTML placeholders for empty paragraphs',()=>{
  const output=editor.action(ctx=>{
    const doc=ctx.get(parserCtx)('第一段\n\n第二段');
    const paragraph=doc.type.schema.nodes.paragraph.create();
    return ctx.get(serializerCtx)(doc.copy(doc.content.replaceChild(1,paragraph).append(doc.content.cut(doc.child(0).nodeSize))));
  });
  expect(output).not.toContain('<br');
});
it.each(['- [ ]','- [x]  \n','1. [X]\n2. [ ]','> - [ ]\n> - [x]','- [x]\n  - [ ]'])('preserves empty task states and reader output across three round trips: %s',source=>{
  let value=source;const expected=(source.match(/\[([ xX])\]/g)||[]).map(marker=>marker.toLowerCase()==='[x]');
  for(let iteration=0;iteration<3;iteration++){
    const doc=editor.action(ctx=>ctx.get(parserCtx)(value)),checked:unknown[]=[];
    doc.descendants(node=>{if(node.type.name==='list_item')checked.push(node.attrs.checked);});
    expect(checked).toEqual(expected);expect(doc.textContent).toBe('');
    const body=new DOMParser().parseFromString(html(value),'text/html');
    expect([...body.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].map(input=>input.checked)).toEqual(expected);
    expect(body.body.textContent?.trim()).toBe('');
    const next=editor.action(ctx=>ctx.get(serializerCtx)(doc));
    if(iteration)expect(next).toBe(value);value=next;
  }
});
it.each(['- \\[x]','- \\[ ]','- `[x]`','- [x](target.md)','- [x]\n\n[x]: target.md'])('does not turn literal or linked task markers into empty tasks: %s',source=>{
  const output=round(source);expect(html(output)).toBe(html(source));
  expect(html(output)).not.toContain('type="checkbox"');
});
it.each(['\\(x^2\\)','\\[x\\]','\\begin{equation}x\\end{equation}','[^1]\n\n[^1]: 注释','[[双向链接]]','==高亮=='])('rejects unsupported syntax before conversion: %s',source=>{
  expect(reason(source)).not.toBe('');
});
it('ignores unsupported-looking syntax in code, HTML and supported dollar math',()=>{
  expect(reason('`\\(x\\)`\n\n```tex\n\\[y\\]\n```\n\n<!-- \\(x\\) -->\n\n$$\\begin{aligned}x=y\\end{aligned}$$')).toBe('');
});
it.each([String.raw`\*literal\* and \$x\$ and a\_b`,String.raw`\[label\]\(url\)`,String.raw`\# title`,String.raw`1\. item`,String.raw`&amp;amp; &lt;tag&gt;`,String.raw`> \*text\*
> next \$x\$`,String.raw`| A |
| --- |
| a\|b |`])('preserves manual escape spelling and reading semantics: %s',source=>{
  let value=source;
  for(let i=0;i<3;i++){
    const next=round(value);expect(html(next)).toBe(html(source));
    if(i)expect(next).toBe(value);value=next;
  }
});
it.each(['$ x$','$x $','$ x $','$12131\\times 1223 $','前文 $ x $，后文'])('keeps padded formulas and reader output through three round trips: %s',source=>{
  expect(reason(source)).toBe('');let value=source;
  for(let i=0;i<3;i++){value=round(value);expect(value.trim()).toBe(source);expect(html(value)).toBe(html(source));}
});
