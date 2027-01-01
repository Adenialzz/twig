import {serializerCtx} from '@milkdown/kit/core';
import {syntaxEditor} from './editorSyntax';
import {afterEach,beforeAll,expect,it,vi} from 'vitest';
import {TextSelection} from '@milkdown/kit/prose/state';
import {closeHistory} from '@milkdown/kit/prose/history';
import {createEditor,type EditorRuntime,type EditorOptions} from './editorRuntime';
import {renderMarkdown} from '../Markdown';
import {library} from '../testFixtures';

const instances:EditorRuntime[]=[];
beforeAll(()=>{
  Range.prototype.getClientRects=()=>[] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect=()=>new DOMRect();
  HTMLElement.prototype.scrollIntoView=vi.fn();
});
afterEach(async()=>{for(const instance of instances)await instance.destroy();instances.length=0;document.body.innerHTML='';});
async function setup(value='原始正文',extra:Partial<EditorOptions>={}){
  const root=document.createElement('div');document.body.append(root);
  const options:EditorOptions={value,path:'source/notes/test.md',label:'正文',placeholder:'写正文',disabled:false,onChange:vi.fn(),onNotice:vi.fn(),...extra};
  const instance=await createEditor(root,options);instances.push(instance);
  return {instance,options,view:instance.view,root};
}
it('keeps original bytes through load, focus, selection and external value feedback',async()=>{
  const value='* 一个条目\n\n\n文字  \n尾行';
  const {instance,view,options}=await setup(value);
  view.focus();view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,3)));
  instance.update({...options,value});instance.setValue(value);
  expect(instance.read()).toBe(value);expect(options.onChange).not.toHaveBeenCalled();
});
it('publishes document changes synchronously and keeps undo across value feedback',async()=>{
  const {instance,view,options}=await setup();
  view.dispatch(view.state.tr.insertText('末字',5));
  expect(instance.read()).toContain('原始正文末字');
  expect(options.onChange).toHaveBeenLastCalledWith(instance.read());
  instance.setValue(instance.read());instance.run('undo');
  expect(instance.read().trim()).toBe('原始正文');
});
it('resets content only on an explicit external replacement',async()=>{
  const {instance,view,options}=await setup();
  instance.setValue('重载的草稿');
  expect(view.state.doc.textContent).toBe('重载的草稿');expect(options.onChange).not.toHaveBeenCalled();
});
it.each(['```js\ncode\n```','$$x^2$$','- 条目','| A | B |\n|---|---|\n| a | b |'])('does not append a paragraph when merely selecting: %s',async value=>{
  const {instance,view,options}=await setup(value);
  view.focus();view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(0))));
  expect(instance.read()).toBe(value);expect(options.onChange).not.toHaveBeenCalled();
});

it('rejects unsupported syntax before replacing the document',async()=>{
  const {instance,view,options}=await setup();
  expect(instance.setValue('\\(x\\)')).toContain('源码');
  expect(view.state.doc.textContent).toBe('原始正文');expect(instance.read()).toBe('原始正文');expect(options.onChange).not.toHaveBeenCalled();
});
it('enforces disabled state and limits, while allowing deletions',async()=>{
  const {instance,view,options}=await setup('原始正文',{maxLength:8});
  view.dispatch(view.state.tr.insertText('超过字数限制',5));
  expect(instance.read()).toBe('原始正文');expect(options.onNotice).toHaveBeenCalled();
  instance.update({...options,disabled:true});view.dispatch(view.state.tr.insertText('字',5));
  expect(view.dom.getAttribute('contenteditable')).toBe('false');expect(instance.read()).toBe('原始正文');
  instance.update(options);view.dispatch(view.state.tr.delete(1,3));expect(instance.read().trim()).toBe('正文');
});
it('resolves images for display and serializes original path, alt and title',async()=>{
  const {instance,root,view}=await setup('![机制图](<../../wiki/figures/图 一.svg> "图题")');
  expect(root.querySelector('img[data-source]')?.getAttribute('src')).toContain('/wiki/figures/');
  view.dispatch(view.state.tr.insertText('后记',2));
  expect(instance.read()).toContain('![机制图](<../../wiki/figures/图 一.svg> "图题")');
});

