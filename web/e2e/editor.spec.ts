import {test,expect,type Page} from '@playwright/test';

// All API writes stay in memory. No test starts the real knowledge-base backend.
async function fixture(page:Page,initial='原始正文',initialSummary='原始总结'){
  let body=initial,summary=initialSummary,revision=1,conflict=false,delay=0;
  const writes:{path:string;body:Record<string,string>}[]=[];
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,data=request.method()==='POST'?request.postDataJSON():null;
    const json=(value:unknown,status=200)=>route.fulfill({status,json:value});
    if(data){
      writes.push({path,body:data});
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
      if(conflict)return json({error:'内容已被修改，请保留草稿后合并。'},409);
      if(path==='/api/source'||path==='/api/notes')body=data.body??data.content;
      else if(path==='/api/summary')summary=data.body;
      else throw new Error(`Unexpected write: ${path}`);
      revision++;
      return json({doc_id:'test01',title:data.title||'测试笔记',source:'source/notes/test.md',body:path==='/api/summary'?summary:body,revision:String(revision)});
    }
    if(path==='/api/library')return json({root:'/fixture',documents:[{doc_id:'test01',title:'测试笔记',doc_type:'user_note',source:'source/notes/test.md',topics:[],related_to:[],ingested_at:'2026-11-15'}],topics:[],cards:{test01:'wiki/cards/test01-test.md'},summaries:{test01:'卡片内容'},snapshots:{}});
    if(path==='/api/source')return json({title:'测试笔记',body,source:'source/notes/test.md',revision:String(revision)});
    if(path==='/api/summary')return json({body:summary,revision:String(revision)});
    if(path==='/api/agent/state')return json({revision:1,connected:false,active:null,sessions:[],requests:[]});
    if(path.startsWith('/api/annotations'))return json([]);
    if(path==='/api/summaries/recent')return json([]);
    if(path==='/api/search')return json({results:[]});
    throw new Error(`Unexpected read: ${path}`);
  });
  await page.route('**/test.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="50" height="30"><rect width="50" height="30" fill="green"/></svg>'}));
  await page.route('**/source/notes/test.md',route=>route.fulfill({body,contentType:'text/plain'}));
  await page.route('**/wiki/cards/test01-test.md',route=>route.fulfill({body:'# 测试笔记\n\n卡片内容',contentType:'text/plain'}));
  await page.route('**/wiki/README.md',route=>route.fulfill({body:'# 测试知识库',contentType:'text/plain'}));
  return {writes,errors,get body(){return body;},get summary(){return summary;},set conflict(value:boolean){conflict=value;},set delay(value:number){delay=value;}};
}
const sourceURL='/doc/test01/source';
async function edit(page:Page){await page.goto('/doc/test01/edit');const input=page.getByRole('textbox',{name:'正文',exact:true});await expect(input).toHaveAttribute('contenteditable','true');return input;}

test('顶部操作按内容和导航分组，窄屏能用键盘到达末项且不挤出视口',async({page})=>{
  await fixture(page);
  await page.goto(sourceURL);
  const tools=page.getByRole('toolbar',{name:'阅读操作'});
  const editNote=tools.getByRole('button',{name:'编辑原文'});
  const floating=tools.getByRole('button',{name:'浮窗编辑阅读笔记'});
  const focus=tools.getByRole('button',{name:'专注阅读'});
  await expect(tools.getByRole('button',{name:/批注/})).toBeVisible();
  await expect(tools.getByRole('button',{name:/上一篇|下一篇/})).toHaveCount(0);
  await expect(tools.getByRole('link',{name:'围绕此文提问'})).toBeVisible();
  const actions=tools.locator('a,button');
  await expect(actions).toHaveCount(5);
  for(const action of await actions.all()){
    await expect(action).toHaveAttribute('title',/\S/);
    await expect(action).toHaveText('');
    await expect(action.locator('svg')).toHaveCount(1);
    expect((await action.boundingBox())!.width).toBe((await focus.boundingBox())!.width);
  }
  await expect(page.locator('.doc-header').getByRole('link',{name:'打开 Markdown'})).toBeVisible();
  await editNote.press('ArrowRight');
  await expect(floating).toBeFocused();
  await floating.press('End');
  await expect(focus).toBeFocused();
  await focus.press('Home');
  await expect(editNote).toBeFocused();
  for(const width of [1280,800,690,390,320]){
    await page.setViewportSize({width,height:760});
    await expect(focus).toBeInViewport({ratio:1});
    await expect(editNote).toBeInViewport({ratio:1});
    await expect(page.getByRole('link',{name:'阅读笔记',exact:true})).toBeInViewport({ratio:1});
    expect(await page.locator('.reader-bar').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
  await page.emulateMedia({colorScheme:'dark'});
  await editNote.click();
  const formats=page.getByRole('toolbar',{name:'Markdown 格式'});
  await expect(formats.getByRole('button',{name:'粗体'})).toBeEnabled();
  await expect(page.getByLabel('更多格式')).toBeInViewport({ratio:1});
  await expect(page.getByLabel('编辑提示')).toBeInViewport({ratio:1});
  await page.setViewportSize({width:1280,height:800});
  const modes=page.getByRole('group',{name:'编辑方式'});
  await expect.poll(async()=>{
    const [a,b]=await Promise.all([modes.boundingBox(),formats.boundingBox()]);
    return a&&b?(a.y+a.height/2)-(b.y+b.height/2):Infinity;
  }).toBeCloseTo(0,0);
});

test('编辑原文分别恢复可视模式和源码模式的滚动位置，且源码区随内容自动增高',async({page})=>{
  const state=await fixture(page,Array.from({length:100},(_,i)=>'第 '+i+' 段正文').join('\n\n'));
  await edit(page);
  const pane=page.locator('.note-page');
  const canvas=pane.locator('.editor-scroll-body');
  const pageTop=()=>canvas.evaluate(el=>el.scrollTop);
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toBeEnabled();
  await canvas.evaluate(el=>el.scrollTop=900);
  await expect.poll(pageTop).toBe(900);
  await page.getByRole('button',{name:'源码',exact:true}).click();
  const source=page.locator('textarea[aria-label="正文"]');
  await expect(source).toBeVisible();
  await expect.poll(()=>source.evaluate(element=>element.scrollHeight<=element.clientHeight+1&&element.clientHeight>600)).toBe(true);
  await canvas.evaluate(el=>el.scrollTop=600);
  await expect.poll(pageTop).toBe(600);
  await page.getByRole('button',{name:'可视',exact:true}).click();
  await expect.poll(pageTop).toBe(900);
  await page.goto('/');
  await expect(pane).toHaveCount(0);
  await edit(page);
  await expect.poll(pageTop).toBe(900);
  await page.getByRole('button',{name:'源码',exact:true}).click();
  await expect.poll(pageTop).toBe(600);
  await page.reload();
  await expect.poll(pageTop).toBe(600);
  expect(state.writes).toHaveLength(0);
});

type Entry='new'|'source'|'summary';
async function openEntry(page:Page,entry:Entry,initial=''){
  if(entry==='source')return edit(page);
  if(entry==='summary'){
    await page.goto('/doc/test01/note');await page.getByRole('button',{name:'编辑阅读笔记'}).click();
  }else{
    await page.goto('/note-new');await page.getByLabel('标题（可选）').fill('往返测试');
  }
  const input=page.getByRole('textbox',{name:entry==='summary'?'阅读笔记正文':'正文',exact:true});
  await expect(input).toHaveAttribute('contenteditable','true');
  if(entry==='new'&&initial){
    await page.getByRole('button',{name:'源码',exact:true}).click();await input.fill(initial);
    await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input).toHaveAttribute('contenteditable','true');
  }
  return input;
}
async function finishEntry(page:Page,entry:Entry){
  if(entry==='summary'){
    await page.getByRole('region',{name:'编辑阅读笔记'}).getByRole('button',{name:'完成',exact:true}).click();await expect(page.getByRole('region',{name:'编辑阅读笔记'})).not.toBeVisible();
  }else{
    await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  }
}

for(const entry of ['new','source','summary'] as const){
  test(`${entry}: table paste rejects hard breaks before autosave, mode changes and reopening`,async({page})=>{
    const source='| Header |\n| --- |\n| alpha |',state=await fixture(page,source,source);
    const input=await openEntry(page,entry,source);
    const saved=()=>entry==='summary'?state.summary:state.body;
    if(entry==='new')await expect.poll(()=>state.writes.length).toBeGreaterThan(0);
    const writes=state.writes.length;
    await input.locator('td').evaluate(cell=>{
      (cell.closest('[contenteditable]') as HTMLElement).focus();
      const range=document.createRange();range.selectNodeContents(cell);range.collapse(false);
      const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);
    });
    await input.evaluate(element=>{
      const data=new DataTransfer();data.setData('text/plain','first  \nsecond');
      element.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    });
    await expect(page.getByRole('status')).toContainText('表格单元格不支持硬换行');
    await expect(input.locator('td')).toHaveText('alpha');await expect(input.locator('td br[data-type=hardbreak]')).toHaveCount(0);
    // A rejected paste must not leave a delayed autosave or enter the undo history.
    await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(input.locator('td')).toHaveText('alpha');
    await page.waitForTimeout(1200);expect(state.writes).toHaveLength(writes);expect(saved()).toBe(source);
    for(let round=0;round<3;round++){
      await page.getByRole('button',{name:'源码',exact:true}).click();await expect(input).toHaveValue(source);
      await page.getByRole('button',{name:entry==='summary'?'预览阅读笔记':'预览',exact:true}).click();await expect(page.locator('.editor-preview td')).toHaveText('alpha');
      await expect(page.locator('.editor-preview td br')).toHaveCount(0);
      await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input.locator('td')).toHaveText('alpha');
    }
    await finishEntry(page,entry);expect(saved()).toBe(source);
    await openEntry(page,entry==='new'?'source':entry);await expect(input.locator('td')).toHaveText('alpha');
    expect(state.writes).toHaveLength(writes);expect(state.errors).toEqual([]);
  });
  for(const checked of [false,true])test(`${entry}: empty task checked=${checked} survives autosave, preview, clearing and reopening`,async({page})=>{
    const state=await fixture(page,'','');let input=await openEntry(page,entry);
    const saved=()=>entry==='summary'?state.summary:state.body;
    await page.getByRole('button',{name:'任务列表',exact:true}).click();
    await input.getByRole('checkbox',{name:'完成任务'}).setChecked(checked);
    await expect.poll(saved).toMatch(checked?/\[x\]/:/\[ \]/);
    const empty=saved();
    for(let round=0;round<3;round++){
      await page.getByRole('button',{name:'源码',exact:true}).click();await expect(input).toHaveValue(empty);
      await page.getByRole('button',{name:entry==='summary'?'预览阅读笔记':'预览',exact:true}).click();
      await expect(page.locator('.editor-preview input[type=checkbox]')).toBeChecked({checked});
      await expect(page.locator('.editor-preview li')).toHaveText('');
      await page.getByRole('button',{name:'可视',exact:true}).click();
      await expect(input.getByRole('checkbox',{name:'完成任务'})).toBeChecked({checked});await expect(input).toHaveText('');
    }
    await finishEntry(page,entry);input=await openEntry(page,entry==='new'?'source':entry);
    await expect(input.getByRole('checkbox',{name:'完成任务'})).toBeChecked({checked});
    // Clear a nonempty task and close immediately, then exercise history on its restored empty state.
    const paragraph=input.locator('.editor-task p');await paragraph.fill('待办');
    await expect(input).toContainText('待办');
    // Deliver selectionchange before the immediate delete, as a user selection would.
    await paragraph.evaluate(element=>{
      (element.closest('[contenteditable]') as HTMLElement).focus();
      const range=document.createRange();range.selectNodeContents(element);
      const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.keyboard.press('Backspace');
    await finishEntry(page,entry);expect(saved()).toBe(empty);
    input=await openEntry(page,entry==='new'?'source':entry);
    await expect(input.getByRole('checkbox',{name:'完成任务'})).toBeChecked({checked});await expect(input).toHaveText('');
    await input.locator('.editor-task p').fill('再次编辑');
    await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(input).toHaveText('');
    await page.getByRole('button',{name:'重做',exact:true}).click();await expect(input).toContainText('再次编辑');
    await finishEntry(page,entry);expect(saved()).toContain('再次编辑');expect(state.errors).toEqual([]);
    if(entry==='new')expect(state.writes.filter(write=>write.path==='/api/notes')).toHaveLength(1);
  });
}

test('opening, focusing, switching modes and finishing does not save untouched bytes',async({page})=>{
  const state=await fixture(page,'* 条目\n\n\n原文  \n末尾');const input=await edit(page);
  await input.click();await page.getByRole('button',{name:'源码',exact:true}).click();
  await expect(page.getByLabel('正文',{exact:true})).toHaveValue(state.body);
  await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input).toHaveAttribute('contenteditable','true');
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.writes).toHaveLength(0);expect(state.errors).toEqual([]);
});
test('repeated visual mounts keep one editor and do not rewrite untouched content',async({page})=>{
  const source='* 条目\n\n\n保留正文  \n末行',state=await fixture(page,source);const input=await edit(page);
  for(let i=0;i<3;i++){
    await page.getByRole('button',{name:'源码',exact:true}).click();await expect(page.getByLabel('正文',{exact:true})).toHaveValue(source);
    await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input).toHaveAttribute('contenteditable','true');
    await expect(page.locator('.ProseMirror')).toHaveCount(1);
  }
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.writes).toHaveLength(0);expect(state.errors).toEqual([]);
});
test('browser paste events preserve Markdown and reject image files',async({page})=>{
  const state=await fixture(page,'');const input=await edit(page);await input.focus();
  await input.evaluate(element=>{
    const data=new DataTransfer();data.setData('text/plain','**粗体**\n\n[链接](<中文 文件.md>)');
    element.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  });
  await expect(input.locator('strong')).toHaveText('粗体');await expect(input.locator('a')).toHaveAttribute('data-original-href','中文 文件.md');
  await input.evaluate(element=>{
    const data=new DataTransfer();data.items.add(new File(['image'],'image.png',{type:'image/png'}));
    element.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  });
  await expect(page.getByRole('status')).toContainText('暂不支持粘贴图片文件');await expect(input.locator('img')).toHaveCount(0);
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.body).toContain('**粗体**');expect(state.body).toContain('](<中文 文件.md>)');expect(state.body).not.toContain('blob:');expect(state.errors).toEqual([]);
});
test('visual, source and preview show the same body without injecting the note title',async({page})=>{
  const state=await fixture(page,'# 正文中的标题\n\n**保留这段正文**');const input=await edit(page);
  await expect(input.locator('h1')).toHaveText('正文中的标题');
  await page.getByRole('button',{name:'预览',exact:true}).click();
  await expect(page.locator('.editor-preview h1')).toHaveCount(1);
  await expect(page.locator('.editor-preview h1')).toHaveText('正文中的标题');
  await expect(page.locator('.editor-preview strong')).toHaveText('保留这段正文');
  await page.getByRole('button',{name:'源码',exact:true}).click();
  await expect(page.getByLabel('正文',{exact:true})).toHaveValue(state.body);
  await page.getByRole('button',{name:'可视',exact:true}).click();
  await expect(input).toHaveAttribute('contenteditable','true');await input.click();await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('即时末字');await page.getByRole('button',{name:'预览',exact:true}).click();
  await expect(page.locator('.editor-preview')).toContainText('即时末字');
  expect(state.errors).toEqual([]);
});
test('an empty body stays empty when previewing a note with a title',async({page})=>{
  const state=await fixture(page,'');const input=await edit(page);
  await expect(input).toHaveText('');
  await page.getByRole('button',{name:'预览',exact:true}).click();
  await expect(page.locator('.editor-preview h1')).toHaveCount(0);
  await expect(page.locator('.editor-preview')).not.toContainText('测试笔记');
  await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input).toHaveText('');
  expect(state.writes).toHaveLength(0);expect(state.errors).toEqual([]);
});
test('Chinese composition, immediate finish and undo survive value feedback',async({page})=>{
  const state=await fixture(page);const input=await edit(page);await input.click();await page.keyboard.press('ControlOrMeta+End');
  const session=await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition',{text:'zhongwen',selectionStart:8,selectionEnd:8});
  await session.send('Input.insertText',{text:'中文末字'});
  await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(input).not.toContainText('中文末字');
  await page.getByRole('button',{name:'重做',exact:true}).click();await expect(input).toContainText('中文末字');
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.body).toContain('原始正文中文末字');expect(state.errors).toEqual([]);
});
test('new note is created once and opens its saved source',async({page})=>{
  const state=await fixture(page);await page.goto('/note-new');
  await page.getByLabel('标题（可选）').fill('初版测试');
  const input=page.getByRole('textbox',{name:'正文',exact:true});await expect(input).toHaveAttribute('contenteditable','true');
  await input.fill('新建中文笔记');await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page).toHaveURL(sourceURL);expect(state.writes.filter(write=>write.path==='/api/notes')).toHaveLength(1);expect(state.body).toContain('新建中文笔记');expect(state.errors).toEqual([]);
});

