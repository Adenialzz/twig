import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {useRef} from 'react';
import {App} from '../App';
import {LibraryPage} from './Reader';
import {useReadingPosition} from './useReadingPosition';
import {library} from '../testFixtures';
const readerCss=readFileSync(resolve(__dirname,'reader.css'),'utf8');
beforeEach(()=>{Element.prototype.scrollTo=vi.fn();Element.prototype.scrollIntoView=vi.fn();history.replaceState(null,'','/');localStorage.clear();});
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});
it('keeps j/k navigation without showing previous and next buttons',()=>{
  const view=render(<LibraryPage library={library} route={{doc:'abc123'}}/>);
  expect(screen.queryByRole('button',{name:/上一篇|下一篇/})).toBeNull();
  fireEvent.keyDown(document.body,{key:'j'});
  expect(location.pathname).toContain('/doc/def456');
  view.rerender(<LibraryPage library={library} route={{doc:'def456'}}/>);
  fireEvent.keyDown(document.body,{key:'k'});
  expect(location.pathname).toContain('/doc/abc123');
});
it('refetches current document only when libraryVersion increments',async()=>{
  const fetchMock=vi.fn(async(url:string)=>{
    if(String(url).startsWith('/api/annotations'))return {ok:true,json:async()=>[]};
    const count=fetchMock.mock.calls.filter(c=>!String(c[0]).startsWith('/api/annotations')).length;
    return {ok:true,text:async()=>count===1?'# 旧正文':'# 新正文'};
  });
  vi.stubGlobal('fetch',fetchMock);
  const view=render(<LibraryPage library={library} libraryVersion={1} route={{doc:'abc123'}}/>);
  await waitFor(()=>expect(view.container.textContent).toContain('旧正文'));
  // 仅更新 library 引用（如浮窗更新 updated_at）不重复拉取正文
  view.rerender(<LibraryPage library={{...library}} libraryVersion={1} route={{doc:'abc123'}}/>);
  expect(fetchMock.mock.calls.filter(c=>!String(c[0]).startsWith('/api/annotations'))).toHaveLength(1);
  // 全库刷新递增 libraryVersion 时，同路径正文重新请求
  view.rerender(<LibraryPage library={{...library}} libraryVersion={2} route={{doc:'abc123'}}/>);
  await waitFor(()=>expect(view.container.textContent).toContain('新正文'));
  expect(fetchMock.mock.calls.filter(c=>!String(c[0]).startsWith('/api/annotations'))).toHaveLength(2);
});
it('leaves the reading area empty when opening a list on desktop or mobile',()=>{
  const stubMatch=(matches:boolean)=>vi.stubGlobal('matchMedia',vi.fn(()=>({matches})));
  stubMatch(true);
  const view=render(<LibraryPage library={library} route={{page:'library'}}/>);
  expect(location.pathname+location.search).toBe('/');
  history.replaceState(null,'','/');
  view.rerender(<LibraryPage library={library} route={{page:'library',topic:'agent-engineering'}}/>);
  expect(location.pathname+location.search).toBe('/');
  view.rerender(<LibraryPage library={library} route={{page:'library',list:'1'}}/>);
  expect(location.pathname+location.search).toBe('/');
  stubMatch(false);
  view.rerender(<LibraryPage library={library} route={{page:'library',type:'user_note'}}/>);
  expect(location.pathname+location.search).toBe('/');
});
it('defers reading position measurement until scrolling stops',()=>{
  function Harness(){
    const ref=useRef<HTMLDivElement>(null);
    useReadingPosition(ref,'doc:abc123:card','body');
    return <div ref={ref} data-testid="pane"><article className="prose"><p>第一段</p><p>第二段</p></article></div>;
  }
  render(<Harness/>);
  const pane=screen.getByTestId('pane');
  const measure=vi.spyOn(pane.querySelector('p')!,'getBoundingClientRect');
  measure.mockClear();
  fireEvent.scroll(pane);
  expect(measure).not.toHaveBeenCalled();
  expect(localStorage.getItem('wiki.readingPosition.doc:abc123:card')).toBeNull();
  fireEvent(pane,new Event('scrollend'));
  expect(localStorage.getItem('wiki.readingPosition.doc:abc123:card')).not.toBeNull();
});
it('shows floating reading-note trigger on card, source, and translation views, but not on reading-note view',()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,text:async()=>'',json:async()=>({body:'',revision:'r1'})})));
  const view=render(<LibraryPage library={library} route={{doc:'abc123'}}/>);
  expect(screen.getByRole('button',{name:'浮窗编辑阅读笔记'})).toBeTruthy();
  view.rerender(<LibraryPage library={library} route={{doc:'abc123',view:'source'}}/>);
  expect(screen.getByRole('button',{name:'浮窗编辑阅读笔记'})).toBeTruthy();
  view.rerender(<LibraryPage library={library} route={{doc:'abc123',view:'translation'}}/>);
  expect(screen.getByRole('button',{name:'浮窗编辑阅读笔记'})).toBeTruthy();
  view.rerender(<LibraryPage library={library} route={{doc:'abc123',view:'reading-note'}}/>);
  expect(screen.queryByRole('button',{name:'浮窗编辑阅读笔记'})).toBeNull();
});