it('pastes Markdown while retaining source paths and refuses unsupported math',async()=>{
  const {instance,view,options}=await setup('');
  function paste(text:string){const event=new Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(event,'clipboardData',{value:{files:[],getData:(type:string)=>type==='text/plain'?text:''}});view.dom.dispatchEvent(event);}
  paste('**粗体**\n\n[链接](<中文 文件.md>)');
  expect(instance.read()).toContain('**粗体**');expect(instance.read()).toContain('<中文 文件.md>');
  const previous=instance.read();paste('\\(x\\)');expect(instance.read()).toBe(previous);expect(options.onNotice).toHaveBeenCalled();
});

it('synchronizes focused code language input and supports undo',async()=>{
  const source='```js sample.js\nx\n```';
  const {instance,root}=await setup(source);const language=root.querySelector('[aria-label="代码语言"]') as HTMLInputElement;
  language.focus();language.value='python';language.dispatchEvent(new Event('input',{bubbles:true}));
  expect(document.activeElement).toBe(language);expect(instance.read()).toContain('```python sample.js\nx');
  instance.run('undo');expect(instance.read()).toBe(source);expect(language.value).toBe('js');
  instance.run('redo');expect(language.value).toBe('python');
});

it('checks pasted Markdown against the reader before accepting a conversion',async()=>{
  const {instance,view,options}=await setup('原始正文');
  const event=new Event('paste',{bubbles:true,cancelable:true});
  Object.defineProperty(event,'clipboardData',{value:{files:[],getData:(type:string)=>type==='text/plain'?'> $$\n> x^2\n> $$':''}});
  view.dom.dispatchEvent(event);
  expect(instance.read()).toBe('原始正文');expect(options.onNotice).toHaveBeenCalledWith(expect.stringContaining('源码'));
});
it.each(['Header','alpha'])('rejects pasted hard breaks in a table cell without changing content or history: %s',async text=>{
  const source='| Header |\n| --- |\n| alpha |';const {instance,view,options}=await setup(source);
  let end=0;view.state.doc.descendants((node,pos)=>{if(node.isText&&node.text===text)end=pos+node.nodeSize;});
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,end)));
  view.dispatch(closeHistory(view.state.tr.insertText('!')));const before=instance.read();
  const event=new Event('paste',{bubbles:true,cancelable:true});
  Object.defineProperty(event,'clipboardData',{value:{files:[],getData:(type:string)=>type==='text/plain'?'first  \nsecond':''}});
  view.dom.dispatchEvent(event);
  expect(instance.read()).toBe(before);expect(view.state.doc.textContent).not.toContain('first');
  expect(options.onNotice).toHaveBeenLastCalledWith(expect.stringContaining('表格单元格'));
  instance.run('undo');expect(instance.read()).toBe(source);instance.run('redo');expect(instance.read()).toBe(before);
});
it('rejects a direct table hard-break transaction but keeps hard breaks in ordinary paragraphs',async()=>{
  const source='| Header |\n| --- |\n| alpha |';const {instance,view,options}=await setup(source);
  let end=0;view.state.doc.descendants((node,pos)=>{if(node.isText&&node.text==='alpha')end=pos+node.nodeSize;});
  view.dispatch(view.state.tr.insert(end,view.state.schema.nodes.hardbreak.create()));
  expect(instance.read()).toBe(source);expect(options.onChange).not.toHaveBeenCalled();
  const paragraph=await setup('alpha');
  paragraph.view.dispatch(paragraph.view.state.tr.insert(3,paragraph.view.state.schema.nodes.hardbreak.create()));
  expect(renderMarkdown(paragraph.instance.read(),'README.md',library,{},'http://localhost').html).toContain('<br>');
});
it('edits task status and table structure through actual commands',async()=>{
  const {instance,root,view}=await setup('- [ ] 待办');
  const checkbox=root.querySelector('input[type=checkbox]') as HTMLInputElement;checkbox.checked=true;checkbox.dispatchEvent(new Event('change',{bubbles:true}));
  expect(instance.read()).toContain('- [x] 待办');
  instance.setValue('');instance.run('table');
  const table=view.state.doc.firstChild!;expect(table.type.name).toBe('table');
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,4)));
  instance.run('column');expect(view.state.doc.firstChild!.firstChild!.childCount).toBe(4);
  instance.run('row');expect(view.state.doc.firstChild!.childCount).toBe(4);
});