test('Ctrl+Enter saves the focused code language before closing the full-page summary; Escape saves and closes floating window',async({page})=>{
  const state=await fixture(page,'正文','```js\nx\n```');state.delay=200;
  await page.goto('/doc/test01/note');await page.getByRole('button',{name:'编辑阅读笔记'}).click();
  const dialog=page.getByRole('region',{name:'编辑阅读笔记'}),language=dialog.getByRole('textbox',{name:'代码语言'});
  await language.fill('python');await expect(language).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(dialog).not.toBeVisible();expect(state.summary).toContain('```python\nx');
  await page.getByRole('button',{name:'编辑阅读笔记'}).click();await expect(language).toHaveValue('python');expect(state.errors).toEqual([]);
});

test('conflict retains visual draft and switches to source without another write',async({page})=>{
  const state=await fixture(page);state.conflict=true;const input=await edit(page);await input.fill('尚未保存的草稿');
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page.getByRole('alert')).toContainText('内容已被修改');
  await page.getByRole('button',{name:'源码',exact:true}).click();await expect(page.getByLabel('正文',{exact:true})).toHaveValue(/尚未保存的草稿/);
  expect(state.writes).toHaveLength(1);expect(state.body).toBe('原始正文');expect(state.errors).toEqual([]);
});
test('edits made during a pending save are flushed before finishing',async({page})=>{
  const state=await fixture(page);state.delay=400;const input=await edit(page);
  await input.fill('第一版');await expect.poll(()=>state.writes.length).toBe(1);
  await input.fill('保存期间继续输入的末字');await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page).toHaveURL(sourceURL);expect(state.body).toContain('保存期间继续输入的末字');expect(state.writes).toHaveLength(2);expect(state.errors).toEqual([]);
});
test('Markdown shortcuts create headings, math and code blocks',async({page})=>{
  const state=await fixture(page,'');const input=await edit(page);await input.click();
  await page.keyboard.type('# ');await page.keyboard.insertText('标题');await expect(input.locator('h1')).toHaveText('标题');
  await page.keyboard.press('Enter');await page.keyboard.type('$x^2$');await expect(input.locator('.editor-math.inline')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');await page.keyboard.type('$$x=y$$');await expect(input.locator('.editor-math.block')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');await page.keyboard.press('ControlOrMeta+End');await page.keyboard.type('```js ');await expect(input.locator('.editor-code')).toHaveCount(1);
  expect(state.errors).toEqual([]);
});
test('Backspace removes a lone empty code block and leaves the editor writable',async({page})=>{
  const state=await fixture(page,'```\n```');const input=await edit(page);
  await input.locator('.editor-code pre').click();await page.keyboard.press('Backspace');
  await expect(input.locator('.editor-code')).toHaveCount(0);
  await page.keyboard.insertText('继续写正文');await expect(input).toContainText('继续写正文');
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.body.trim()).toBe('继续写正文');expect(state.errors).toEqual([]);
});
test('clearing the first code block and pressing Backspace keeps the following paragraph',async({page})=>{
  const state=await fixture(page,'```js\n示例\n```\n\n后文');const input=await edit(page);
  await input.locator('.editor-code pre').click({clickCount:3});
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('示例');await page.keyboard.press('Backspace');
  await expect(input.locator('.editor-code code')).toHaveText('');
  await page.keyboard.press('Backspace');await expect(input.locator('.editor-code')).toHaveCount(0);
  await expect(input).toContainText('后文');expect(state.errors).toEqual([]);
});
test('erasing the last code character syncs the empty block before Backspace removes it',async({page})=>{
  const state=await fixture(page,'```\ns\n```');const input=await edit(page);
  // Wait for the native caret change before deleting at its new position.
  await Promise.all([page.evaluate(()=>new Promise<void>(resolve=>{
    document.addEventListener('selectionchange',function changed(){
      const selection=getSelection();
      if(selection?.isCollapsed&&selection.anchorNode?.textContent==='s'&&selection.anchorOffset===1){
        document.removeEventListener('selectionchange',changed);resolve();
      }
    });
  })),input.locator('.editor-code pre').click()]);
  await page.keyboard.press('Backspace');await expect(input.locator('.editor-code code')).toHaveText('');
  await expect.poll(()=>state.body.trim()).toBe('```\n```');
  await page.keyboard.press('Backspace');await expect(input.locator('.editor-code')).toHaveCount(0);
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.body.trim()).toBe('');await edit(page);await expect(input.locator('.editor-code')).toHaveCount(0);
  expect(state.errors).toEqual([]);
});
for(const content of ['s','123','one\ntwo','中文'])test(`typing and erasing a new code block leaves it removable: ${JSON.stringify(content)}`,async({page})=>{
  const state=await fixture(page,'');const input=await edit(page);await input.click();
  await page.getByLabel('更多格式',{exact:true}).click();await page.getByRole('button',{name:'代码块',exact:true}).click();
  if(content==='中文'){
    const session=await page.context().newCDPSession(page);
    await session.send('Input.imeSetComposition',{text:'zhongwen',selectionStart:8,selectionEnd:8});
    await session.send('Input.insertText',{text:content});
  }else await page.keyboard.type(content);
  await expect(input.locator('.editor-code code')).toHaveText(content);
  for(let i=0;i<content.length;i++)await page.keyboard.press('Backspace');
  await expect(input.locator('.editor-code code')).toHaveText('');
  await page.keyboard.press('Backspace');await expect(input.locator('.editor-code')).toHaveCount(0);
  await page.keyboard.insertText('继续写正文');await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page).toHaveURL(sourceURL);expect(state.body.trim()).toBe('继续写正文');expect(state.errors).toEqual([]);
});
test('Backspace after toolbar insertion removes the code block',async({page})=>{
  await fixture(page,'');const input=await edit(page);await input.click();
  await page.getByLabel('更多格式',{exact:true}).click();await page.getByRole('button',{name:'代码块',exact:true}).click();
  await expect(input.locator('.editor-code')).toHaveCount(1);
  await page.keyboard.press('Backspace');await expect(input.locator('.editor-code')).toHaveCount(0);
});
test('Enter in the code language field stays in the editor',async({page})=>{
  const state=await fixture(page,'```\nx\n```');await edit(page);
  await page.getByRole('textbox',{name:'代码语言'}).fill('python');await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/doc/test01/edit');
  await expect(page.getByRole('textbox',{name:'代码语言'})).toHaveValue('python');
  await expect.poll(()=>state.body).toContain('```python');expect(state.errors).toEqual([]);
});
for(const source of ['> 示例','- 示例','- [ ] 示例'])test(`clearing a text block keeps source synchronized: ${source}`,async({page})=>{
  const state=await fixture(page,source);const input=await edit(page);
  await input.locator('p').click({clickCount:3});await page.keyboard.press('Backspace');
  await expect(input).not.toContainText('示例');await page.keyboard.press('Backspace');
  await page.keyboard.insertText('新的正文');await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.body).toContain('新的正文');expect(state.body).not.toContain('示例');expect(state.errors).toEqual([]);
});
test('a table cell remains consistent after pressing Enter',async({page})=>{
  const state=await fixture(page,'| 表头 |\n| --- |\n| 内容 |');const input=await edit(page);
  await input.locator('td p').click();await page.keyboard.press('Enter');await page.keyboard.insertText('后续');
  await page.getByRole('button',{name:'预览',exact:true}).click();await expect(page.locator('.editor-preview')).toContainText('后续');
  await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input).toContainText('后续');expect(state.errors).toEqual([]);
});
test('changing the language of a Mermaid preview restores the code editor',async({page})=>{
  const state=await fixture(page,'```mermaid\nflowchart LR\n A-->B\n```');const input=await edit(page);
  await expect(page.locator('.editor-diagram svg')).toBeVisible();await expect(input.locator('.editor-diagram svg')).toBeVisible();
  await page.getByRole('textbox',{name:'代码语言'}).fill('text');await page.keyboard.press('Enter');
  await expect(input.locator('.editor-code pre')).toBeVisible();await expect(input.locator('.editor-code pre')).toContainText('A-->B');
  await expect(page.getByRole('button',{name:'编辑图表'})).toHaveCount(0);expect(state.errors).toEqual([]);
});
test('task formatting preserves selected text and an empty task remains writable',async({page})=>{
  const state=await fixture(page,'**需要保留**');const input=await edit(page);
  await input.locator('p').click({clickCount:3});await page.getByRole('button',{name:'任务列表',exact:true}).click();
  await expect(input.locator('.editor-task strong')).toHaveText('需要保留');
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('需要保留');await page.keyboard.press('Backspace');
  await expect(input).not.toContainText('需要保留');await page.keyboard.insertText('新的任务');
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.body).toContain('- [ ] **新的任务**');expect(state.errors).toEqual([]);
});

