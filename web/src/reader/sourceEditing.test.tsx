import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {useState} from 'react';
import {handleSourceKeyDown} from './sourceEditing';

afterEach(cleanup);

function Harness({initial,maxLength}:{initial:string;maxLength?:number}){
  const [value,setValue]=useState(initial);
  return <textarea aria-label="源码" value={value} maxLength={maxLength}
    onKeyDown={e=>handleSourceKeyDown(e,setValue)}
    onChange={e=>setValue(e.target.value)}/>;
}

function key(el:HTMLTextAreaElement,keyName:string,opts:Record<string,unknown>={}){
  fireEvent.keyDown(el,{key:keyName,...opts});
}

describe('sourceEditing',()=>{
  it('indents and outdents single and multi-line selections on Tab / Shift+Tab',()=>{
    render(<Harness initial={'第一行\n第二行\n第三行'}/>);
    const el=screen.getByLabelText('源码') as HTMLTextAreaElement;
    el.setSelectionRange(0,7);
    key(el,'Tab');
    expect(el.value).toBe('  第一行\n  第二行\n第三行');
    expect(el.selectionStart).toBe(0);
    expect(el.selectionEnd).toBe(11);

    key(el,'Tab',{shiftKey:true});
    expect(el.value).toBe('第一行\n第二行\n第三行');
    expect(el.selectionStart).toBe(0);
    expect(el.selectionEnd).toBe(7);

    // Tab on a list line indents the line even with a collapsed caret at line end.
    fireEvent.change(el,{target:{value:'- 列表项'}});
    el.setSelectionRange(5,5);
    key(el,'Tab');
    expect(el.value).toBe('  - 列表项');
    key(el,'Tab',{shiftKey:true});
    expect(el.value).toBe('- 列表项');
  });

  it('continues lists, tasks, ordered items and blockquotes on Enter, and clears empty items',()=>{
    render(<Harness initial={'- 第一项'}/>);
    const el=screen.getByLabelText('源码') as HTMLTextAreaElement;
    el.setSelectionRange(el.value.length,el.value.length);
    key(el,'Enter');
    expect(el.value).toBe('- 第一项\n- ');

    // Empty bullet Enter ends the list.
    key(el,'Enter');
    expect(el.value).toBe('- 第一项\n');

    // Ordered list auto-increments.
    fireEvent.change(el,{target:{value:'1. 第一条'}});
    el.setSelectionRange(el.value.length,el.value.length);
    key(el,'Enter');
    expect(el.value).toBe('1. 第一条\n2. ');

    // Checked task continues as unchecked task.
    fireEvent.change(el,{target:{value:'- [x] 已完成'}});
    el.setSelectionRange(el.value.length,el.value.length);
    key(el,'Enter');
    expect(el.value).toBe('- [x] 已完成\n- [ ] ');

    // Blockquote continues and clears on empty quote.
    fireEvent.change(el,{target:{value:'> 引用内容'}});
    el.setSelectionRange(el.value.length,el.value.length);
    key(el,'Enter');
    expect(el.value).toBe('> 引用内容\n> ');
    key(el,'Enter');
    expect(el.value).toBe('> 引用内容\n');

    // Shift+Enter and IME composition do not auto-continue.
    fireEvent.change(el,{target:{value:'- 保持'}});
    el.setSelectionRange(el.value.length,el.value.length);
    key(el,'Enter',{shiftKey:true});
    expect(el.value).toBe('- 保持');
    key(el,'Enter',{isComposing:true});
    expect(el.value).toBe('- 保持');
  });

  it('respects maxLength and invokes execCommand when supported',()=>{
    render(<Harness initial={'- a'} maxLength={5}/>);
    const el=screen.getByLabelText('源码') as HTMLTextAreaElement;
    el.setSelectionRange(el.value.length,el.value.length);
    key(el,'Enter'); // '- a\n- ' would be 6 chars > 5
    expect(el.value).toBe('- a');

    const exec=vi.fn(()=>false);
    Object.defineProperty(document,'execCommand',{value:exec,configurable:true});
    key(el,'Tab');
    expect(exec).toHaveBeenCalledWith('insertText',false,'  ');
    Reflect.deleteProperty(document,'execCommand');
  });

  it('uses execCommand delete for empty replacement and falls back when execCommand returns true without mutating value',()=>{
    render(<Harness initial={'  - 缩进项'}/>);
    const el=screen.getByLabelText('源码') as HTMLTextAreaElement;
    el.setSelectionRange(el.value.length,el.value.length);

    // Mock execCommand returning true WITHOUT actually mutating el.value: fallback must still update el.value & onChange.
    const noopExec=vi.fn(()=>true);
    Object.defineProperty(document,'execCommand',{value:noopExec,configurable:true});
    key(el,'Tab',{shiftKey:true});
    expect(noopExec).toHaveBeenCalledWith('delete');
    expect(el.value).toBe('- 缩进项');

    // Empty bullet Enter also uses execCommand('delete') and falls back cleanly.
    fireEvent.change(el,{target:{value:'- '}});
    el.setSelectionRange(2,2);
    noopExec.mockClear();
    key(el,'Enter');
    expect(noopExec).toHaveBeenCalledWith('delete');
    expect(el.value).toBe('');
    Reflect.deleteProperty(document,'execCommand');
  });
});