it('auto-hides reading chrome on scroll down, reveals on scroll up, and updates fallback progress',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.startsWith('/api/annotations')?{ok:true,json:async()=>[]}:{ok:true,text:async()=>'# 正文\n\n第一段'}));
  const onChromeHidden=vi.fn();
  const {container}=render(<LibraryPage library={library} route={{doc:'abc123'}} onChromeHiddenChange={onChromeHidden}/>);
  const pane=container.querySelector('.reader') as HTMLElement;
  const progress=container.querySelector('.reading-progress') as HTMLElement;
  Object.defineProperty(pane,'scrollHeight',{configurable:true,value:2000});
  Object.defineProperty(pane,'clientHeight',{configurable:true,value:1000});

  pane.scrollTop=120;
  fireEvent.scroll(pane);
  expect(pane.classList.contains('chrome-hidden')).toBe(true);
  expect(onChromeHidden).toHaveBeenLastCalledWith(true);
  expect(progress.style.transform).toBe('scaleX(0.12)');

  // Clamped rubber-band overscroll at bottom should not flip scroll direction
  pane.scrollTop=1050;
  fireEvent.scroll(pane);
  pane.scrollTop=1020;
  fireEvent.scroll(pane);
  expect(pane.classList.contains('chrome-hidden')).toBe(true);
  expect(progress.style.transform).toBe('scaleX(1)');

  // Scrolling up reveals chrome
  pane.scrollTop=980;
  fireEvent.scroll(pane);
  expect(pane.classList.contains('chrome-hidden')).toBe(false);
  expect(onChromeHidden).toHaveBeenLastCalledWith(false);
});

it('toggles immersive bar reveal on empty-area tap without interfering with links or text selection',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.startsWith('/api/annotations')?{ok:true,json:async()=>[]}:{ok:true,text:async()=>'正文 [链接](https://example.com)'}));
  const onImmersiveChange=vi.fn();
  const {container}=render(<LibraryPage library={library} route={{doc:'abc123'}} immersive onImmersiveChange={onImmersiveChange}/>);
  await screen.findByText(/正文/);
  const pane=container.querySelector('.reader') as HTMLElement;
  expect(pane.classList.contains('chrome-hidden')).toBe(true);

  // Clicking a link does not reveal/toggle chrome
  fireEvent.click(screen.getByRole('link',{name:'链接'}));
  expect(pane.classList.contains('chrome-hidden')).toBe(true);

  // Clicking blank reading area reveals chrome, and clicking again hides it
  fireEvent.click(pane.querySelector('.reader-inner')!);
  expect(pane.classList.contains('chrome-hidden')).toBe(false);
  fireEvent.click(pane.querySelector('.reader-inner')!);
  expect(pane.classList.contains('chrome-hidden')).toBe(true);

  // Clicking the exit button exits immersive mode
  fireEvent.click(container.querySelector('.immersive-exit')!);
  expect(onImmersiveChange).toHaveBeenCalledWith(false);
});

it('shares the desktop reading bar with one tab and puts workspace actions in the rail',async()=>{
  history.replaceState(null,'','/doc/abc123');
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.startsWith('/api/annotations')
    ?Response.json([]):new Response('# 测试正文')));
  const {container}=render(<App initial={{...library,requires_login:true}}/>);
  expect(container.querySelector('.module-bar')).toBeNull();
  expect(screen.getByRole('link',{name:'工作台'}).closest('.rail-footer')).toBeTruthy();
  expect(screen.getByRole('button',{name:'退出登录'}).closest('form')?.getAttribute('action')).toBe('/logout');
  const tab=()=>screen.getByRole('tablist',{name:'打开的资料'});
  expect(tab().closest('.reader-bar')).toBeTruthy();
  fireEvent.keyDown(window,{key:'f'});
  expect(container.querySelector('.nav-rail')).toBeNull();
  expect(container.querySelector('.reader-bar .reader-tabs')).toBeNull();
  fireEvent.keyDown(window,{key:'Escape'});
  expect(tab().closest('.reader-bar')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/关闭 卡片/}));
  await waitFor(()=>expect(screen.queryByRole('tablist')).toBeNull());
  fireEvent.click(screen.getByRole('button',{name:'搜索资料'}));
  expect(screen.getByPlaceholderText('搜索全库资料…')).toBeTruthy();
});

