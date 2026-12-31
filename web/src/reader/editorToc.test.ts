import {describe,expect,it} from 'vitest';
import {extractHeadings} from './editorToc';

describe('extractHeadings',()=>{
  it('extracts ATX headings #–###### with exact offsets, line numbers and domIndex',()=>{
    const md='# 一级\n正文\n## 二级\n### 三级\n###### 六级\n';
    expect(extractHeadings(md)).toEqual([
      {domIndex:0,level:1,text:'一级',offset:0,line:0},
      {domIndex:1,level:2,text:'二级',offset:8,line:2},
      {domIndex:2,level:3,text:'三级',offset:14,line:3},
      {domIndex:3,level:6,text:'六级',offset:21,line:4},
    ]);
  });

  it('skips fenced code blocks (backticks, tildes, nested and unclosed) and non-heading hashes',()=>{
    const md=[
      '#hashtag 不是标题',
      '```md',
      '# 代码块内假标题',
      '```',
      '~~~~python',
      '## 波浪线代码块假标题',
      '~~~~',
      '````md',
      '```',
      '### 嵌套四反引号内的假标题',
      '```',
      '````',
      '## 真实标题',
      '```',
      '# 未闭合代码块内',
    ].join('\n');
    const headings=extractHeadings(md);
    expect(headings).toHaveLength(1);
    expect(headings[0]).toMatchObject({level:2,text:'真实标题',domIndex:0});
  });

  it('strips inline Markdown markers cleanly while preserving snake_case and duplicate headings',()=>{
    const md='## **粗体** *斜体* `code_here` [链接文字](https://a.com) ![图标](a.png) ~~删~~ foo_bar_baz ###\n\n## 同名\n\n## 同名';
    const headings=extractHeadings(md);
    expect(headings.map(h=>({text:h.text,domIndex:h.domIndex,offset:h.offset}))).toEqual([
      {text:'粗体 斜体 code_here 链接文字 图标 删 foo_bar_baz',domIndex:0,offset:0},
      {text:'同名',domIndex:1,offset:md.indexOf('## 同名')},
      {text:'同名',domIndex:2,offset:md.lastIndexOf('## 同名')},
    ]);
  });

  it('keeps domIndex aligned after empty ATX headings and distinguishes Setext headings from horizontal rules',()=>{
    const md=[
      '### ',
      '',
      'Setext 一级',
      '===',
      '',
      'Setext 二级',
      '---',
      '',
      '正文后带空行分隔线',
      '',
      '---',
      '',
      '- 列表项',
      '---',
      '',
      '## 后续 ATX 标题',
    ].join('\n');
    const headings=extractHeadings(md);
    expect(headings).toEqual([
      {domIndex:1,level:1,text:'Setext 一级',offset:md.indexOf('Setext 一级'),line:2},
      {domIndex:2,level:2,text:'Setext 二级',offset:md.indexOf('Setext 二级'),line:5},
      {domIndex:3,level:2,text:'后续 ATX 标题',offset:md.indexOf('## 后续 ATX 标题'),line:15},
    ]);
  });
});