it.each(['```js\n```','```js\n```\n\n后文','前文\n\n```js\n```','前文\n\n```js\n```\n\n后文','> ```js\n> ```','- 条目\n\n  ```js\n  ```'])('removes empty code formatting with Backspace and supports undo: %s',async source=>{
  const {instance,view,root}=await setup(source);expect(instance.reason).toBe('');
  const originalText=view.state.doc.textContent;
  let position=0;view.state.doc.descendants((node,pos)=>{if(node.type.name==='code_block')position=pos;});
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,position+1)));view.focus();
  view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',bubbles:true,cancelable:true}));
  expect(root.querySelector('.editor-code')).toBeNull();expect(view.state.doc.textContent).toBe(originalText);
  view.state.doc.check();instance.run('undo');expect(root.querySelector('.editor-code')).toBeTruthy();
  expect(instance.read()).toBe(source);
});
it('syncs the deletion when the browser replaces the code content element',async()=>{
  const source='```js sample.js\ns\n```';
  const {instance,view,root}=await setup(source);
  view.focus();
  root.querySelector('.editor-code pre')!.replaceChildren(document.createElement('br'));
  await vi.waitFor(()=>expect(view.state.doc.firstChild!.textContent).toBe(''));
  expect(instance.read()).toContain('```js sample.js\n```');
  view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',bubbles:true,cancelable:true}));
  expect(root.querySelector('.editor-code')).toBeNull();
  instance.run('undo');expect(root.querySelector('.editor-code code')?.textContent).toBe('');
  instance.run('undo');expect(instance.read()).toBe(source);
});
it('deletes only the chosen code block and restores it as one undo step',async()=>{
  const source='前文\n\n```js sample.js\nconst a = 1;\n```\n\n后文';
  const {instance,view,root}=await setup(source);
  view.dispatch(view.state.tr.insertText('新',1));
  (root.querySelector('.code-delete') as HTMLButtonElement).click();
  expect(view.state.doc.textContent).toBe('新前文后文');expect(root.querySelector('.editor-code')).toBeNull();
  instance.run('undo');expect(root.querySelector('.editor-code code')?.textContent).toBe('const a = 1;');
  expect(instance.read()).toContain('新前文');expect(instance.read()).toContain('```js sample.js');
});
it('deletes a sole code block into an editable paragraph and respects disabled state',async()=>{
  const {instance,view,root,options}=await setup('```js\ncode\n```');
  instance.update({...options,disabled:true});(root.querySelector('.code-delete') as HTMLButtonElement).click();
  expect(instance.read()).toBe('```js\ncode\n```');
  instance.update(options);(root.querySelector('.code-delete') as HTMLButtonElement).click();
  expect(view.state.doc.firstChild?.type.name).toBe('paragraph');expect(instance.read().trim()).toBe('');
  view.dispatch(view.state.tr.insertText('正文'));expect(instance.read().trim()).toBe('正文');
});
it('turning selected paragraphs into tasks preserves their text and marks',async()=>{
  const {instance,view}=await setup('**第一项**\n\n第二项');
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,1,view.state.doc.content.size-1)));
  instance.run('task');
  expect(instance.read()).toContain('- [ ] **第一项**');expect(instance.read()).toContain('- [ ] 第二项');
  instance.run('undo');expect(instance.read()).toBe('**第一项**\n\n第二项');
});
it('creates, saves and undoes an empty task without a serialization error',async()=>{
  const {instance,view,root}=await setup('');instance.run('task');
  expect(root.querySelector('.editor-task input')).toBeTruthy();const saved=instance.read();
  instance.run('undo');expect(instance.read()).toBe('');instance.run('redo');expect(instance.read()).toBe(saved);
  view.dispatch(view.state.tr.insertText('待办'));expect(instance.read()).toContain('- [ ] 待办');
});
it.each([false,true])('keeps an empty task checked=%s after erasing text, undo/redo and three reopenings',async checked=>{
  const source=`- [${checked?'x':' '}] 待办`;const {instance,view}=await setup(source);
  let from=0;view.state.doc.descendants((node,pos)=>{if(node.isText&&node.text==='待办')from=pos;});
  view.dispatch(closeHistory(view.state.tr.delete(from,from+2)));const saved=instance.read();
  instance.run('undo');expect(instance.read()).toBe(source);instance.run('redo');expect(instance.read()).toBe(saved);
  let value=saved;
  for(let round=0;round<3;round++){
    const reopened=await setup(value);
    expect(reopened.instance.reason).toBe('');
    const checkbox=reopened.root.querySelector<HTMLInputElement>('.editor-task input');
    expect(checkbox?.checked).toBe(checked);expect(reopened.view.state.doc.textContent).toBe('');
    const html=renderMarkdown(value,'README.md',library,{},'http://localhost').html;
    const body=new DOMParser().parseFromString(html,'text/html');
    expect(body.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(checked);
    expect(body.body.textContent?.trim()).toBe('');
    expect(reopened.options.onChange).not.toHaveBeenCalled();
    // The restored empty task remains interactive and can return to its saved state.
    checkbox!.checked=!checked;checkbox!.dispatchEvent(new Event('change',{bubbles:true}));
    checkbox!.checked=checked;checkbox!.dispatchEvent(new Event('change',{bubbles:true}));
    value=reopened.instance.read();expect(value).toBe(saved);
  }
});

it.each(['$x\ny$'])('keeps unsupported inline formula source unchanged: %s',async source=>{
  const {instance,options}=await setup(source);
  expect(instance.reason).toContain('行内公式');expect(instance.read()).toBe(source);expect(options.onChange).not.toHaveBeenCalled();
});

it('locates a formula next to a digit after a fenced example',async()=>{
  const source='~~~md\n1. 示例\n  2. 示例\n~~~\n\n2$x$';
  const {instance,options}=await setup(source);
  expect(instance.reason).toContain('数字');
  expect(instance.fallbackLines).toEqual([6]);
  expect(options.onChange).not.toHaveBeenCalled();
});

it.each(['2$x$','$x$2'])('falls back before displaying an inline formula next to a digit: %s',async source=>{
  const {instance}=await setup(source);expect(instance.reason).toContain('源码');expect(instance.read()).toBe(source);
});

it('checks formula context when ordinary text is typed beside an existing formula',async()=>{
  const {instance,view,options}=await setup('$x$');view.dispatch(view.state.tr.insertText('2',2));
  expect(instance.read()).toBe('$x$');expect(options.onNotice).toHaveBeenCalledWith(expect.stringContaining('数字'));
  view.dispatch(view.state.tr.insertText(' 2',2));expect(instance.read()).toContain('$x$ 2');
});

it('keeps imported escaped dollars literal and paired dollars inside code unchanged',async()=>{
  const {instance,view,root}=await setup('\\$x\\$ and `$$`');
  view.dispatch(view.state.tr.insertText('!',1));expect(root.querySelector('.katex')).toBeNull();expect(instance.read()).toContain('\\$x\\$');
});

it.each(['$','$$','$ x $','a*b','[label]','#','a_b','https://example.com','user@example.com',String.raw`\*literal\*`])('does not add escapes to newly entered plain text: %s',async text=>{
  const {instance,view}=await setup('');view.dispatch(view.state.tr.insertText(text));
  expect(instance.read().trim()).toBe(text);
});
it('preserves existing manual escapes after editing another paragraph',async()=>{
  const source=String.raw`\*literal\* and \$x\$`+'\n\n后文';
  const {instance,view}=await setup(source);expect(instance.reason).toBe('');
  view.dispatch(view.state.tr.insertText('新',view.state.doc.content.size-1));
  expect(instance.read()).toContain(String.raw`\*literal\* and \$x\$`);
});
it.each(['**bold**','[label](https://example.com)','~~strike~~','*italic*',String.raw`\*literal\*`])('recognizes completed Markdown on leaving and reopens consistently: %s',async source=>{
  const {instance,view}=await setup('');view.dispatch(view.state.tr.insertText(source));
  instance.commit();const saved=instance.read();expect(saved).not.toContain('\\\\');
  const reopened=await setup(saved);expect(reopened.instance.reason).toBe('');
  expect(reopened.view.state.doc.toJSON()).toEqual(view.state.doc.toJSON());
  expect(renderMarkdown(saved,'README.md',library,{},'http://localhost').html).toBe(renderMarkdown(source,'README.md',library,{},'http://localhost').html);
});
it.each(['$','$$','**','[label'])('keeps unfinished Markdown editable across saving and reopening: %s',async source=>{
  const {instance,view}=await setup('');view.dispatch(view.state.tr.insertText(source));instance.commit();
  const reopened=await setup(instance.read());expect(reopened.instance.reason).toBe('');
  expect(reopened.view.state.doc.textContent).toBe(source);expect(reopened.root.querySelector('.editor-math')).toBeNull();
});

function inPlaceInput(root:HTMLElement,value:string){
  const input=root.querySelector('textarea[aria-label="原地编辑 Markdown"]') as HTMLTextAreaElement;
  input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));return input;
}
it('shows formula source and live rendering separately while autosaving',async()=>{
  const {instance,root,options}=await setup('$x$');
  (root.querySelector('.math-preview') as HTMLButtonElement).click();
  expect(root.querySelector('.editor-inplace-source')).toBeTruthy();expect(root.querySelector('.editor-math-live .katex')).toBeTruthy();
  expect(instance.read()).toBe('$x$');expect(options.onChange).not.toHaveBeenCalled();
  inPlaceInput(root,'$\\alpha$');expect(instance.read().trim()).toBe('$\\alpha$');
  expect(root.querySelector('.editor-math-live annotation')?.textContent).toBe('\\alpha');
  expect(instance.commit()).toBe(true);expect(root.querySelector('.editor-inplace')).toBeNull();
  expect(root.querySelector('.math-preview .katex')).toBeTruthy();
  instance.run('undo');expect(instance.read()).toBe('$x$');instance.run('redo');expect(instance.read().trim()).toBe('$\\alpha$');
});
it('preserves incomplete in-place source and continues editing after replacing the node type',async()=>{
  const {instance,root}=await setup('$x$');(root.querySelector('.math-preview') as HTMLButtonElement).click();
  const input=inPlaceInput(root,'$\\');expect(instance.read().trim()).toBe('$\\');
  expect(root.querySelector('.editor-math-live')?.textContent).toContain('输入完整');
  expect(root.querySelector('.editor-inplace-source')).toBe(input);
  inPlaceInput(root,'$y$');expect(instance.read().trim()).toBe('$y$');
  instance.commit();expect(root.querySelector('.math-preview .katex')).toBeTruthy();
});
it('opens and closes a block formula without rewriting its original bytes',async()=>{
  const source='$$\nx+y\n$$\n\n\n';const {instance,root,options}=await setup(source);
  (root.querySelector('.math-preview') as HTMLButtonElement).click();
  expect(root.querySelector('.editor-math-live .katex-display')).toBeTruthy();instance.commit();
  expect(instance.read()).toBe(source);expect(options.onChange).not.toHaveBeenCalled();
});
it('inserts link and image Markdown directly and rejects temporary image drafts without losing input',async()=>{
  const {instance,root}=await setup('');instance.insertInPlace('link');
  inPlaceInput(root,'[链接](one.md)');expect(instance.read()).toContain('[链接](one.md)');instance.commit();
  instance.insertInPlace('image');const input=inPlaceInput(root,'![图](blob:temporary)');
  expect(instance.commit()).toBe(false);expect(input.value).toBe('![图](blob:temporary)');
  expect(instance.read()).not.toContain('blob:');inPlaceInput(root,'![图](image.svg)');
  expect(instance.commit()).toBe(true);expect(root.querySelector('img[data-source]')?.getAttribute('src')).toContain('image.svg');
});
it('keeps a length-rejected in-place draft until corrected or discarded',async()=>{
  const {instance,root}=await setup('$x$',{maxLength:20});(root.querySelector('.math-preview') as HTMLButtonElement).click();
  inPlaceInput(root,'$'+'x'.repeat(30)+'$');expect(instance.commit()).toBe(false);expect(instance.read()).toBe('$x$');
  instance.cancelEdit();expect(root.querySelector('.editor-inplace')).toBeNull();expect(instance.read()).toBe('$x$');
});
it('waits for composition to finish before applying an in-place change',async()=>{
  const {instance,root}=await setup('$x$');(root.querySelector('.math-preview') as HTMLButtonElement).click();
  const input=root.querySelector('textarea')!;input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
  inPlaceInput(root,'$中文$');expect(instance.read()).toBe('$x$');
  input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));expect(instance.read()).toContain('$中文$');
});
it('keeps a locally edited source when its original range is removed externally',async()=>{
  const {instance,root,view}=await setup('$x$ 后文');(root.querySelector('.math-preview') as HTMLButtonElement).click();
  view.dispatch(view.state.tr.delete(1,2));const saved=instance.read();
  expect(()=>inPlaceInput(root,'$y$')).not.toThrow();expect(instance.commit()).toBe(false);
  expect(instance.read()).toBe(saved);expect(root.querySelector('textarea')?.value).toBe('$y$');
  instance.cancelEdit();expect(root.querySelector('.editor-inplace')).toBeNull();
});
it('opens, edits and reopens a padded inline formula without fallback or trimming',async()=>{
  const source='$12131\\times 1223 $';const {instance,root,options}=await setup(source);
  expect(instance.reason).toBe('');expect(root.querySelector('.katex')).toBeTruthy();expect(options.onChange).not.toHaveBeenCalled();
  (root.querySelector('.math-preview') as HTMLButtonElement).click();inPlaceInput(root,'$ 12131\\times 1224 $');
  expect(instance.commit()).toBe(true);expect(instance.read().trim()).toBe('$ 12131\\times 1224 $');
  const reopened=await setup(instance.read());expect(reopened.instance.reason).toBe('');expect(reopened.root.querySelector('.katex')).toBeTruthy();
});

