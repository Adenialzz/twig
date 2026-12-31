import {test,expect,type Page,type Route} from '@playwright/test';

test('无标题随笔自动保存后可以从列表重新打开',async({page})=>{
  const entries=new Map<string,{title:string;body:string;revision:string}>();
  await page.addInitScript(()=>localStorage.setItem('wiki.editorMode','source'));
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await page.route('**/api/journal*',route=>{
    if(route.request().method()==='POST'){
      const {id,title,body}=route.request().postDataJSON();
      entries.set(id,{title,body,revision:'saved'});
      return route.fulfill({json:entries.get(id)});
    }
    const id=new URL(route.request().url()).searchParams.get('id');
    return route.fulfill({json:id?entries.get(id)||{title:'',body:'',revision:''}:
      [...entries].map(([id,value])=>({id,title:value.title,preview:value.body,modified:1}))});
  });
  await page.goto('/journal');
  await expect(page.locator('.list-head').getByRole('button',{name:'写随笔'})).toHaveCount(0);
  await page.getByRole('button',{name:'新建',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'写随笔'}).click();
  await page.locator('textarea').fill('雨停时去了公园');
  await expect.poll(()=>entries.size).toBe(1);
  await page.locator('textarea').fill('雨停时去了公园。');
  await page.locator('textarea').press('Escape');
  await expect(page).toHaveURL(/mode=new/);
  await page.locator('textarea').press('ControlOrMeta+Enter');
  const [id]=entries.keys();
  await expect(page).toHaveURL('/journal/'+id);
  await expect(page.getByRole('button',{name:'编辑随笔'})).toBeVisible();
  await page.getByRole('link',{name:'随笔',exact:true}).click();
  await page.getByRole('link',{name:/雨停时去了公园/}).click();
  await expect(page.getByRole('region',{name:'随笔列表'})).toBeHidden();
  await expect(page.locator('.reader .prose')).toHaveText('雨停时去了公园。');
});

test('浮层切换列表不挤动正文，选文和点外部关闭，手机仍分页显示',async({page})=>{
  const rows=Array.from({length:18},(_,i)=>({id:'entry'+i,title:['旧书里的车票','散步的路线'][i]||'随笔 '+i,preview:'随笔摘录',modified:30-i}));
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await page.route('**/api/journal*',route=>{
    const id=new URL(route.request().url()).searchParams.get('id');
    const entry=rows.find(row=>row.id===id);
    return route.fulfill({json:entry?{...entry,revision:'saved',body:'正文段落。\n\n'.repeat(100)}:rows});
  });
  await page.setViewportSize({width:1280,height:800});
  await page.goto('/journal/entry0');
  const rail=page.getByRole('navigation',{name:'快捷导航'});
  const journal=rail.getByRole('link',{name:'随笔',exact:true});
  const list=page.getByRole('region',{name:'随笔列表'});
  const pane=page.locator('.reader');
  await expect(page.getByRole('heading',{name:rows[0].title,level:1})).toBeVisible();
  await pane.evaluate(el=>el.scrollTo({top:740,behavior:'instant'}));
  const bounds=await pane.boundingBox();
  await journal.click();
  await expect(list).toBeVisible();
  const outside=page.getByRole('button',{name:'关闭列表浮层'});
  await expect(outside).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  expect(await pane.boundingBox()).toEqual(bounds);
  const directory=list.locator('#document-directory');
  await directory.evaluate(el=>el.scrollTop=480);
  await journal.click();
  await journal.click();
  await expect.poll(()=>directory.evaluate(el=>el.scrollTop)).toBe(480);
  await rail.getByRole('link',{name:'笔记',exact:true}).click();
  await expect(page.getByRole('region',{name:'资料列表'})).toBeVisible();
  await outside.click();
  await expect(page.locator('.document-list')).toBeHidden();
  expect(await pane.evaluate(el=>el.scrollTop)).toBe(740);
  await journal.click();
  await list.getByRole('link',{name:/散步的路线/}).click();
  await expect(list).toBeHidden();
  await expect(page.getByRole('heading',{name:rows[1].title,level:1})).toBeVisible();
  await page.keyboard.press(']');
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await page.setViewportSize({width:390,height:820});
  await page.getByRole('button',{name:'列表',exact:true}).click();
  await expect(list).toBeVisible();
  await expect(page.locator('.list-backdrop')).toHaveCount(0);
  await list.getByRole('link',{name:/旧书里的车票/}).click();
  await expect(list).toBeHidden();
  await expect(page.getByRole('heading',{name:rows[0].title,level:1})).toBeVisible();
});

