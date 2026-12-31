import {test,expect} from '@playwright/test';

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
  await page.getByRole('button',{name:'写随笔'}).click();
  await page.locator('textarea').fill('雨停时去了公园');
  await expect.poll(()=>entries.size).toBe(1);
  await page.locator('textarea').fill('雨停时去了公园。');
  await page.locator('textarea').press('Escape');
  await expect(page).toHaveURL(/mode=new/);
  await page.locator('textarea').press('ControlOrMeta+Enter');
  await expect(page).not.toHaveURL(/mode=new/);
  await expect(page.getByRole('button',{name:'编辑随笔'})).toBeVisible();
  await page.getByRole('link',{name:'返回随笔列表'}).click();
  await page.getByRole('link',{name:/雨停时去了公园/}).click();
  await expect(page.getByText('雨停时去了公园。',{exact:true})).toBeVisible();
});

test('重新编辑随笔时恢复各模式的滚动位置',async({page})=>{
  const body=Array.from({length:100},(_,i)=>'第 '+i+' 段随笔').join('\n\n');
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await page.route('**/api/journal*',route=>{
    expect(route.request().method()).toBe('GET');
    return route.fulfill({json:{title:'长随笔',body,revision:'saved'}});
  });
  await page.goto('/journal?doc=long-entry');
  const edit=page.getByRole('button',{name:'编辑随笔'});
  const done=page.getByRole('button',{name:'完成',exact:true});
  const mode=(name:string)=>page.getByRole('button',{name,exact:true});
  const pageTop=()=>page.evaluate(()=>window.scrollY);
  await edit.click();
  await expect(mode('粗体')).toBeEnabled();
  await page.evaluate(()=>new Promise<void>(resolve=>{
    window.addEventListener('scroll',()=>resolve(),{once:true});
    window.scrollTo(0,900);
  }));
  await expect.poll(pageTop).toBe(900);
  await mode('源码').click();
  const source=page.getByRole('textbox',{name:'随笔正文'});
  await expect.poll(()=>source.evaluate(element=>element.scrollHeight<=element.clientHeight+1&&element.clientHeight>600)).toBe(true);
  await page.evaluate(()=>new Promise<void>(resolve=>{
    window.addEventListener('scroll',()=>resolve(),{once:true});
    window.scrollTo(0,600);
  }));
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
  await page.route('**/api/journal*',route=>route.request().method()==='POST'
    ?route.fulfill({status:409,json:{error:'随笔已在其他页面修改'}})
    :route.fulfill({json:{title:'长随笔',body:remote,revision:'saved'}}));
  await page.goto('/journal?doc=long-entry');
  const divider=page.getByRole('separator',{name:'调整目录宽度'});
  const width=()=>page.locator('.toc-slot').evaluate(el=>el.clientWidth);
  await expect(divider).toBeVisible();
  const initial=await width();
  await divider.press('ArrowLeft');
  await expect.poll(width).toBeGreaterThan(initial);
  const changed=await width();
  const pane=page.locator('.journal-reading');
  await pane.evaluate(el=>el.scrollTo({top:1350,behavior:'instant'}));
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('wiki.readingPosition.journal:long-entry'))).not.toBeNull();
  await page.reload();
  await expect.poll(()=>pane.evaluate(el=>el.scrollTop)).toBeCloseTo(1350,0);
  expect(await width()).toBe(changed);
  const link=await page.getByRole('link',{name:'章节 48',exact:true}).getAttribute('href');
  await page.goto('/'+link);
  await expect(page.getByRole('heading',{name:'章节 48',exact:true})).toBeInViewport();
  await page.setViewportSize({width:600,height:800});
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
  await page.route('**/api/journal*',route=>{
    if(route.request().method()==='POST'){
      const next=route.request().postDataJSON();
      saved={title:next.title,body:next.body,revision:'r2'};
      return route.fulfill({json:saved});
    }
    return route.fulfill({json:saved});
  });
  await page.goto('/journal?doc=long-entry');
  await page.getByRole('button',{name:'编辑随笔'}).click();
  await expect(page.getByRole('button',{name:'粗体',exact:true})).toBeEnabled();

  await page.evaluate(()=>window.scrollTo(0,1000));
  const topBox=(await page.locator('.editor-sticky-top').boundingBox())!;
  const bottomBox=(await page.locator('.editor-sticky-bottom').boundingBox())!;
  expect(topBox.y).toBeGreaterThanOrEqual(0);
  expect(topBox.y).toBeLessThan(5);
  expect(bottomBox.y+bottomBox.height).toBeGreaterThan(790);

  await page.evaluate(()=>window.scrollTo(0,0));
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
  await page.route('**/api/journal*',route=>route.fulfill({json:{title:'',body:'',revision:''}}));
  await page.goto('/journal?doc=11111111-1111-1111-1111-111111111111&mode=new');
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
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'返回'}).click();
  await expect(page).toHaveURL(/\/journal$/);
});

test('随笔编辑态实时显示目录且背景仍铺满视口',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}}}));
  await page.route('**/api/journal*',route=>route.fulfill({json:{title:'带目录随笔',body:'## 晨间\n\n第一段\n\n## 晚间\n\n第二段',revision:'r1'}}));
  await page.goto('/journal?doc=11111111-1111-1111-1111-111111111111');
  await page.getByRole('button',{name:'编辑随笔'}).click();
  const toc=page.locator('.page-toc');
  await expect(toc).toBeVisible();
  await expect(toc.locator('.toc-links button')).toHaveText(['晨间','晚间']);
  const pageRect=(await page.locator('.note-page.reader').boundingBox())!;
  expect(pageRect.y+pageRect.height).toBeGreaterThanOrEqual(899);
});