it.each([['`abc`',''],['`abc`','后文'],['``a`b``','']])('exits inline code %s before %s with ArrowRight',async(code,suffix)=>{
  const {instance,root,view}=await setup(code+suffix);
  const target=root.querySelector('code')!;
  const click=new MouseEvent('click');
  Object.defineProperty(click,'target',{value:target});
  view.someProp('handleClick',handler=>handler(view,1,click));
  const input=root.querySelector('textarea')!;
  const right=()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  input.setSelectionRange(2,2);right();
  expect(root.querySelector('textarea')).toBe(input);
  const end=input.value.search(/`+$/);
  input.setSelectionRange(end,end);right();
  expect(root.querySelector('textarea')).toBeNull();
  view.dispatch(view.state.tr.insertText('文'));
  expect(instance.read().trim()).toBe(code+'文'+suffix);
});

it('keeps formula selection and composition inside the source field',async()=>{
  const {instance,root,options}=await setup('$x$');(root.querySelector('.math-preview') as HTMLButtonElement).click();
  const input=root.querySelector('textarea')!;input.setSelectionRange(2,2);
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}));
  expect(root.querySelector('textarea')).toBe(input);
  input.setSelectionRange(1,2);input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  expect(root.querySelector('textarea')).toBe(input);
  input.setSelectionRange(2,2);input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  expect(root.querySelector('textarea')).toBe(input);
  input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  expect(root.querySelector('textarea')).toBeNull();expect(instance.read()).toBe('$x$');expect(options.onChange).not.toHaveBeenCalled();
});

it.each(['before','between','after'])('creates a display formula %s existing formulas without exposing unmatched delimiters',async position=>{
  const parts=['$$\na=b\n$$','说明。','$$\nc=d\n$$'];
  parts.splice(position==='before'?0:position==='between'?2:3,0,'$');
  const {instance,view,root,options}=await setup(parts.join('\n\n'));
  let caret=0;view.state.doc.descendants((node,pos)=>{if(node.type.name==='paragraph'&&node.textContent==='$')caret=pos+2;});
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,caret)));
  const handled=view.someProp('handleTextInput',handler=>handler(view,caret,caret,'$',()=>view.state.tr.insertText('$')));
  const enter=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
  if(handled){
    expect(document.activeElement).toBe(root.querySelector('textarea'));
    root.querySelector('textarea')!.dispatchEvent(enter);
  }else{
    view.dispatch(view.state.tr.insertText('$'));
    view.someProp('handleKeyDown',handler=>handler(view,enter));
  }
  inPlaceInput(root,'x+y');expect(instance.commit()).toBe(true);
  expect(options.onNotice).not.toHaveBeenCalled();
  const saved=instance.read();expect(saved).toContain('$$\nx+y\n$$');
  const reopened=await setup(saved);expect(reopened.instance.reason).toBe('');
  expect(reopened.root.querySelectorAll('.editor-math')).toHaveLength(3);
  expect(saved).toContain('$$\na=b\n$$');expect(saved).toContain('$$\nc=d\n$$');
});

it('retains an unfinished delimiter draft when closing would change a later formula',async()=>{
  const {instance,view,root}=await setup('$\n\n说明\n\n$$\na=b\n$$');
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,2)));
  view.someProp('handleTextInput',handler=>handler(view,2,2,'$',()=>view.state.tr.insertText('$')));
  expect(instance.commit()).toBe(false);
  expect((root.querySelector('textarea') as HTMLTextAreaElement).value).toBe('$$');
  expect(instance.read()).toBe('$\n\n说明\n\n$$\na=b\n$$');
  inPlaceInput(root,'$x$');expect(instance.commit()).toBe(true);
  expect(instance.read()).toContain('$x$');expect(instance.read()).toContain('$$\na=b\n$$');
});

it('completes a single-line display formula draft before later formulas',async()=>{
  const {instance,view,root}=await setup('$\n\n说明\n\n$$\na=b\n$$');
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,2)));
  view.someProp('handleTextInput',handler=>handler(view,2,2,'$',()=>view.state.tr.insertText('$')));
  inPlaceInput(root,'$$x+y$$');
  expect(root.querySelector('textarea')).toBeNull();
  expect(instance.read()).toContain('$$x+y$$');
  expect(instance.read()).toContain('$$\na=b\n$$');
  const reopened=await setup(instance.read());expect(reopened.instance.reason).toBe('');
  expect(reopened.root.querySelectorAll('.editor-math')).toHaveLength(2);
});

it.each([
  ['#### 四级标题','四级标题',4],
  ['# 一级标题','一级标题',1],
  ['###### **加粗**标题','**加粗**标题',6],
  ['> #### 引用标题','> 引用标题',4],
  ['- 条目\n\n  #### 列表标题','- 条目\n\n  列表标题',4],
])('turns a heading directly into a paragraph on Backspace at start and supports undo: %s',async(source,expected,level)=>{
  const {instance,view}=await setup(source);
  let headingPos=-1;
  view.state.doc.descendants((node,pos)=>{if(headingPos<0&&node.type.name==='heading')headingPos=pos;});
  expect(headingPos).toBeGreaterThanOrEqual(0);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,headingPos+1)));
  view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',bubbles:true,cancelable:true}));
  expect(instance.read().trim()).toBe(expected);
  expect(instance.state().block).toBe('heading-0');
  instance.run('undo');
  expect(instance.read().trim()).toBe(source);
  expect(instance.state().block).toBe(`heading-${level}`);
});

it('keeps heading format when Backspace is pressed inside heading text',async()=>{
  const {instance,view}=await setup('#### 标题');
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,2)));
  const handled=view.someProp('handleKeyDown',handler=>handler(view,new KeyboardEvent('keydown',{key:'Backspace',bubbles:true,cancelable:true})));
  expect(handled).toBeFalsy();
  expect(instance.state().block).toBe('heading-4');
});

it('lifts a first list item with nested children on Backspace and supports undo',async()=>{
  const source='上一段\n\n-\n  - 子项\n- 后续项';
  const {instance,view}=await setup(source);
  let emptyItemPos=0;
  view.state.doc.descendants((node,pos)=>{
    if(!emptyItemPos&&node.type.name==='paragraph'&&!node.content.size&&view.state.doc.resolve(pos).parent.type.name==='list_item')emptyItemPos=pos+1;
  });
  expect(emptyItemPos).toBeGreaterThan(0);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,emptyItemPos)));
  view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',bubbles:true,cancelable:true}));
  expect(instance.read()).toContain('- 子项');
  expect(instance.read()).not.toMatch(/^-\s*\n\s+- 子项/m);
  instance.run('undo');
  expect(instance.read()).toBe(source);
});

it('lifts the first nested sub-item out one level on Backspace',async()=>{
  const source='- 父项\n  - 子项';
  const {instance,view}=await setup(source);
  let subPos=0;
  view.state.doc.descendants((node,pos)=>{
    if(node.type.name==='paragraph'&&node.textContent==='子项')subPos=pos+1;
  });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,subPos)));
  view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',bubbles:true,cancelable:true}));
  expect(instance.read().trim()).toBe('- 父项\n- 子项');
});

for(const direction of ['Left','Right']){
  it.each(['**','__','*','_','~~','`'])('leaves paired %s with Arrow'+direction+' and types outside the mark',async marker=>{
    const {root,view}=await setup('前文');
    view.dispatch(view.state.tr.insertText(marker+marker,3));
    const pos=3+marker.length;
    view.someProp('handleTextInput',handler=>handler(view,pos,pos,'abc',()=>view.state.tr.insertText('abc')));
    const input=root.querySelector('textarea')!;
    const caret=marker.length+(direction==='Left'?0:3);
    input.setSelectionRange(caret,caret);
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Arrow'+direction,bubbles:true}));
    expect(root.querySelector('textarea')).toBeNull();
    view.dispatch(view.state.tr.insertText('X'));
    expect(view.state.doc.textContent).toBe(direction==='Left'?'前文Xabc':'前文abcX');
    expect(view.state.selection.$from.nodeBefore?.marks).toEqual([]);
  });
  it.each(['link','image'] as const)('leaves %s only at the outer '+direction+' edge',async kind=>{
    const {root,instance,view}=await setup('');
    instance.insertInPlace(kind);
    const input=inPlaceInput(root,(kind==='image'?'!':'')+'[abc](test.svg)');
    const press=()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Arrow'+direction,bubbles:true}));
    input.setSelectionRange(4,4);press();
    expect(root.querySelector('textarea')).toBe(input);
    const edge=direction==='Left'?0:input.value.length;
    input.setSelectionRange(edge,edge);press();
    expect(root.querySelector('textarea')).toBeNull();
    view.dispatch(view.state.tr.insertText('X'));
    expect(instance.read().trim()).toBe(direction==='Left'?'X'+input.value:input.value+'X');
  });
}

it('普通段落快速序列化与 Milkdown 一致，加入格式后仍保留原文',async()=>{
  const {view,instance}=await setup('中文 &amp; English\n\n第二段');
  const reference=await syntaxEditor(document.createElement('div')).create();
  try{
    for(const text of ['新增🙂','  空格','\\*字面星号','123']){
      view.dispatch(view.state.tr.insertText(text,2));
      expect(instance.read()).toBe(reference.action(ctx=>ctx.get(serializerCtx)(view.state.doc)));
    }
    view.dispatch(view.state.tr.addMark(1,3,view.state.schema.marks.strong.create()));
    expect(instance.read()).toBe(reference.action(ctx=>ctx.get(serializerCtx)(view.state.doc)));
  }finally{await reference.destroy();}
});