// 打开单篇随笔也会读取列表。只有带 id 的读取和保存请求返回单篇正文。
function mockEntry(page:Page,handle:(route:Route)=>Promise<void>){
  return page.route('**/api/journal*',route=>{
    const request=route.request();
    if(request.method()==='GET'&&!new URL(request.url()).searchParams.has('id'))return route.fulfill({json:[]});
    return handle(route);
  });
}

test('桌面 Wiki 在搜索上方新建、左下角切换主题，窄屏保留顶栏主题按钮',async({page})=>{
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await mockEntry(page,route=>route.fulfill({json:{title:'散步',body:'沿河走走。',revision:'saved'}}));
  await page.setViewportSize({width:1024,height:800});
  await page.goto('/journal/walk');
  const rail=page.getByRole('navigation',{name:'快捷导航'});
  const create=rail.getByRole('button',{name:'新建',exact:true});
  const searchButton=rail.getByRole('button',{name:'搜索资料',exact:true});
  const theme=page.getByRole('button',{name:/^(主题：|切换到)(浅色|深色|跟随系统)$/});
  await expect(create).toBeVisible();
  await expect(create).toHaveAttribute('data-label','新建');
  await expect(searchButton).toHaveAttribute('data-label','搜索资料（⌘K）');
  await expect(theme).toHaveCount(1);
  const search=(await searchButton.boundingBox())!;
  const plus=(await create.boundingBox())!,toggle=(await theme.boundingBox())!;
  expect(plus.y+plus.height).toBeLessThanOrEqual(search.y);
  expect(toggle.x).toBe(plus.x);
  expect(toggle.y+toggle.height).toBeGreaterThan(770);
  for(const target of ['浅色','深色','跟随系统']){
    await expect(theme).toHaveAccessibleName('切换到'+target);
    await expect(theme).toHaveAttribute('data-label','切换到'+target);
    if(target!=='跟随系统')await theme.click();
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.setViewportSize({width:390,height:820});
  await expect(page.getByRole('banner').getByRole('button',{name:'主题：深色'})).toBeVisible();
  await expect(theme).toHaveCount(1);
  await theme.click();
  await expect(theme).toHaveAccessibleName('主题：跟随系统');
  await page.getByRole('button',{name:'列表',exact:true}).click();
  await expect(create).toBeInViewport();
});

test('关闭最后一篇随笔后保留首页，点击浮层外的首页只收起列表',async({page})=>{
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await mockEntry(page,route=>route.fulfill({json:{title:'散步',body:'沿河走走。',revision:'saved'}}));
  await page.goto('/journal/walk');
  await page.getByRole('button',{name:/关闭 随笔 · 散步/}).click();
  const list=page.getByRole('region',{name:'随笔列表'});
  const input=page.locator('.home input[type=search]');
  await expect(page).toHaveURL('/journal');
  await expect(list).toBeHidden();
  await expect(page.getByRole('heading',{name:'知识总览'})).toBeVisible();
  await expect(page.getByRole('button',{name:'最近更新',pressed:true})).toBeVisible();
  await page.getByRole('link',{name:'随笔',exact:true}).click();
  await expect(list).toBeVisible();
  await expect(input).toBeVisible();
  const box=(await input.boundingBox())!;
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await expect(list).toBeHidden();
  await expect(input).not.toBeFocused();
  await input.click();
  await expect(input).toBeFocused();
});

test('重新编辑随笔时恢复各模式的滚动位置',async({page})=>{
  const body=Array.from({length:100},(_,i)=>'第 '+i+' 段随笔').join('\n\n');
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await mockEntry(page,route=>{
    expect(route.request().method()).toBe('GET');
    return route.fulfill({json:{title:'长随笔',body,revision:'saved'}});
  });
  await page.goto('/journal/long-entry');
  const edit=page.getByRole('button',{name:'编辑随笔'});
  const done=page.getByRole('button',{name:'完成',exact:true});
  const mode=(name:string)=>page.getByRole('button',{name,exact:true});
  const canvas=page.locator('.editor-scroll-body');
  const pageTop=()=>canvas.evaluate(el=>el.scrollTop);
  await edit.click();
  await expect(mode('粗体')).toBeEnabled();
  await canvas.evaluate(el=>el.scrollTop=900);
  await expect.poll(pageTop).toBe(900);
  await mode('源码').click();
  const source=page.getByRole('textbox',{name:'随笔正文'});
  await expect.poll(()=>source.evaluate(element=>element.scrollHeight<=element.clientHeight+1&&element.clientHeight>600)).toBe(true);
  await canvas.evaluate(el=>el.scrollTop=600);
  await expect.poll(pageTop).toBe(600);
  await done.click();
  await expect(edit).toBeVisible();
  await page.reload();
  await edit.click();
  await expect.poll(pageTop).toBe(600);
  await mode('可视').click();
  await expect.poll(pageTop).toBe(900);
});

test('长随笔恢复阅读位置、目录宽度和章节链接，冲突可放弃并重读',async({page})=>{
  await page.setViewportSize({width:1600,height:800});
  const body=Array.from({length:80},(_,i)=>'## 章节 '+i+'\n\n随笔正文').join('\n\n');
  let remote=body;
  await page.addInitScript(()=>localStorage.setItem('wiki.editorMode','source'));
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await mockEntry(page,route=>route.request().method()==='POST'
    ?route.fulfill({status:409,json:{error:'随笔已在其他页面修改'}})
    :route.fulfill({json:{title:'长随笔',body:remote,revision:'saved'}}));
  await page.goto('/journal/long-entry');
  const divider=page.getByRole('separator',{name:'调整目录宽度'});
  const width=()=>page.locator('.toc-slot').evaluate(el=>el.clientWidth);
  await expect(divider).toBeVisible();
  const initial=await width();
  await divider.press('ArrowLeft');
  await expect.poll(width).toBeGreaterThan(initial);
  const changed=await width();
  const pane=page.getByRole('region',{name:'随笔阅读区域'});
  await pane.evaluate(el=>el.scrollTo({top:1350,behavior:'instant'}));
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('wiki.readingPosition.journal:long-entry'))).not.toBeNull();
  await page.reload();
  await expect.poll(()=>pane.evaluate(el=>el.scrollTop)).toBeCloseTo(1350,0);
  expect(await width()).toBe(changed);
  const link=await page.getByRole('link',{name:'章节 48',exact:true}).getAttribute('href');
  expect(link).toMatch(/^\/journal\/long-entry\?anchor=.+/);
  await page.goto(link!);
  await expect(page.getByRole('heading',{name:'章节 48',exact:true})).toBeInViewport();
  await page.setViewportSize({width:600,height:800});
  // 章节定位向下滚动后会隐藏目录入口，向上滚动唤回阅读控件。
  await pane.evaluate(el=>el.scrollBy({top:-120,behavior:'instant'}));
  await page.getByRole('button',{name:'本页目录',exact:true}).click();
  const drawer=page.getByRole('dialog',{name:'本页目录'});
  await drawer.getByRole('link',{name:'章节 20',exact:true}).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole('heading',{name:'章节 20',exact:true})).toBeInViewport();
  await page.getByRole('button',{name:'编辑随笔'}).click();
  const input=page.getByRole('textbox',{name:'随笔正文'});
  await input.fill('本地草稿');
  remote='远端已保存正文';
  await input.press('ControlOrMeta+Enter');
  await expect(input).toHaveValue('本地草稿');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'放弃未保存修改'}).click();
  await expect(page.locator('.prose')).toHaveText(remote);
});

