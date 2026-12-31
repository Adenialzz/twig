import {StrictMode} from 'react';
import {act,cleanup,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {Markdown} from './Markdown';
import {library} from './testFixtures';
import mermaid from 'mermaid';

vi.mock('mermaid',()=>({default:{initialize:vi.fn(),render:vi.fn()}}));
const diagram='```mermaid\nflowchart LR\nA --> B\n```';
const svg='<svg role="img" aria-label="测试图"><text>A → B</text></svg>';
beforeEach(()=>vi.mocked(mermaid.render).mockReset());
afterEach(cleanup);

describe('Mermaid in the reader',()=>{
  it('renders diagrams in StrictMode without changing normal code blocks',async()=>{
    vi.mocked(mermaid.render).mockResolvedValue({svg,diagramType:'flowchart'});
    const {container}=render(<StrictMode><Markdown text={diagram+'\n\n```python\nprint(1)\n```'} library={library}/></StrictMode>);
    expect(await screen.findByRole('img',{name:'测试图'})).toBeTruthy();
    expect(container.querySelector('code.language-python')).toBeTruthy();
    expect(container.querySelector('code.language-mermaid')).toBeNull();
    expect(container.querySelectorAll('.mermaid-diagram')).toHaveLength(1);
  });
  it('keeps invalid source and continues rendering later diagrams',async()=>{
    vi.mocked(mermaid.render).mockRejectedValueOnce(new Error('语法错误')).mockResolvedValue({svg,diagramType:'flowchart'});
    const {container}=render(<Markdown text={diagram+'\n\n'+diagram} library={library}/>);
    expect((await screen.findByRole('alert')).textContent).toContain('语法错误');
    expect(await screen.findByRole('img')).toBeTruthy();
    expect(container.querySelector('code.language-mermaid')?.textContent).toContain('A --> B');
  });
  it('discards pending diagrams after switching documents',async()=>{
    let resolve!:(value:Awaited<ReturnType<typeof mermaid.render>>)=>void;
    vi.mocked(mermaid.render).mockReturnValue(new Promise<Awaited<ReturnType<typeof mermaid.render>>>(done=>{resolve=done;}));
    const {rerender,container}=render(<Markdown text={diagram} library={library}/>);
    await waitFor(()=>expect(mermaid.render).toHaveBeenCalled());
    rerender(<Markdown text="# 新文档" library={library}/>);
    await act(async()=>resolve({svg,diagramType:'flowchart'}));
    expect(screen.getByRole('heading').textContent).toBe('新文档');
    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