test('the paragraph style menu can turn a heading back into body text',async({page})=>{
  await fixture(page,'正文');const input=await edit(page);await input.locator('p').click();
  const menu=page.getByRole('combobox',{name:'段落格式'});await menu.selectOption('heading-2');await expect(input.locator('h2')).toHaveText('正文');
  await expect(menu).toHaveValue('heading-2');await menu.selectOption('heading-0');
  await expect(menu).toHaveValue('heading-0');
  await expect(input.locator('h2')).toHaveCount(0);await expect(input.locator('p')).toHaveText('正文');
});

test('the delete button removes its own code block and undo restores the latest language',async({page})=>{
  const state=await fixture(page,'前文\n\n```js\n保留代码\n```\n\n中间段落\n\n```js\n删除代码\n```\n\n后文');const input=await edit(page);
  await page.getByRole('textbox',{name:'代码语言'}).nth(1).fill('ts');
  await page.getByRole('button',{name:'删除代码块'}).nth(1).click();
  await expect(input.locator('.editor-code')).toHaveCount(1);await expect(input.locator('.editor-code code')).toHaveText('保留代码');
  await expect(input).toContainText('前文');await expect(input).toContainText('中间段落');await expect(input).toContainText('后文');
  await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(input.locator('.editor-code')).toHaveCount(2);
  await expect(page.getByRole('textbox',{name:'代码语言'}).nth(1)).toHaveValue('ts');
  await page.getByRole('button',{name:'重做',exact:true}).click();await expect(input.locator('.editor-code')).toHaveCount(1);
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  expect(state.body).toContain('保留代码');expect(state.body).not.toContain('删除代码');expect(state.errors).toEqual([]);
});
test('deleting the last code block autosaves an empty existing note and stays deleted after reopening',async({page})=>{
  const state=await fixture(page,'```\n```');const input=await edit(page);
  await page.getByRole('button',{name:'删除代码块'}).click();await expect(input.locator('.editor-code')).toHaveCount(0);
  await expect.poll(()=>state.writes.length).toBe(1);expect(state.body.trim()).toBe('');
  await page.getByRole('button',{name:'完成',exact:true}).click();await expect(page).toHaveURL(sourceURL);
  await edit(page);await expect(input.locator('.editor-code')).toHaveCount(0);expect(state.writes).toHaveLength(1);expect(state.errors).toEqual([]);
});
test('deleting the only code block in a summary persists when closing immediately',async({page})=>{
  const state=await fixture(page,'正文','```js\n示例\n```');await page.goto('/doc/test01/note');await page.getByRole('button',{name:'编辑阅读笔记'}).click();
  const dialog=page.getByRole('region',{name:'编辑阅读笔记'});
  await dialog.getByRole('button',{name:'删除代码块'}).click();await page.keyboard.press('ControlOrMeta+Enter');
  await expect(dialog).not.toBeVisible();expect(state.summary.trim()).toBe('');
  await page.getByRole('button',{name:'编辑阅读笔记'}).click();await expect(dialog.locator('.visual-editor')).toHaveText('');
  expect(state.errors).toEqual([]);
});
test('unsupported math starts in source; code containing brackets stays visual',async({page})=>{
  const state=await fixture(page,'正文 \\(x^2\\)');await page.goto('/doc/test01/edit');
  await expect(page.getByRole('button',{name:'源码',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByLabel('正文',{exact:true})).toHaveValue(state.body);await expect(page.getByRole('status')).toContainText('括号公式');expect(state.writes).toHaveLength(0);
});
test('formulas, task checkbox, code, Mermaid and image references render locally',async({page})=>{
  const state=await fixture(page,'> [!note]- 证明\n>\n> $$x^2$$\n\n- [ ] 待办\n\n```latex\nx^2\n```\n\n```mermaid\nflowchart LR\n A-->B\n```');
  const external:string[]=[];await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,route=>{external.push(route.request().url());return route.abort();});
  await edit(page);await expect(page.locator('.katex-display')).toHaveCount(1);
  await page.getByRole('checkbox',{name:'完成任务'}).check();await expect(page.locator('.editor-diagram svg')).toBeVisible();await expect(page.locator('.editor-diagram svg')).toBeVisible();
  await page.getByRole('button',{name:'源码',exact:true}).click();const text=await page.getByLabel('正文',{exact:true}).inputValue();
  expect(text).toContain('- [x] 待办');expect(text).toContain('> $$x^2$$');expect(text).toContain('```latex');expect(text).toContain('```mermaid');expect(external).toEqual([]);expect(state.errors).toEqual([]);
});
test('long documents remain editable and report production timings',async({page})=>{
  test.setTimeout(60000);
  for(const size of [20000,200000]){
    const block='这是一段用于测量输入响应的中文正文，包含一些标点和英文 token。\n\n';
    const text=block.repeat(Math.floor(size/block.length));
    await page.goto('/');await page.evaluate(()=>localStorage.removeItem('wiki.editorMode'));
    await page.unrouteAll();const state=await fixture(page,size===20000?text:'短笔记',size===200000?text:'原始总结');
    await page.goto('/');
    const start=Date.now();
    let input;
    if(size===20000)input=await edit(page);
    else{await page.goto('/doc/test01/note');await page.getByRole('button',{name:'编辑阅读笔记'}).click();input=page.getByRole('textbox',{name:'阅读笔记正文'});await expect(input).toHaveAttribute('contenteditable','true');}
    const load=Date.now()-start;
    await input.focus();await page.keyboard.press('ControlOrMeta+End');
    const typing=Date.now();for(let i=0;i<10;i++)await page.keyboard.insertText('字');const inputMs=(Date.now()-typing)/10;
    const switching=Date.now();await page.getByRole('button',{name:'源码',exact:true}).click();const source=page.getByRole('textbox',{name:size===20000?'正文':'阅读笔记正文',exact:true});await expect(source).toHaveValue(/字{10}/);const switchMs=Date.now()-switching;
    console.log(JSON.stringify({characters:text.length,loadMs:load,inputMs,switchMs}));expect(state.errors).toEqual([]);
  }
});
test('light, dark and narrow layouts keep controls and content usable',async({page},info)=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await fixture(page,'## 可视编辑\n\n在这里直接编辑 **Markdown**，也可以随时切回源码。\n\n- [ ] 检查笔记\n- [x] 保留原文\n\n$$E=mc^2$$\n\n| 项目 | 状态 |\n| --- | --- |\n| 自动保存 | 已接通 |');
  await page.setViewportSize({width:1280,height:960});await edit(page);
  await page.emulateMedia({colorScheme:'light'});await page.screenshot({path:info.outputPath('editor-light.png'),fullPage:true});
  await page.emulateMedia({colorScheme:'dark'});await page.screenshot({path:info.outputPath('editor-dark.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:info.outputPath('editor-mobile.png'),fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

for(const entry of ['source','summary'] as const)test(`${entry}: paired dollars allow live TeX typing and save before closing`,async({page})=>{
  const state=await fixture(page,'','');let input=await openEntry(page,entry);
  await input.click();await page.keyboard.type('$$');await page.keyboard.press('ArrowLeft');await page.keyboard.type('a\\times b');
  await expect(page.getByRole('textbox',{name:'原地编辑 Markdown'})).toHaveValue('$a\\times b$');
  await expect(input.locator('.editor-math-live .katex')).toBeVisible();
  await expect(input.locator('.editor-math:visible')).toHaveCount(0);
  await expect.poll(()=>entry==='summary'?state.summary.trim():state.body.trim()).toBe('$a\\times b$');
  // Close while the caret is still inside the formula, without a final dollar keystroke.
  await finishEntry(page,entry);input=await openEntry(page,entry);
  await expect(input.locator('.math-preview .katex')).toHaveCount(1);
  await page.getByRole('button',{name:'源码',exact:true}).click();await expect(input).toHaveValue(/\$a\\times b\$/);
  await page.getByRole('button',{name:entry==='summary'?'预览阅读笔记':'预览',exact:true}).click();await expect(page.locator('.editor-preview .katex')).toHaveCount(1);
  expect(state.errors).toEqual([]);
});

for(const entry of ['source','summary'] as const)test(`${entry}: manual escapes and incomplete Markdown survive autosave and three reopenings`,async({page})=>{
  const state=await fixture(page,'','');let input=await openEntry(page,entry);
  const text=String.raw`\*literal\* \$x\$ \[label\] a*b $`;
  await input.click();await page.keyboard.type(text);
  const saved=()=>entry==='summary'?state.summary:state.body;
  await expect.poll(()=>saved().trim()).toBe(text);
  await expect(input.locator('em,strong,.editor-math')).toHaveCount(0);
  for(let round=0;round<3;round++){
    await page.getByRole('button',{name:'源码',exact:true}).click();await expect(input).toHaveValue(new RegExp('literal'));
    expect(await input.inputValue()).toBe(saved());expect(saved().trim()).toBe(text);
    await page.getByRole('button',{name:entry==='summary'?'预览阅读笔记':'预览',exact:true}).click();
    await expect(page.locator('.editor-preview em,.editor-preview strong,.editor-preview .katex')).toHaveCount(0);
    await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input).toHaveAttribute('contenteditable','true');
  }
  await finishEntry(page,entry);input=await openEntry(page,entry);await expect(input).toContainText(text);
  expect(saved().trim()).toBe(text);expect(state.errors).toEqual([]);
});

test('complete typed Markdown renders without adding escapes, including pairs filled from the middle',async({page})=>{
  const state=await fixture(page,'','');const input=await openEntry(page,'summary');
  await input.click();await page.keyboard.type('**bold**');await expect(input.locator('strong')).toHaveText('bold');
  await page.keyboard.press('Enter');await page.keyboard.type('[label](https://example.com)');await expect(input.locator('a')).toHaveText('label');
  await page.keyboard.press('Enter');await page.keyboard.type('****');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await page.keyboard.type('middle');
  await page.getByRole('button',{name:'源码',exact:true}).click();
  await expect(input).toHaveValue(/\*\*middle\*\*/);expect(await input.inputValue()).not.toContain('\\');
  await page.getByRole('button',{name:'可视',exact:true}).click();await expect(input.locator('strong')).toHaveText(['bold','middle']);
  await finishEntry(page,'summary');expect(state.summary).not.toContain('\\');expect(state.errors).toEqual([]);
});

for(const entry of ['source','summary'] as const)test(`${entry}: all inline syntax edits and renders at its own position`,async({page},info)=>{
  const source='**粗体** 和 *斜体*，~~删除~~，`代码`，[链接](one.md)，![图](test.svg)，$x^2$\n\n$$\nx+y\n$$\n\n后文';
  const state=await fixture(page,source,source);
  await page.route('**/test.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="50" height="30"><rect width="50" height="30" fill="green"/></svg>'}));
  const input=await openEntry(page,entry),field=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  for(const [selector,oldValue,value] of [
    ['strong','**粗体**','**新粗体**'],['em','*斜体*','*新斜体*'],['del','~~删除~~','~~新删除~~'],['p>code','`代码`','`新代码`'],
    ['a','[链接](one.md)','[新链接](two.md)'],['img','![图](test.svg)','![新图](test.svg)'],
    ['.editor-math.inline .math-preview','$x^2$','$\\alpha$'],['.editor-math.block .math-preview','$$\nx+y\n$$','$$\nx-y\n$$'],
  ]){
    await input.locator(selector).first().click();await expect(field).toHaveValue(oldValue);
    await expect(page.locator('.editor-math-live')).toHaveCount(selector.includes('editor-math')?1:0);
    await field.fill(value);await expect(field).toBeFocused();
    await input.getByText('后文',{exact:true}).click();await expect(field).toHaveCount(0);
  }
  await input.locator('.editor-math.inline .math-preview').click();
  await page.screenshot({path:info.outputPath('in-place.png'),fullPage:true});
  await finishEntry(page,entry);const saved=entry==='summary'?state.summary:state.body;
  expect(saved).toContain('$\\alpha$');expect(saved).toContain('[新链接](two.md)');expect(saved).toContain('$$\nx-y\n$$');
  await openEntry(page,entry);await expect(input.locator('strong')).toHaveText('新粗体');await expect(input.locator('.katex')).toHaveCount(2);expect(state.errors).toEqual([]);
});

test('in-place editing keeps incomplete source, undo history, and the latest input during delayed saves',async({page})=>{
  const state=await fixture(page,'$x$');state.delay=200;const input=await edit(page);
  await input.locator('.math-preview').click();const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  await field.fill('$\\');await expect(field).toBeFocused();await expect.poll(()=>state.writes.length).toBe(1);
  await field.fill('$\\beta$');await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page).toHaveURL(sourceURL);expect(state.body).toContain('$\\beta$');
  await edit(page);await input.locator('.math-preview').click();await field.fill('$y$');await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);await page.getByRole('button',{name:'撤销',exact:true}).click();await page.getByRole('button',{name:'源码',exact:true}).click();
  await expect(input).toHaveValue(/\$\\beta\$/);expect(state.errors).toEqual([]);
});