it('toggles focus mode via f/Escape in App, hides shell chrome, and marks mobile reading',async()=>{
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  history.replaceState(null,'','/doc/abc123');
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if(url==='/api/library')return new Response(JSON.stringify(library),{headers:{'Content-Type':'application/json'}});
    if(url.startsWith('/api/annotations'))return new Response('[]',{headers:{'Content-Type':'application/json'}});
    return new Response('# 测试正文');
  }));
  const {container}=render(<App/>);
  await screen.findByRole('heading',{name:'测试笔记',level:1});

  expect(container.querySelector('.module-bar')?.classList.contains('mobile-reading')).toBe(true);
  expect(container.querySelector('.nav-rail')?.classList.contains('mobile-reading')).toBe(true);
  expect(container.querySelector('main')?.classList.contains('mobile-reading')).toBe(true);

  const topBar=container.querySelector('.module-bar')!;
  expect(topBar.querySelector('.module-switch')).toBeTruthy();
  expect(topBar.contains(screen.getByRole('tablist',{name:'打开的资料'}))).toBe(true);
  expect(container.querySelector('.reading-layout .reader-tabs')).toBeNull();
  // Press f to enter focus mode
  fireEvent.keyDown(window,{key:'f'});
  expect(container.querySelector('.module-bar')).toBeNull();
  expect(container.querySelector('.nav-rail')).toBeNull();
  expect(container.querySelector('main')?.classList.contains('immersive')).toBe(true);
  expect(container.querySelector('.library')?.classList.contains('immersive')).toBe(true);

  // Press Escape to exit focus mode
  fireEvent.keyDown(window,{key:'Escape'});
  expect(container.querySelector('.module-bar')).not.toBeNull();
  expect(container.querySelector('.nav-rail')).not.toBeNull();
  expect(container.querySelector('main')?.classList.contains('immersive')).toBe(false);

  expect(container.querySelector('.module-bar .reader-tabs')).not.toBeNull();
  // Enter focus mode via button, then navigate home to auto-exit
  fireEvent.click(screen.getByRole('button',{name:'专注阅读'}));
  expect(container.querySelector('main')?.classList.contains('immersive')).toBe(true);
  await act(async()=>{
    history.replaceState(null,'','/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await screen.findByRole('heading',{name:'知识总览'});
  expect(container.querySelector('main')?.classList.contains('immersive')).toBe(false);
  expect(container.querySelector('.module-bar')).not.toBeNull();
});

it('defaults page TOC to collapsed in focus mode, allows expanding, and preserves normal-mode preference',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.startsWith('/api/annotations')
    ? {ok:true,json:async()=>[]}
    : {ok:true,text:async()=>'## 第一节\n\n内容\n\n## 第二节\n\n更多内容'}));
  const view=render(<LibraryPage library={library} route={{doc:'abc123'}} immersive={false}/>);
  await screen.findByRole('heading',{name:'第一节',level:2});
  expect(view.container.querySelector('.page-toc')?.classList.contains('collapsed')).toBe(false);
  expect(localStorage.getItem('sspace.tocCollapsed')).toBe('false');

  // Entering focus mode defaults TOC to collapsed without overwriting localStorage
  view.rerender(<LibraryPage library={library} route={{doc:'abc123'}} immersive={true}/>);
  expect(view.container.querySelector('.page-toc')?.classList.contains('collapsed')).toBe(true);
  expect(view.container.querySelector<HTMLElement>('.page-toc .toc-links')?.hidden).toBe(true);
  expect(readerCss).toMatch(/\.toc-links\[hidden\]\s*\{[^}]*display:\s*none/);
  expect(localStorage.getItem('sspace.tocCollapsed')).toBe('false');

  // Expanding TOC in focus mode works and keeps normal preference untouched
  fireEvent.click(screen.getByRole('button',{name:'展开本页目录'}));
  expect(view.container.querySelector('.page-toc')?.classList.contains('collapsed')).toBe(false);
  expect(view.container.querySelector<HTMLElement>('.page-toc .toc-links')?.hidden).toBe(false);
  expect(localStorage.getItem('sspace.tocCollapsed')).toBe('false');

  // Exiting and re-entering focus mode restores normal preference and resets focus TOC to collapsed
  view.rerender(<LibraryPage library={library} route={{doc:'abc123'}} immersive={false}/>);
  expect(view.container.querySelector('.page-toc')?.classList.contains('collapsed')).toBe(false);
  view.rerender(<LibraryPage library={library} route={{doc:'abc123'}} immersive={true}/>);
  expect(view.container.querySelector('.page-toc')?.classList.contains('collapsed')).toBe(true);
});
