import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {loadBilingualMode,mergeBilingualHtml,saveBilingualMode} from './bilingual';
import {paintAnnotations,selectionAnchor,textNodes,type Annotation} from './annotations';
import {bodyText} from '../library';
import {Markdown,renderMarkdown} from '../Markdown';
import {LibraryPage} from './Reader';
import {library} from '../testFixtures';

afterEach(()=>{cleanup();localStorage.clear();vi.unstubAllGlobals();});

describe('bilingual alignment',()=>{
  it('defaults to zh mode and persists valid modes',()=>{
    expect(loadBilingualMode()).toBe('zh');
    saveBilingualMode('interleaved');
    expect(loadBilingualMode()).toBe('interleaved');
    saveBilingualMode('side');
    expect(loadBilingualMode()).toBe('side');
    localStorage.setItem('wiki.bilingualMode','invalid');
    expect(loadBilingualMode()).toBe('zh');
  });

  it('disables mismatched section body pairing while keeping later aligned sections working',()=>{
    const zh='<h2 id="intro">引言</h2>\n<p>第一段中文。</p>\n<p>额外中文段。</p>\n<h2 id="method">方法</h2>\n<p>方法中文。</p>';
    const en='<h2 id="introduction">Introduction</h2>\n<p>First English paragraph.</p>\n<h2 id="methodology">Method</h2>\n<p>Method English.</p>';
    const root=document.createElement('article');
    root.innerHTML=mergeBilingualHtml(zh,en);

    const pairs=[...root.querySelectorAll('.bilingual-pair')];
    expect(pairs).toHaveLength(3);
    expect(pairs[0].querySelector('h2')?.id).toBe('intro');
    expect(pairs[1].querySelector('h2')?.id).toBe('method');
    expect(pairs[1].querySelector('.bilingual-source')?.textContent).toBe('Method');
    expect(pairs[2].querySelector('.bilingual-target')?.textContent).toBe('方法中文。');
    expect(pairs[2].querySelector('.bilingual-source')?.textContent).toBe('Method English.');
    expect(root.querySelectorAll('h2')).toHaveLength(2);
    expect(root.querySelector('#introduction')).toBeNull();
    expect(root.querySelector('#methodology')).toBeNull();
  });

  it('skips a section when 1) vs 1） splits block structure, then resumes pairing',()=>{
    const zhRaw=['## 方案','这里比较两种方案。','1） 第一个方案','2） 第二个方案','## 结果',
      ...Array.from({length:12},(_,i)=>'结果 '+i)].join('\n\n');
    const enRaw=['## Approach','We compare two approaches.','1) First approach','2) Second approach','## Results',
      ...Array.from({length:12},(_,i)=>'Result '+i)].join('\n\n');
    const zhHtml=renderMarkdown(bodyText(zhRaw,false),'source/external/demo/translation.zh.md',library,{},location.origin).html;
    const enHtml=renderMarkdown(bodyText(enRaw,false),'source/external/demo/source.md',library,{view:'source'},location.origin).html;

    const root=document.createElement('article');
    root.innerHTML=mergeBilingualHtml(zhHtml,enHtml);

    const targetPara=[...root.querySelectorAll('p')].find(p=>p.textContent?.includes('这里比较两种方案'));
    expect(targetPara).toBeDefined();
    expect(targetPara!.closest('.bilingual-pair')).toBeNull();

    const alignedPairs=[...root.querySelectorAll('.bilingual-pair')].filter(pair=>!pair.classList.contains('bilingual-heading'));
    expect(alignedPairs.length).toBeGreaterThan(10);
  });

  it('deduplicates code blocks, mermaid, display equations, images, horizontal rules, and identical text',()=>{
    const zh='<p>说明文字</p>\n<pre><code>const x = 1;</code></pre>\n<pre><code class="language-mermaid">graph LR\nA-->B</code></pre>\n<section class="eqno"><eqn><span class="katex-display">x=1</span></eqn><span>(1)</span></section>\n<p><img src="/a.png" alt=""></p>\n<hr>\n<p>Transformer</p>';
    const en='<p>Explanation text</p>\n<pre><code>const x = 1;</code></pre>\n<pre><code class="language-mermaid">graph LR\nA-->B</code></pre>\n<section class="eqno"><eqn><span class="katex-display">x=1</span></eqn><span>(1)</span></section>\n<p><img src="/a.png" alt=""></p>\n<hr>\n<p>Transformer</p>';
    const root=document.createElement('article');
    root.innerHTML=mergeBilingualHtml(zh,en);

    expect(root.querySelectorAll('.bilingual-pair')).toHaveLength(1);
    expect(root.querySelectorAll('pre')).toHaveLength(2);
    expect(root.querySelectorAll('section.eqno')).toHaveLength(1);
    expect(root.querySelectorAll('img')).toHaveLength(1);
    expect(root.querySelectorAll('hr')).toHaveLength(1);
  });

  it('keeps translation annotation anchors identical and rejects selections touching bilingual sources',()=>{
    const zh='<p>首段中文内容。</p>\n<p>次段目标文字在这里。</p>';
    const en='<p>First English paragraph.</p>\n<p>Second target text here.</p>';
    const plain=document.createElement('article');
    plain.innerHTML=zh;
    const merged=document.createElement('article');
    merged.innerHTML=mergeBilingualHtml(zh,en);

    expect(textNodes(merged).map(n=>n.data).join('')).toBe(textNodes(plain).map(n=>n.data).join(''));

    const item:Annotation={id:'a1',anchor:{quote:'目标文字',prefix:'首段中文内容。\n次段',suffix:'在这里。',start:10},comments:[{id:'c1',text:'笔记'}]};
    const positions=paintAnnotations(merged,[item]);
    expect(positions.get('a1')).toBe(10);
    expect(merged.querySelector('mark')?.textContent).toBe('目标文字');

    const enRange=document.createRange();
    const enText=merged.querySelector('.bilingual-source p')!.firstChild!;
    enRange.setStart(enText,0);enRange.setEnd(enText,5);
    expect(selectionAnchor(merged,enRange)).toBeNull();

    const mixedRange=document.createRange();
    const zhText=merged.querySelector('.bilingual-target p')!.firstChild!;
    mixedRange.setStart(zhText,0);mixedRange.setEnd(enText,5);
    expect(selectionAnchor(merged,mixedRange)).toBeNull();
  });

  it('strips invalid data-scroll from English source links while preserving matching target ids',()=>{
    const zh='<h2 id="背景">背景</h2>\n<p>见背景。</p>';
    const en='<h2 id="background">Background</h2>\n<p>See <a href="/doc/abc123/source?anchor=background" data-scroll="background">Background</a>.</p>';
    const root=document.createElement('article');
    root.innerHTML=mergeBilingualHtml(zh,en);
    const link=root.querySelector('.bilingual-source a')!;
    expect(link.hasAttribute('data-scroll')).toBe(false);
    expect(link.getAttribute('href')).toBe('/doc/abc123/source?anchor=background');
  });

  it('toggles single paragraph peek on click and clears Alt peek on keyup or blur',()=>{
    const {container}=render(<Markdown
      text={bodyText('---\ntitle: Demo\n---\n# 标题\n\n## 引言\n\n这是第一段中文。',false)}
      path="source/external/demo/translation.zh.md"
      library={library}
      bilingualSource={{text:bodyText('---\ntitle: Demo\n---\n# Title\n\n## Introduction\n\nThis is the first English paragraph.',false),path:'source/external/demo/source.md'}}
      bilingualMode="zh"
    />);
    const article=container.querySelector('article.prose')!;
    expect(article.getAttribute('data-bilingual')).toBe('zh');
    const pairs=container.querySelectorAll('.bilingual-pair');
    expect(pairs).toHaveLength(2);
    expect(pairs[0].querySelector('h2')?.textContent).toBe('引言');
    expect(pairs[0].querySelector('.bilingual-source')?.textContent).toBe('Introduction');

    const peek=pairs[1].querySelector<HTMLButtonElement>('button.bilingual-peek')!;
    fireEvent.click(peek);
    expect(pairs[1].getAttribute('data-open')).toBe('true');
    expect(peek.textContent).toBe('收起');
    fireEvent.click(peek);
    expect(pairs[1].getAttribute('data-open')).toBeNull();
    expect(peek.textContent).toBe('原文');

    fireEvent.keyDown(window,{key:'Alt'});
    expect(article.getAttribute('data-alt-peek')).toBe('true');
    fireEvent.blur(window);
    expect(article.getAttribute('data-alt-peek')).toBeNull();
  });

  it('loads source snapshot in Reader translation view, strips leading H1, and switches bilingual modes',async()=>{
    Element.prototype.scrollTo=vi.fn();
    Element.prototype.scrollIntoView=vi.fn();
    const docId='ext1';
    const testLibrary={
      ...library,
      documents:[{
        doc_id:docId,
        title:'Demo Paper',
        doc_type:'external_resource' as const,
        resource_type:'article' as const,
        source:'https://example.com/demo',
        topics:[],
        related_to:[],
        ingested_at:'2026-12-01T00:00:00Z',
        summary:'Demo summary',
      }],
      cards:{[docId]:'wiki/cards/ext1-demo.md'},
      snapshots:{
        [docId]:{
          path:'source/external/Demo/source.md',
          fetched_at:'2026-12-01T00:00:00Z',
          translation:{path:'source/external/Demo/translation.zh.md',stale:false},
        },
      },
    };
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      if(url.includes('translation.zh.md'))return new Response('# 演示标题\n\n## 引言\n\n正文中文。',{status:200});
      if(url.includes('source.md'))return new Response('# Demo Title\n\n## Introduction\n\nEnglish body.',{status:200});
      if(url.includes('/api/annotations'))return new Response(JSON.stringify([]),{status:200});
      return new Response('',{status:404});
    }));

    const {container,getByRole}=render(<LibraryPage library={testLibrary} route={{page:'library',doc:docId,view:'translation'}}/>);
    await waitFor(()=>{expect(container.querySelector('.bilingual-switch')).not.toBeNull();});
    const pairs=container.querySelectorAll('.bilingual-pair');
    expect(pairs).toHaveLength(2);
    expect(pairs[0].querySelector('h2')?.textContent).toBe('引言');
    expect(pairs[0].querySelector('.bilingual-source')?.textContent).toBe('Introduction');

    fireEvent.click(getByRole('button',{name:'左右对照'}));
    expect(container.querySelector('.reader-inner')?.classList.contains('bilingual-side')).toBe(true);
    expect(container.querySelector('article.prose')?.getAttribute('data-bilingual')).toBe('side');

    fireEvent.click(getByRole('button',{name:'段间对照'}));
    expect(container.querySelector('.reader-inner')?.classList.contains('bilingual-side')).toBe(false);
    expect(container.querySelector('article.prose')?.getAttribute('data-bilingual')).toBe('interleaved');
  });

  it('disables bilingual pairing when translation is stale',async()=>{
    Element.prototype.scrollTo=vi.fn();
    Element.prototype.scrollIntoView=vi.fn();
    const docId='ext-stale';
    const staleLibrary={
      ...library,
      documents:[{
        doc_id:docId,
        title:'Stale Paper',
        doc_type:'external_resource' as const,
        resource_type:'article' as const,
        source:'https://example.com/stale',
        topics:[],
        related_to:[],
        ingested_at:'2026-12-01T00:00:00Z',
        summary:'Stale summary',
      }],
      cards:{[docId]:'wiki/cards/ext-stale.md'},
      snapshots:{
        [docId]:{
          path:'source/external/Stale/source.md',
          fetched_at:'2026-12-01T00:00:00Z',
          translation:{path:'source/external/Stale/translation.zh.md',stale:true},
        },
      },
    };
    const fetchMock=vi.fn(async(url:string)=>{
      if(url.includes('translation.zh.md'))return new Response('# 旧标题\n\n## 引言\n\n旧译文。',{status:200});
      if(url.includes('/api/annotations'))return new Response(JSON.stringify([]),{status:200});
      return new Response('',{status:404});
    });
    vi.stubGlobal('fetch',fetchMock);

    const {container}=render(<LibraryPage library={staleLibrary} route={{page:'library',doc:docId,view:'translation'}}/>);
    await waitFor(()=>{expect(container.querySelector('article.prose h2')?.textContent).toBe('引言');});
    expect(container.querySelector('.bilingual-switch')).toBeNull();
    expect(container.querySelector('.bilingual-pair')).toBeNull();
    expect(fetchMock.mock.calls.some(([url])=>String(url).includes('source.md'))).toBe(false);
  });

  it('restores anchor scroll after source resolves later than translation',async()=>{
    const scrollTo=vi.fn();
    const scrollIntoView=vi.fn();
    Element.prototype.scrollTo=scrollTo;
    Element.prototype.scrollIntoView=scrollIntoView;
    const docId='ext-delayed';
    const delayedLibrary={
      ...library,
      documents:[{
        doc_id:docId,
        title:'Delayed Paper',
        doc_type:'external_resource' as const,
        resource_type:'article' as const,
        source:'https://example.com/delayed',
        topics:[],
        related_to:[],
        ingested_at:'2026-12-01T00:00:00Z',
        summary:'Delayed summary',
      }],
      cards:{[docId]:'wiki/cards/ext-delayed.md'},
      snapshots:{
        [docId]:{
          path:'source/external/Delayed/source.md',
          fetched_at:'2026-12-01T00:00:00Z',
          translation:{path:'source/external/Delayed/translation.zh.md',stale:false},
        },
      },
    };
    let resolveSource!: (response: Response) => void;
    const sourcePromise=new Promise<Response>(resolve=>{resolveSource=resolve;});
    vi.stubGlobal('fetch',vi.fn((url:string)=>{
      if(url.includes('translation.zh.md'))return Promise.resolve(new Response('# 标题\n\n## 方法\n\n正文。',{status:200}));
      if(url.includes('source.md'))return sourcePromise;
      if(url.includes('/api/annotations'))return Promise.resolve(new Response(JSON.stringify([]),{status:200}));
      return Promise.resolve(new Response('',{status:404}));
    }));

    const {container}=render(<LibraryPage library={delayedLibrary} route={{page:'library',doc:docId,view:'translation',anchor:'方法'}}/>);
    await Promise.resolve();
    expect(container.querySelector('article.prose')).toBeNull();
    scrollIntoView.mockClear();

    resolveSource(new Response('# Title\n\n## Method\n\nBody.',{status:200}));
    await waitFor(()=>{expect(container.querySelector('article.prose h2#方法')).not.toBeNull();});
    expect(scrollIntoView).toHaveBeenCalledWith({block:'start'});
  });
});