test('an invalid in-place image stays editable until corrected and can then close the summary',async({page})=>{
  const state=await fixture(page,'','');await openEntry(page,'summary');
  const dialog=page.getByRole('region',{name:'编辑阅读笔记'});await dialog.getByRole('button',{name:'图片',exact:true}).click();
  const field=dialog.getByRole('textbox',{name:'原地编辑 Markdown'});await field.fill('![图](blob:temporary)');
  await dialog.getByRole('button',{name:'完成',exact:true}).click();await expect(dialog).toBeVisible();await expect(field).toHaveValue('![图](blob:temporary)');
  await expect(dialog.getByRole('alert')).toContainText('持久');expect(state.writes).toHaveLength(0);
  await field.fill('![图](test.svg)');await dialog.getByRole('button',{name:'完成',exact:true}).click();await expect(dialog).not.toBeVisible();
  expect(state.summary).toContain('![图](test.svg)');expect(state.errors).toEqual([]);
});
test('Mermaid renders by default and edits its fenced source in place',async({page})=>{
  const source='```mermaid\nflowchart LR\n A-->B\n```\n\n后文';const state=await fixture(page,source);const input=await edit(page);
  await expect(input.locator('.editor-diagram svg')).toBeVisible();await input.locator('.editor-diagram').click();
  const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});await expect(field).toHaveValue(/```mermaid/);
  await field.fill('```mermaid\nflowchart LR\n A-->C\n```');await input.getByText('后文',{exact:true}).click();
  await expect(input.locator('.editor-diagram svg')).toBeVisible();await expect(input.locator('.editor-diagram')).toContainText('C');
  await page.getByRole('button',{name:'完成',exact:true}).click();expect(state.body).toContain('A-->C');expect(state.errors).toEqual([]);
});
test('in-place links preserve nested formatting and do not absorb adjacent destinations',async({page})=>{
  const state=await fixture(page,'[a **b** c](one.md)[second](two.md)\n\n后文');const input=await edit(page);
  await input.locator('strong a').click();const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  await expect(field).toHaveValue('[a **b** c](one.md)');await field.fill('[a **b** c](new.md)');await input.getByText('后文',{exact:true}).click();
  await expect(input.getByRole('link',{name:'second',exact:true})).toHaveAttribute('data-original-href','two.md');
  await expect(input.locator('strong')).toHaveText('b');await page.getByRole('button',{name:'完成',exact:true}).click();
  expect(state.body).toContain('[a **b** c](new.md)[second](two.md)');expect(state.errors).toEqual([]);
});
test('keyboard navigation enters a formula in place and undo restores its source',async({page})=>{
  const state=await fixture(page,'$x$');const input=await edit(page);await input.focus();await page.keyboard.press('ControlOrMeta+Home');await page.keyboard.press('ArrowRight');
  const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});await expect(field).toHaveValue('$x$');
  await field.fill('$y$');await page.keyboard.press('ControlOrMeta+z');await expect(field).toHaveCount(0);
  await page.getByRole('button',{name:'源码',exact:true}).click();await expect(input).toHaveValue('$x$');expect(state.errors).toEqual([]);
});
test('padded inline formulas stay visual through in-place editing, preview and reopening',async({page})=>{
  const source='$12131\\times 1223 $',state=await fixture(page,'',source);
  let input=await openEntry(page,'summary');await expect(input.locator('.katex')).toHaveCount(1);
  expect(state.writes).toHaveLength(0);await input.locator('.math-preview').click();
  const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});await expect(field).toHaveValue(source);
  await expect(page.locator('.editor-math-live .katex')).toBeVisible();
  await field.fill('$ 12131\\times 1224 $');
  await expect(page.locator('.editor-math-live annotation')).toHaveText(' 12131\\times 1224 ');
  await expect(field).toBeVisible();await page.getByRole('button',{name:'预览阅读笔记',exact:true}).click();
  await expect(page.locator('.editor-preview .katex')).toHaveCount(1);await finishEntry(page,'summary');
  expect(state.summary.trim()).toBe('$ 12131\\times 1224 $');input=await openEntry(page,'summary');
  await expect(input).toHaveAttribute('contenteditable','true');await expect(input.locator('.katex')).toHaveCount(1);expect(state.errors).toEqual([]);
});

for(const entry of ['source','summary'] as const)test(`${entry}: dollars then Enter opens TeX with live block preview`,async({page})=>{
  const state=await fixture(page,'','');let input=await openEntry(page,entry);
  await input.click();await page.keyboard.type('$$');await page.keyboard.press('Enter');
  const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  await expect(field).toBeFocused();await expect(field).toHaveValue('');
  await page.keyboard.type('a\\times b');
  await expect(field).toHaveValue('a\\times b');
  await expect(page.locator('.editor-math-live .katex-display')).toBeVisible();
  await expect(page.locator('.editor-math-live annotation')).toHaveText('a\\times b');
  await finishEntry(page,entry);
  expect((entry==='summary'?state.summary:state.body).trim()).toBe('$$\na\\times b\n$$');
  input=await openEntry(page,entry);await expect(input.locator('.math-preview .katex-display')).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('switching tabs keeps the formula selection ready for typing',async({page,context})=>{
  await fixture(page,'前文 $xyz$ 后文\n\n下一段');const editor=await edit(page);
  await editor.locator('.editor-math.inline .math-preview').click();
  const field=page.locator('.editor-formula-panel textarea');
  await field.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(2,3));
  const other=await context.newPage();
  await other.bringToFront();
  // Headless browsers may keep every tab active. Exercise the native blur handler in that case.
  if(await page.evaluate(()=>document.hasFocus())){
    await field.evaluate(el=>{
      Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false});
      try{el.dispatchEvent(new FocusEvent('blur'));}finally{Reflect.deleteProperty(document,'hasFocus');}
    });
  }
  await page.bringToFront();
  await expect(field).toBeFocused();
  await page.keyboard.type('Q');
  await expect(field).toHaveValue('$xQz$');
  await editor.getByText('下一段',{exact:true}).click();
  await expect(field).toHaveCount(0);
});

test('inline formula source and preview stay compact while block formulas use stacked panels',async({page})=>{
  await fixture(page,'前文 $x$ 后文\n\n$$\nx+y\n$$');const input=await edit(page);
  await input.locator('.editor-math.inline .math-preview').click();
  const panel=page.locator('.editor-formula-panel'),field=panel.locator('textarea'),preview=panel.locator('.editor-math-live');
  const sourceBox=(await field.boundingBox())!,previewBox=(await preview.boundingBox())!,editorBox=(await input.boundingBox())!;
  expect(previewBox.x).toBeGreaterThan(sourceBox.x);expect(Math.abs(previewBox.y-sourceBox.y)).toBeLessThan(10);
  expect((await panel.boundingBox())!.width).toBeLessThan(editorBox.width/2);
  await page.keyboard.press('Escape');await input.locator('.editor-math.block .math-preview').click();
  expect((await preview.boundingBox())!.y).toBeGreaterThan((await field.boundingBox())!.y+(await field.boundingBox())!.height);
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

for(const entry of ['source','summary'] as const)test(`${entry}: arrows cross inline formula boundaries without Enter`,async({page})=>{
  const original='前$x$后',state=await fixture(page,original,original),input=await openEntry(page,entry);
  const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  await input.focus();await page.keyboard.press('ControlOrMeta+Home');await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');
  await expect(field).toBeFocused();expect(await field.evaluate((el:HTMLTextAreaElement)=>el.selectionStart)).toBe(1);
  await page.keyboard.press('ArrowRight');await expect(field).toBeFocused();
  await page.keyboard.press('ArrowRight');await expect(field).toHaveCount(0);
  await page.keyboard.type('R');
  await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');
  await expect(field).toBeFocused();expect(await field.evaluate((el:HTMLTextAreaElement)=>el.selectionStart)).toBe(2);
  await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await expect(field).toHaveCount(0);
  await page.keyboard.type('L');await finishEntry(page,entry);
  expect((entry==='summary'?state.summary:state.body).trim()).toBe('前L$x$R后');expect(state.errors).toEqual([]);
});
test('typing an existing closing dollar exits the formula without duplicating it',async({page})=>{
  const state=await fixture(page,'$x$后'),input=await edit(page);
  await input.locator('.math-preview').click();const field=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  await expect(field).toBeFocused();await page.keyboard.press('$');await expect(field).toHaveCount(0);
  await page.keyboard.type('y');await page.getByRole('button',{name:'完成',exact:true}).click();
  expect(state.body.trim()).toBe('$x$y后');expect(state.errors).toEqual([]);
});

test('recent reading notes open the full reading view without writing',async({page})=>{
  const state=await fixture(page,'正文','## 我的理解\n\n内容');
  await page.route('**/api/summaries/recent',route=>route.fulfill({json:[{doc_id:'test01',excerpt:state.summary,updated_at:'2026-11-17T00:00:00Z'}]}));
  await page.goto('/annotations');
  await page.getByRole('button',{name:'阅读笔记',exact:true}).click();await page.getByRole('link',{name:/阅读笔记.*测试笔记/}).click();
  await expect(page).toHaveURL('/doc/test01/note');await expect(page.locator('.reader .prose h2')).toHaveText('我的理解');
  await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.toc-slot')).toContainText('我的理解');
  await page.getByRole('link',{name:'知识卡片',exact:true}).click();await expect(page.getByRole('link',{name:'知识卡片',exact:true})).toHaveClass('active');
  expect(state.writes).toHaveLength(0);expect(state.errors).toEqual([]);
});

test('旧阅读参数不切换卡片版本或自动改写地址',async({page})=>{
  await fixture(page);
  for(const query of ['view=source','summary=1']){
    const url='/doc/test01?'+query;
    await page.goto(url);
    await expect(page.locator('.reader .prose')).toContainText('卡片内容');
    await expect(page.getByRole('link',{name:'知识卡片',exact:true})).toHaveAttribute('aria-current','page');
    await expect(page).toHaveURL(url);
  }
});

test('reading note links open directly and edits finish in the reading view',async({page})=>{
  const state=await fixture(page,'正文','原总结');await page.goto('/doc/test01/note');
  await page.getByRole('button',{name:'编辑阅读笔记'}).click();
  const editor=page.getByRole('region',{name:'编辑阅读笔记'});
  await editor.getByRole('button',{name:'源码',exact:true}).click();
  await editor.getByRole('textbox',{name:'阅读笔记正文',exact:true}).fill('修改后的理解');
  await editor.getByRole('button',{name:'完成',exact:true}).click();await expect(editor).not.toBeVisible();
  await expect(page.locator('.reader .prose')).toContainText('修改后的理解');
  await expect(page).toHaveURL('/doc/test01/note');
  expect(state.summary).toBe('修改后的理解');expect(state.errors).toEqual([]);
});

test('summary: inserting a display formula between separated formulas preserves all formulas',async({page})=>{
  const source='前面的公式 $p$。\n\n$$\na=b\n$$\n\n插入位置\n\n后面的说明。\n\n$$\nc=d\n$$';
  const state=await fixture(page,'',source);
  const input=await openEntry(page,'summary');
  await input.locator('p').filter({hasText:'插入位置'}).evaluate(element=>{
    (element.closest('[contenteditable]') as HTMLElement).focus();
    const range=document.createRange();range.selectNodeContents(element);
    const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);
  });
  await page.keyboard.press('Backspace');
  await page.keyboard.type('$$');
  await page.keyboard.press('Enter');
  const formula=page.getByRole('textbox',{name:'原地编辑 Markdown',exact:true});
  await expect(formula).toBeFocused();
  await formula.fill('x+y');
  await page.keyboard.press('Escape');
  await expect(input.locator('.editor-math')).toHaveCount(4);
  await page.getByRole('button',{name:'源码',exact:true}).click();
  await expect(input).toHaveValue(/\$\$\nx\+y\n\$\$/);
  await expect(input).toHaveValue(/\$\$\nc=d\n\$\$/);
  await page.getByRole('button',{name:'预览阅读笔记',exact:true}).click();
  await expect(page.locator('.editor-preview .katex')).toHaveCount(4);
  await page.getByRole('button',{name:'可视',exact:true}).click();
  await finishEntry(page,'summary');
  await openEntry(page,'summary');
  await expect(page.getByRole('textbox',{name:'阅读笔记正文',exact:true}).locator('.editor-math')).toHaveCount(4);
  expect(state.summary).toContain('后面的说明。');expect(state.errors).toEqual([]);
});

test('reading-note view changes keep unsaved edits when leaving is cancelled',async({page})=>{
  const state=await fixture(page);state.conflict=true;
  await openEntry(page,'summary');
  await page.getByRole('button',{name:'源码',exact:true}).click();
  await page.getByRole('textbox',{name:'阅读笔记正文',exact:true}).fill('尚未保存的阅读笔记');
  await expect(page.getByRole('alert')).toContainText('自动保存失败');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('link',{name:'知识卡片',exact:true}).click();
  await expect(page).toHaveURL('/doc/test01/note');
  await expect(page.getByRole('textbox',{name:'阅读笔记正文',exact:true})).toHaveValue('尚未保存的阅读笔记');
  state.conflict=false;
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page.locator('.reader .prose')).toContainText('尚未保存的阅读笔记');
  await page.getByRole('link',{name:'知识卡片',exact:true}).click();
  await expect(page.locator('.reader .prose')).toContainText('卡片内容');
  expect(state.summary).toBe('尚未保存的阅读笔记');expect(state.errors).toEqual([]);
});

test('新建笔记仅恢复当前草稿的滚动位置',async({page})=>{
  const body=Array.from({length:100},(_,i)=>'草稿段落 '+i).join('\n\n');
  const state=await fixture(page);
  await page.goto('/note-new');
  await page.getByLabel('标题（可选）').waitFor();
  await page.evaluate(content=>{
    const draft={title:'长草稿',content,collections:[]};
    sessionStorage.setItem('wiki.noteDraft',JSON.stringify({...draft,draftId:crypto.randomUUID(),saved:draft}));
  },body);
  await page.reload();
  const bold=page.getByRole('button',{name:'粗体',exact:true});
  await expect(bold).toBeEnabled();
  const canvas=page.locator('.editor-scroll-body');
  const pageTop=()=>canvas.evaluate(el=>el.scrollTop);
  await canvas.evaluate(el=>new Promise<void>(resolve=>{
    el.addEventListener('scroll',()=>resolve(),{once:true});
    el.scrollTop=800;
  }));
  await expect.poll(pageTop).toBe(800);
  await page.reload();
  await expect(bold).toBeEnabled();
  await expect.poll(pageTop).toBe(800);
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page).toHaveURL(/\/library/);
  await page.goto('/note-new');
  await expect(bold).toBeEnabled();
  await expect(page.getByLabel('标题（可选）')).toHaveValue('');
  await expect.poll(pageTop).toBe(0);
  expect(state.writes).toHaveLength(0);
});

test('阅读笔记整页和浮窗分别恢复自己的滚动位置',async({page})=>{
  const body=Array.from({length:100},(_,i)=>'阅读笔记段落 '+i).join('\n\n');
  const state=await fixture(page,'快照正文',body);
  await page.route('**/api/library',route=>route.fulfill({json:{
    root:'/fixture',
    documents:[{doc_id:'test01',title:'外部资料',doc_type:'external_resource',source:'https://example.com',topics:[],related_to:[],ingested_at:'2026-11-15'}],
    topics:[],cards:{},summaries:{},
    snapshots:{test01:{path:'source/external/test/source.md',fetched_at:'2026-11-15'}},
  }}));
  await page.route('**/source/external/test/source.md',route=>route.fulfill({body:'快照正文',contentType:'text/plain'}));
  await page.goto('/doc/test01/note');
  const reader=page.getByRole('region',{name:'阅读区域'}).locator('.editor-scroll-body');
  const editSummary=page.getByRole('button',{name:'编辑阅读笔记',exact:true});
  const bold=page.getByRole('button',{name:'粗体',exact:true});
  const scroll=(pane:typeof reader,top:number)=>pane.evaluate((element,value)=>new Promise<void>(resolve=>{
    element.addEventListener('scroll',()=>resolve(),{once:true});
    element.scrollTo({top:value,behavior:'instant'});
  }),top);
  await editSummary.click();
  await expect(bold).toBeEnabled();
  await scroll(reader,700);
  await page.getByRole('button',{name:'完成',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await expect(editSummary).toBeVisible();
  await page.getByRole('link',{name:'原文快照',exact:true}).click();
  const trigger=page.getByRole('button',{name:'浮窗编辑阅读笔记'});
  const dialog=page.getByRole('dialog',{name:'阅读笔记浮窗'});
  const windowPane=dialog.locator('.editor-scroll-body');
  const close=dialog.getByRole('button',{name:'保存并关闭',exact:true});
  await trigger.click();
  await expect(bold).toBeEnabled();
  expect(await windowPane.evaluate(element=>element.scrollTop)).toBe(0);
  await scroll(windowPane,400);
  await close.click();
  await expect(dialog).toBeHidden();
  await trigger.click();
  await expect.poll(()=>windowPane.evaluate(element=>element.scrollTop)).toBe(400);
  await close.click();
  await page.getByRole('link',{name:'阅读笔记',exact:true}).click();
  await editSummary.click();
  await expect.poll(()=>reader.evaluate(element=>element.scrollTop)).toBe(700);
  expect(state.writes).toHaveLength(0);
});

test('原文在编辑阅读笔记和刷新后恢复到原段落',async({page})=>{
  await fixture(page,Array.from({length:100},(_,i)=>'正文段落 '+i).join('\n\n'));
  await page.goto(sourceURL);
  const paragraph=page.locator('.reader .prose p').nth(50);
  await paragraph.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  const offset=()=>paragraph.evaluate(el=>el.getBoundingClientRect().top);
  const before=await offset();
  // 向下阅读会隐藏工具栏。先移到顶部唤出它，避免点击时浏览器滚动正文寻找链接。
  const reader=page.getByRole('region',{name:'阅读区域'});
  await expect(reader).toHaveClass(/chrome-hidden/);
  await reader.hover({position:{x:240,y:16}});
  const note=page.getByRole('link',{name:'阅读笔记',exact:true});
  await expect(note).toBeInViewport({ratio:1});
  await note.click();
  await page.getByRole('button',{name:'编辑阅读笔记'}).click();
  await page.getByRole('textbox',{name:'阅读笔记正文',exact:true}).fill('记下这一段');
  await finishEntry(page,'summary');
  await page.getByRole('link',{name:'原文',exact:true}).click();
  await expect.poll(offset).toBeCloseTo(before,0);
  await page.reload();
  await expect.poll(offset).toBeCloseTo(before,0);
});

test('snapshot note window moves, resizes, and keeps edits when closing fails',async({page})=>{
  const state=await fixture(page,'快照正文','原阅读笔记');
  await page.route('**/api/library',route=>route.fulfill({json:{
    root:'/fixture',
    documents:[{doc_id:'test01',title:'外部资料',doc_type:'external_resource',source:'https://example.com',topics:[],related_to:[],ingested_at:'2026-11-15'}],
    topics:[],cards:{},summaries:{},
    snapshots:{test01:{path:'source/external/test/source.md',fetched_at:'2026-11-15'}},
  }}));
  await page.route('**/source/external/test/source.md',route=>route.fulfill({body:'快照正文',contentType:'text/plain'}));
  await page.goto(sourceURL);
  const trigger=page.getByRole('button',{name:'浮窗编辑阅读笔记'});
  await trigger.click();
  const dialog=page.getByRole('dialog',{name:'阅读笔记浮窗'});
  const original=(await dialog.boundingBox())!;
  const title=(await dialog.getByText('阅读笔记',{exact:true}).boundingBox())!;
  await page.mouse.move(title.x+30,title.y+15);
  await page.mouse.down();
  await page.mouse.move(title.x-90,title.y+40);
  await page.mouse.up();
  const moved=(await dialog.boundingBox())!;
  expect(moved.x).toBe(original.x-120);
  expect(moved.y).toBe(original.y+25);
  const corner=(await dialog.locator('.summary-window-resize').boundingBox())!;
  await page.mouse.move(corner.x+12,corner.y+12);
  await page.mouse.down();
  await page.mouse.move(corner.x+72,corner.y+52);
  await page.mouse.up();
  const resized=(await dialog.boundingBox())!;
  expect(resized.width).toBe(moved.width+60);
  expect(resized.height).toBe(moved.height+40);
  await expect(page.getByText('快照正文',{exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'源码',exact:true}).click();
  const input=dialog.getByRole('textbox',{name:'阅读笔记正文'});
  await input.fill('边看边写');
  state.conflict=true;
  const close=dialog.getByRole('button',{name:'保存并关闭',exact:true});
  await close.click();
  await expect(dialog.getByText(/自动保存失败/)).toBeVisible();
  await expect(input).toHaveValue('边看边写');
  state.conflict=false;
  await close.click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(state.writes.at(-1)?.path).toBe('/api/summary');
  await trigger.click();
  await expect(input).toHaveValue('边看边写');
  expect(await dialog.boundingBox()).toEqual(resized);
  await close.click();
  await page.getByRole('link',{name:'阅读笔记',exact:true}).click();
  await expect(page.getByText('边看边写',{exact:true})).toBeVisible();
  await page.setViewportSize({width:390,height:700});
  await page.getByRole('link',{name:'原文快照',exact:true}).click();
  await trigger.click();
  const narrow=(await dialog.boundingBox())!;
  expect(narrow.x+narrow.width).toBeLessThan(390);
  expect(narrow.y+narrow.height).toBeLessThan(700);
  await close.click();
  await expect(dialog).toBeHidden();
  expect(state.errors).toEqual([]);
});

test('长文滚动时模式栏、工具栏吸顶且底部栏吸底（编辑原文、阅读笔记整页与浮窗）',async({page})=>{
  const longBody=Array.from({length:100},(_,i)=>'第 '+i+' 段用于测试吸顶与吸底的长文正文。').join('\n\n');
  const state=await fixture(page,longBody,longBody);
  await page.route('**/api/library',route=>route.fulfill({json:{
    root:'/fixture',
    documents:[{doc_id:'test01',title:'外部资料',doc_type:'external_resource',source:'https://example.com',topics:[],related_to:[],ingested_at:'2026-11-15'}],
    topics:[],cards:{test01:'wiki/cards/test01-test.md'},summaries:{test01:'卡片内容'},
    snapshots:{test01:{path:'source/external/test/source.md',fetched_at:'2026-11-15'}},
  }}));
  await page.route('**/source/external/test/source.md',route=>route.fulfill({body:'快照正文',contentType:'text/plain'}));
  await page.setViewportSize({width:1280,height:800});
  await edit(page);
  await expect(page.locator('.module-bar')).toHaveCount(0);
  const scrollBody=page.locator('.editor-scroll-body');
  await scrollBody.evaluate(el=>el.scrollTop=1200);
  await expect.poll(()=>scrollBody.evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
  const topBox=(await page.locator('.editor-sticky-top').boundingBox())!;
  const bottomBox=(await page.locator('.editor-sticky-bottom').boundingBox())!;
  expect(topBox.y).toBeCloseTo(0,0);
  expect(topBox.height).toBeLessThanOrEqual(54);
  expect(bottomBox.y+bottomBox.height).toBeGreaterThan(790);
  expect(bottomBox.y+bottomBox.height).toBeLessThanOrEqual(801);
  await expect(page.getByRole('button',{name:'源码',exact:true})).toBeInViewport();
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toBeInViewport();
  await expect(page.getByRole('button',{name:'完成',exact:true})).toBeInViewport();

  await page.getByRole('button',{name:'源码',exact:true}).click();
  const source=page.getByRole('textbox',{name:'正文',exact:true});
  await expect.poll(()=>source.evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true);
  await scrollBody.evaluate(el=>el.scrollTop=1000);
  const sourceTop=(await page.locator('.editor-sticky-top').boundingBox())!;
  const sourceBottom=(await page.locator('.editor-sticky-bottom').boundingBox())!;
  expect(sourceTop.y).toBe(topBox.y);
  expect(sourceTop.height).toBe(topBox.height);
  expect(sourceBottom.y+sourceBottom.height).toBeGreaterThan(790);

  await page.getByRole('button',{name:'可视',exact:true}).click();
  await page.goto('/doc/test01/note');
  await page.getByRole('button',{name:'编辑阅读笔记'}).click();
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toBeEnabled();
  await scrollBody.evaluate(el=>el.scrollTop=1000);
  const barBox=(await page.locator('.reader-bar').boundingBox())!;
  const noteTopBox=(await page.locator('.editor-sticky-top').boundingBox())!;
  const noteBottomBox=(await page.locator('.editor-sticky-bottom').boundingBox())!;
  expect(noteTopBox.y).toBeGreaterThanOrEqual(barBox.y+barBox.height-1);
  expect(noteTopBox.y).toBeLessThanOrEqual(barBox.y+barBox.height+2);
  expect(noteBottomBox.y+noteBottomBox.height).toBeGreaterThan(790);

  await page.goto(sourceURL);
  await page.getByRole('button',{name:'浮窗编辑阅读笔记'}).click();
  const dialog=page.getByRole('dialog',{name:'阅读笔记浮窗'});
  await expect(dialog.getByRole('button',{name:'粗体',exact:true})).toBeEnabled();
  const winHead=(await dialog.locator('.summary-window-header').boundingBox())!;
  const winBody=dialog.locator('.summary-window-body');
  const winBodyBox=(await winBody.boundingBox())!;
  await winBody.evaluate(el=>el.scrollTo({top:500,behavior:'instant'}));
  const winTop=(await dialog.locator('.editor-sticky-top').boundingBox())!;
  const winBottom=(await dialog.locator('.editor-sticky-bottom').boundingBox())!;
  expect(winTop.y).toBeGreaterThanOrEqual(winHead.y+winHead.height-1);
  expect(winTop.y).toBeLessThanOrEqual(winHead.y+winHead.height+2);
  expect(winBottom.y+winBottom.height).toBeGreaterThanOrEqual(winBodyBox.y+winBodyBox.height-2);
  expect(state.errors).toEqual([]);
});

test('标题回车聚焦正文开头，支持 Ctrl+S 立即保存、Ctrl+Enter 完成与保存状态提示',async({page})=>{
  const state=await fixture(page,'$x$\n\n| 表头 |\n| --- |\n| 单元格 |');
  state.delay=150;
  // Inside an in-place formula, ControlOrMeta+Enter closes only the formula; inside a table it finishes without adding a paragraph.
  const input=await edit(page);
  await input.locator('.math-preview').click();
  const inplace=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  await inplace.fill('$y$');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(inplace).toHaveCount(0);
  await expect(page).toHaveURL('/doc/test01/edit');
  await input.locator('td p').click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page).toHaveURL(sourceURL);
  expect(state.body.trim()).toBe('$y$\n\n| 表头  |\n| --- |\n| 单元格 |');

  await page.goto('/note-new');
  await expect(page.locator('.editor-save-state')).toHaveText('已保存');
  const title=page.getByLabel('标题（可选）');
  await title.fill('快捷键测试');
  await title.press('Enter');
  await expect(page).toHaveURL(/\/note-new/);
  const visual=page.getByRole('textbox',{name:'正文',exact:true});
  await expect(visual).toBeFocused();
  await page.keyboard.insertText('开头文字');
  await expect(page.locator('.editor-save-state')).toHaveText('编辑中…');

  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('.editor-save-state')).toHaveText('正在保存…');
  await expect(page.locator('.editor-save-state')).toHaveText(/^已保存 · \d{2}:\d{2}$/);
  await expect(page).toHaveURL(/\/note-new/);

  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page).toHaveURL(sourceURL);
  expect(state.body).toContain('开头文字');
  expect(state.errors).toEqual([]);
});

test('浮窗工具栏单行不折行、支持停靠到右侧并恢复浮动，编辑页返回按钮按脏状态走确认',async({page})=>{
  const state=await fixture(page,'快照正文','阅读笔记内容');
  await page.route('**/api/library',route=>route.fulfill({json:{
    root:'/fixture',
    documents:[
      {doc_id:'test01',title:'外部资料',doc_type:'external_resource',source:'https://example.com',topics:[],related_to:[],ingested_at:'2026-11-15'},
      {doc_id:'note01',title:'个人笔记',doc_type:'user_note',source:'source/notes/test.md',topics:[],related_to:[],ingested_at:'2026-11-15'},
    ],
    topics:[],cards:{note01:'wiki/cards/note01-test.md'},summaries:{},
    snapshots:{test01:{path:'source/external/test/source.md',fetched_at:'2026-11-15'}},
  }}));
  await page.route('**/source/external/test/source.md',route=>route.fulfill({body:'快照正文',contentType:'text/plain'}));
  await page.setViewportSize({width:1440,height:900});
  await page.goto(sourceURL);
  await page.getByRole('button',{name:'浮窗编辑阅读笔记'}).click();
  const dialog=page.getByRole('dialog',{name:'阅读笔记浮窗'});
  await expect(dialog.getByRole('button',{name:'粗体',exact:true})).toBeEnabled();
  const floatingBox=(await dialog.boundingBox())!;
  const toolbarBox=(await dialog.locator('.editor-toolbar').boundingBox())!;
  expect(toolbarBox.height).toBeLessThan(46);
  await dialog.getByLabel('更多格式').click();
  await expect(dialog.getByRole('button',{name:'撤销',exact:true})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'重做',exact:true})).toBeVisible();
  await dialog.getByLabel('更多格式').click();

  await dialog.getByRole('button',{name:'停靠到右侧'}).click();
  const dockedBox=(await dialog.boundingBox())!;
  expect(dockedBox.y).toBe(0);
  expect(dockedBox.height).toBe(900);
  expect(dockedBox.width).toBe(460);
  expect(dockedBox.x+dockedBox.width).toBe(1440);
  const dockedToolbar=(await dialog.locator('.editor-toolbar').boundingBox())!;
  expect(dockedToolbar.height).toBeLessThan(46);

  await dialog.getByRole('button',{name:'恢复浮动'}).click();
  expect(await dialog.boundingBox()).toEqual(floatingBox);

  // Mobile floating toolbar also stays single-row.
  await page.setViewportSize({width:390,height:844});
  const mobileToolbar=(await dialog.locator('.editor-toolbar').boundingBox())!;
  expect(mobileToolbar.height).toBeLessThan(46);
  await dialog.getByRole('button',{name:'保存并关闭',exact:true}).click();
  await expect(dialog).toBeHidden();

  // Back button on NoteForm: clean leaves directly, dirty asks confirm; discard button only on error.
  await page.setViewportSize({width:1440,height:900});
  const previousDocument=page.url();
  await page.goto('/note-new');
  await page.getByRole('button',{name:'返回'}).click();
  await expect(page).toHaveURL(previousDocument);

  await page.goto('/doc/note01/edit');
  const input=page.getByRole('textbox',{name:'正文',exact:true});
  await expect(input).toHaveAttribute('contenteditable','true');
  await input.click();
  await page.keyboard.insertText('新增内容');
  await expect(page.getByRole('button',{name:'放弃未保存修改'})).toHaveCount(0);
  page.once('dialog',d=>d.dismiss());
  await page.getByRole('button',{name:'返回'}).click();
  await expect(page).toHaveURL('/doc/note01/edit');
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'返回'}).click();
  await expect(page).toHaveURL('/doc/note01/source');
  expect(state.errors).toEqual([]);
});

test('可视工具栏显示当前格式与激活态，表格内显示浮动表格工具条',async({page})=>{
  const state=await fixture(page,'## 标题二\n\n这是一段很长的普通段落文字 **粗体词**\n\n| 列一 | 列二 |\n| --- | --- |\n| 甲 | 乙 |');
  const input=await edit(page);
  await input.locator('h2').click();
  await expect(page.getByRole('combobox',{name:'段落格式'})).toHaveValue('heading-2');
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toHaveAttribute('aria-pressed','false');

  await input.locator('p').first().click({position:{x:10,y:10}});
  await expect(page.getByRole('combobox',{name:'段落格式'})).toHaveValue('heading-0');
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toHaveAttribute('aria-pressed','false');
  // 单击行内格式会打开原地编辑框，这里验证选中文字对应的工具栏状态。
  await input.getByText('粗体词',{exact:true}).selectText();
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toHaveAttribute('aria-pressed','true');

  // 「更多格式」只保留插入类
  await page.getByLabel('更多格式').click();
  await expect(page.getByRole('button',{name:'插入表格',exact:true})).toBeVisible();
  await expect(page.locator('.editor-menu').getByText('表格操作')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/doc/test01/edit'); // 整页 Esc 只关闭菜单

  // 进入表格显示浮动工具条，离开隐藏
  await expect(page.getByRole('toolbar',{name:'表格操作'})).toHaveCount(0);
  await input.locator('td').first().click();
  const tableBar=page.getByRole('toolbar',{name:'表格操作'});
  await expect(tableBar).toBeVisible();
  await tableBar.getByRole('button',{name:'下方加行'}).click();
  await expect(input.locator('tr')).toHaveCount(3);
  await input.locator('h2').click();
  await expect(tableBar).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test('源码辅助（Tab缩进/列表引用自动续写/原生撤销）、宽屏分栏、字数统计与移动端单行横向滚动',async({page})=>{
  const state=await fixture(page,'');
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/doc/test01/edit');
  await page.getByRole('button',{name:'源码',exact:true}).click();
  const source=page.getByRole('textbox',{name:'正文',exact:true});

  // 源码 Tab / Shift+Tab / Enter 续写 / 空项结束 / 原生 Ctrl+Z 撤销
  await source.focus();
  await source.fill('- 第一项');
  await source.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(el.value.length,el.value.length));
  await page.keyboard.press('Enter');
  await expect(source).toHaveValue('- 第一项\n- ');
  await page.keyboard.type('第二项');
  await page.keyboard.press('Tab');
  await expect(source).toHaveValue('- 第一项\n  - 第二项');
  await page.keyboard.press('Shift+Tab');
  await expect(source).toHaveValue('- 第一项\n- 第二项');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(source).toHaveValue('- 第一项\n  - 第二项');
  await source.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(el.value.length,el.value.length));
  await page.keyboard.press('Enter');
  await expect(source).toHaveValue('- 第一项\n  - 第二项\n  - ');
  await page.keyboard.press('Enter');
  await expect(source).toHaveValue('- 第一项\n  - 第二项\n');
  await expect(page.locator('.editor-word-count')).toContainText('字');

  // 宽屏分栏开关与实时预览
  const splitBtn=page.getByRole('button',{name:'分栏',exact:true});
  await expect(splitBtn).toBeVisible();
  await splitBtn.click();
  await expect(splitBtn).toHaveAttribute('aria-pressed','true');
  const live=page.getByLabel('实时预览');
  await expect(live.locator('li')).toHaveCount(2);
  await page.reload();
  await expect(page.getByLabel('实时预览')).toBeVisible();

  // 窄屏隐藏分栏开关
  await page.setViewportSize({width:900,height:800});
  await expect(page.getByRole('button',{name:'分栏',exact:true})).toHaveCount(0);

  // 移动端 <= 600px 工具栏单行横向滚动且不折行
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'可视',exact:true}).click();
  const toolbar=page.locator('.editor-toolbar');
  await expect(toolbar).toBeVisible();
  const box=(await toolbar.boundingBox())!;
  expect(box.height).toBeLessThan(48);
  const canScroll=await page.locator('.editor-toolbar-scroll').evaluate(el=>el.scrollWidth>el.clientWidth);
  expect(canScroll).toBe(true);
  await page.getByLabel('更多格式').click();
  await expect(page.locator('.editor-menu')).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('自动重试 5xx 与版本冲突提供载入最新版本与复制我的内容，整页与浮窗 Esc 语义区分',async({page})=>{
  let calls=0;
  let remoteBody='远端更新后的正文';
  let status5xx=true;
  let status409=false;
  await page.addInitScript(()=>localStorage.setItem('wiki.editorMode','source'));
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const json=(v:unknown,status=200)=>route.fulfill({status,json:v});
    if(path==='/api/library')return json({root:'/fixture',documents:[
      {doc_id:'test01',title:'笔记',doc_type:'user_note',source:'source/notes/test.md',topics:[],related_to:[],ingested_at:'2026-11-15'},
      {doc_id:'ext01',title:'外部',doc_type:'external_resource',source:'https://example.com',topics:[],related_to:[],ingested_at:'2026-11-15'},
    ],topics:[],cards:{},summaries:{},snapshots:{ext01:{path:'source/external/ext/source.md',fetched_at:'2026-11-15'}}});
    if(path==='/api/source'){
      if(req.method()==='POST'){
        calls++;
        if(status409)return json({error:'原文已被其他窗口修改'},409);
        if(status5xx&&calls<2)return json({error:'暂时不可用'},502);
        remoteBody=req.postDataJSON().body;
        return json({title:'笔记',body:remoteBody,source:'source/notes/test.md',revision:'r2'});
      }
      return json({title:'笔记',body:remoteBody,source:'source/notes/test.md',revision:'r1'});
    }
    if(path==='/api/summary'){
      if(req.method()==='POST')return json({body:req.postDataJSON().body,revision:'s2'});
      return json({body:'浮窗初稿',revision:'s1'});
    }
    if(path.startsWith('/api/annotations')||path==='/api/summaries/recent')return json([]);
    return json({});
  });
  await page.route('**/source/external/ext/source.md',route=>route.fulfill({body:'快照正文',contentType:'text/plain'}));

  await page.goto('/doc/test01/edit');
  const source=page.getByRole('textbox',{name:'正文',exact:true});
  await source.fill('自动重试输入');
  await expect(page.locator('.editor-save-state')).toHaveText('正在重试…');
  await expect(page.locator('.editor-save-state')).toHaveText(/^已保存 · \d{2}:\d{2}$/);
  expect(calls).toBe(2);

  // 整页 Esc 不退出
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/doc/test01/edit');

  // 409 版本冲突操作
  status409=true;
  remoteBody='服务端冲突后最新版本';
  await source.fill('我的冲突草稿');
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('已被其他窗口修改');
  await page.getByRole('button',{name:'复制我的内容'}).click();
  await expect(page.getByRole('button',{name:'已复制'})).toBeVisible();
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'载入最新版本'}).click();
  await expect(source).toHaveValue('服务端冲突后最新版本');
  await expect(page.getByRole('alert')).toHaveCount(0);

  // 浮窗 Esc 仍保存并关闭
  await page.goto('/doc/ext01/source');
  await page.getByRole('button',{name:'浮窗编辑阅读笔记'}).click();
  const dialog=page.getByRole('dialog',{name:'阅读笔记浮窗'});
  const winInput=dialog.getByRole('textbox',{name:'阅读笔记正文'});
  await winInput.fill('浮窗 Esc 保存关闭');
  await winInput.press('Escape');
  await expect(dialog).toBeHidden();
});

test('整页编辑实时显示目录、滚屏保持可见、点击跳转不遮挡并支持同名标题与移动端抽屉',async({page})=>{
  const filler=Array.from({length:18},(_,i)=>`第 ${i+1} 段长文内容，用于撑高页面以便验证目录滚屏吸顶与点击跳转偏移。`).join('\n\n');
  const body=`## 第一节\n\n${filler}\n\n\`\`\`md\n# 代码块内假标题\n\`\`\`\n\n## 重复章节\n\n中间正文\n\n## 重复章节\n\n${filler}\n\n### 末尾子节\n\n结尾`;
  await fixture(page,body,body);
  await page.setViewportSize({width:1440,height:900});

  const input=await edit(page);
  const toc=page.locator('.page-toc');
  await expect(toc).toBeVisible();
  await expect(toc.locator('.toc-links button')).toHaveText(['第一节','重复章节','重复章节','末尾子节']);

  // 只有正文滚动，目录和工具栏贴着窗口上沿。
  const scrollBody=page.locator('.editor-scroll-body');
  await scrollBody.evaluate(el=>el.scrollTop=1200);
  await expect.poll(()=>scrollBody.evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
  const tocBox=(await toc.boundingBox())!;
  expect(tocBox.y).toBeCloseTo(0,0);

  // 可视模式点击第 2 个同名标题：滚动到吸顶栏下方不被遮挡，并定位光标
  await toc.locator('.toc-links button').nth(2).click();
  await expect.poll(async()=>{
    const sticky=(await page.locator('.editor-sticky-top').boundingBox())!;
    const h2=(await input.locator('h2').nth(2).boundingBox())!;
    return h2.y>=sticky.y+sticky.height-1&&h2.y<400;
  }).toBe(true);
  await page.keyboard.type('·新字');
  await expect(input.locator('h2').nth(2)).toContainText('·新字');

  // 源码模式：实时增删标题更新目录，点击第 2 个同名标题将光标定到该行且外层平滑滚动
  await page.getByRole('button',{name:'源码',exact:true}).click();
  const source=page.getByRole('textbox',{name:'正文',exact:true});
  await scrollBody.evaluate(el=>el.scrollTop=0);
  await toc.locator('.toc-links button').nth(2).click();
  await expect.poll(()=>source.evaluate((el:HTMLTextAreaElement)=>el.selectionStart)).toBe(
    await source.evaluate((el:HTMLTextAreaElement)=>el.value.lastIndexOf('## ·新字重复章节')),
  );
  await expect.poll(()=>scrollBody.evaluate(el=>el.scrollTop)).toBeGreaterThan(200);

  // 动态删除所有标题 -> 目录消失；加回标题 -> 目录立即恢复
  const savedText=await source.inputValue();
  await source.fill('纯正文没有标题');
  await expect(toc).toHaveCount(0);
  await source.fill(savedText);
  await expect(toc).toBeVisible();

  // 收起目录栏后宽屏分栏按钮自适应出现
  await page.getByRole('button',{name:'收起本页目录'}).click();
  await expect(page.getByRole('button',{name:'分栏',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'展开本页目录'}).click();

  // 整页阅读笔记也有目录，浮窗不加目录
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('.editor-save-state')).toHaveText(/^已保存 · \d{2}:\d{2}$/);
  await page.goto('/doc/test01/note');
  await page.getByRole('button',{name:'编辑阅读笔记'}).click();
  await expect(page.locator('.page-toc')).toBeVisible();
  await expect(page.locator('.page-toc .toc-links button')).toHaveText(['第一节','重复章节','重复章节','末尾子节']);

  // 移动端 <= 959px 显示固定目录按钮（不挡完成按钮）与抽屉
  await page.setViewportSize({width:390,height:844});
  await page.goto('/doc/test01/edit');
  const openToc=page.getByRole('button',{name:'本页目录',exact:true});
  await expect(openToc).toBeVisible();
  const openBox=(await openToc.boundingBox())!;
  const doneBox=(await page.getByRole('button',{name:'完成',exact:true}).boundingBox())!;
  expect(openBox.y+openBox.height).toBeLessThanOrEqual(doneBox.y+2);
  await openToc.click();
  const drawer=page.getByRole('dialog',{name:'本页目录'});
  await expect(drawer).toBeVisible();
  await drawer.locator('.toc-links button').nth(3).click();
  await expect(drawer).toBeHidden();
});