test('随笔编辑页吸顶吸底，标题回车进正文，支持 Ctrl+S 和 Ctrl+Enter',async({page})=>{
  const body=Array.from({length:80},(_,i)=>'随笔段落 '+i).join('\n\n');
  let saved={title:'长随笔',body,revision:'r1'};
  await page.setViewportSize({width:1280,height:800});
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await mockEntry(page,route=>{
    if(route.request().method()==='POST'){
      const next=route.request().postDataJSON();
      saved={title:next.title,body:next.body,revision:'r2'};
      return route.fulfill({json:saved});
    }
    return route.fulfill({json:saved});
  });
  await page.goto('/journal/long-entry');
  await page.getByRole('button',{name:'编辑随笔'}).click();
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toBeEnabled();

  const canvas=page.locator('.editor-scroll-body');
  await canvas.evaluate(el=>el.scrollTop=1000);
  await expect.poll(()=>canvas.evaluate(el=>el.scrollTop)).toBe(1000);
  const pane=(await page.getByRole('region',{name:'随笔阅读区域'}).boundingBox())!;
  const topBox=(await page.locator('.editor-sticky-top').boundingBox())!;
  const bottomBox=(await page.locator('.editor-sticky-bottom').boundingBox())!;
  expect(topBox.y).toBeCloseTo(pane.y,0);
  expect(bottomBox.y+bottomBox.height).toBeCloseTo(pane.y+pane.height,0);

  await canvas.evaluate(el=>el.scrollTop=0);
  const title=page.getByLabel('随笔标题');
  await title.press('Enter');
  const visual=page.getByRole('textbox',{name:'随笔正文',exact:true});
  await expect(visual).toBeFocused();
  await page.keyboard.insertText('开篇：');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('.editor-save-state')).toHaveText(/^已保存 · \d{2}:\d{2}$/);
  await expect(visual).toBeVisible();

  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByRole('button',{name:'编辑随笔'})).toBeVisible();
  expect(saved.body).toContain('开篇：随笔段落 0');
});