test('在可视正文的段末行内代码按右键后继续输入普通文字',async({page})=>{
  const state=await fixture(page,'前文`abc`');
  const input=await edit(page);
  await input.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  await expect.poll(()=>input.evaluate(editor=>{
    const range=getSelection()!.getRangeAt(0);
    const boundary=editor.querySelector('.editor-code-boundary');
    return boundary&&range.startContainer.childNodes[range.startOffset-1]===boundary
      &&boundary.getBoundingClientRect().left>=editor.querySelector('code')!.getBoundingClientRect().right;
  })).toBe(true);
  await page.keyboard.type('xyz');
  await expect.poll(()=>state.body.trimEnd()).toBe('前文`abc`xyz');
});

for(const mode of ['点击编辑','键盘输入','正文导航']){
  test(mode+'后右键退出行内代码',async({page})=>{
    const state=await fixture(page,mode==='键盘输入'?'前文':'前文`abc`后文');
    const input=await edit(page);
    await input.focus();
    if(mode==='点击编辑'){
      // 点击最后一个字符右侧，验证右键从结束反引号前退出。
      const code=input.locator('code');
      const edge=await code.evaluate(el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        const box=range.getBoundingClientRect();
        return {x:box.right-1,y:box.top+box.height/2};
      });
      await page.mouse.click(edge.x,edge.y);
      await expect(input.locator('textarea')).toBeFocused();
    }else{
      await page.keyboard.press('End');
      if(mode==='键盘输入')await page.keyboard.type('`abc`');
      else {
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
      }
    }
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('xyz');
    await expect.poll(()=>state.body.trimEnd()).toBe('前文`abc`xyz'+(mode==='键盘输入'?'':'后文'));
  });
}

test('在成对反引号中输入后按右方向键回到正文',async({page})=>{
  const state=await fixture(page,'前文');
  const input=await edit(page);
  await input.focus();
  await page.keyboard.press('End');
  await page.keyboard.type('``');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('abc');
  const field=input.locator('.editor-inplace-source');
  await expect(field).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(field).toHaveCount(0);
  await expect(input).toBeFocused();
  await page.keyboard.type('xyz');
  await expect.poll(()=>state.body.trimEnd()).toBe('前文`abc`xyz');
});

for(const syntax of ['`abc`','**abc**']){
  test('段末输入 '+syntax+' 后第一次右键留在本段，第二次进入下段',async({page})=>{
    const state=await fixture(page,'前文\n\n后文');
    const input=await edit(page);
    await input.focus();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.press('End');
    await page.keyboard.type(syntax);
    await page.keyboard.press('ArrowRight');
    await expect.poll(()=>input.locator('p').first().evaluate(p=>p.contains(getSelection()?.anchorNode??null))).toBe(true);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('X');
    await expect.poll(()=>state.body.trimEnd()).toBe('前文'+syntax+'\n\nX后文');
  });
}

test('粗斜体组合在结束标记前按右键退出全部三颗星号',async({page})=>{
  const state=await fixture(page,'***abc***');
  const input=await edit(page);
  await input.locator('strong').click();
  const field=input.locator('.editor-inplace-source');
  await expect(field).toHaveValue('***abc***');
  await field.evaluate((element:HTMLTextAreaElement)=>element.setSelectionRange(6,6));
  await page.keyboard.press('ArrowRight');
  await expect(field).toHaveCount(0);
  await page.keyboard.type('X');
  await expect.poll(()=>state.body.trimEnd()).toBe('***abc***X');
});

test('点击行内格式时光标跟随中文字符，退出后保留修改',async({page})=>{
  await fixture(page,'前文 **甲乙丙丁戊己庚辛** 后文');
  const editor=await edit(page);
  const point=await editor.locator('strong').evaluate(el=>{
    const range=document.createRange();
    range.setStart(el.firstChild!,2);range.collapse(true);
    const box=range.getBoundingClientRect();
    return {x:box.left+1,y:box.top+box.height/2};
  });
  await page.mouse.click(point.x,point.y);
  const input=page.getByRole('textbox',{name:'原地编辑 Markdown'});
  await expect(input).toBeFocused();
  expect(await input.evaluate((el:HTMLTextAreaElement)=>el.selectionStart)).toBe(4);
  expect(await input.evaluate(el=>el.scrollHeight)).toBeLessThan(48);
  await page.keyboard.insertText('新');
  await page.keyboard.press('Enter');
  await expect(editor.locator('strong')).toHaveText('甲乙新丙丁戊己庚辛');
});