test('随笔编辑页背景铺满视口、显示统一标题栏且返回按钮遵守离开确认',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await mockEntry(page,route=>route.fulfill({json:{title:'',body:'',revision:''}}));
  await page.goto('/journal/11111111-1111-1111-1111-111111111111?mode=new');
  await expect(page.getByRole('heading',{name:'写随笔',level:1})).toBeVisible();
  const pageRect=(await page.locator('.note-page.reader').boundingBox())!;
  expect(pageRect.y+pageRect.height).toBeGreaterThanOrEqual(899);
  const bg=await page.locator('.note-page.reader').evaluate(el=>getComputedStyle(el).backgroundColor);
  const elev=await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--bg-elev'));
  expect(bg).not.toBe('rgba(0, 0, 0, 0)');
  expect(elev).toBeTruthy();

  const body=page.getByRole('textbox',{name:'随笔正文',exact:true});
  await body.click();
  await page.keyboard.insertText('临时想法');
  await expect(page.getByRole('button',{name:'放弃未保存修改'})).toHaveCount(0);
  page.once('dialog',d=>d.dismiss());
  await page.getByRole('button',{name:'返回'}).click();
  await expect(page).toHaveURL(/mode=new/);
  await expect(body).toHaveText('临时想法');
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'返回'}).click();
  // 桌面端返回列表时地址栏仍指向当前标签，检查实际显示的列表和草稿状态。
  await expect(page.getByRole('region',{name:'随笔列表'})).toBeVisible();
  await expect(body).toHaveCount(0);
  await expect(page.getByText('临时想法')).toHaveCount(0);
});

test('随笔编辑态实时显示目录且背景仍铺满视口',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await mockEntry(page,route=>route.fulfill({json:{title:'带目录随笔',body:'## 晨间\n\n第一段\n\n## 晚间\n\n第二段',revision:'r1'}}));
  await page.goto('/journal/11111111-1111-1111-1111-111111111111');
  await page.getByRole('button',{name:'编辑随笔'}).click();
  const toc=page.locator('.page-toc');
  await expect(toc).toBeVisible();
  await expect(toc.locator('.toc-links button')).toHaveText(['晨间','晚间']);
  const pageRect=(await page.locator('.note-page.reader').boundingBox())!;
  expect(pageRect.y+pageRect.height).toBeGreaterThanOrEqual(899);
});
