import {test,expect} from '@playwright/test';

test.beforeEach(async({page})=>{
  const note={doc_type:'user_note',related_to:[],ingested_at:'2026-10-04',updated_at:'2026-10-08'};
  const documents=[
    {...note,doc_id:'read01',title:'分词实验 '+'LongTitle'.repeat(12),source:'source/notes/read.md',topics:['nlp']},
    {...note,doc_id:'todo01',title:'零散想法',source:'source/notes/todo.md',topics:[]},
  ];
  await page.route('**/api/library',route=>route.fulfill({json:{root:'/fixture',documents,
    topics:[{slug:'nlp',description:'自然语言处理：分词'}],
    cards:{read01:'wiki/cards/read01.md',todo01:'wiki/cards/todo01.md'},summaries:{},snapshots:{}}}));
  await page.route('**/wiki/cards/*.md',route=>route.fulfill({body:'## 摘要\n\n资料正文',contentType:'text/plain'}));
  await page.route('**/api/annotations?*',route=>route.fulfill({json:[]}));
  await page.route('**/api/search?*',route=>{
    const q=new URL(route.request().url()).searchParams.get('q');
    return route.fulfill({json:{results:q==='词典'?[{doc_id:'read01',score:1,snippet:'词典匹配',highlights:[[0,2]]}]:[]}});
  });
  await page.goto('/');
});

test('无阅读记录时首页展示最近更新，桌面和窄屏都能切换列表',async({page})=>{
  const main=page.getByRole('main');
  await expect(main.getByRole('heading',{name:'知识总览',level:1})).toBeVisible();
  await expect(main.getByRole('button',{name:'最近更新'})).toHaveAttribute('aria-pressed','true');
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:820});
    await main.getByRole('button',{name:'最近更新'}).click();
    await expect(main.getByRole('link',{name:/分词实验/})).toBeVisible();
    await expect(main.getByRole('link',{name:'全部资料'})).toBeInViewport({ratio:1});
    expect(await main.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await main.getByRole('button',{name:'主题',exact:true}).click();
    await expect(main.getByRole('link',{name:/自然语言处理/})).toHaveAttribute('href','/topic/nlp');
    await expect(main.getByRole('link',{name:/分词实验/})).toHaveCount(0);
  }
});

test('点击首页全部资料会展开桌面资料列表',async({page})=>{
  await page.getByRole('link',{name:'全部资料'}).click();
  const list=page.getByRole('region',{name:'资料列表'});
  await expect(list.getByRole('link',{name:/分词实验/})).toBeVisible();
  await expect(list.getByRole('link',{name:/零散想法/})).toBeVisible();
});

test('窄屏打开资料使用短链接，浏览器后退和刷新后返回列表都保留筛选',async({page})=>{
  await page.setViewportSize({width:390,height:820});
  await page.goto('/notes?topic=nlp&q=词典&sort=title');
  const list=page.getByRole('region',{name:'资料列表'});
  const result=list.getByRole('link',{name:/分词实验/});
  const checkFilters=async()=>{
    await expect(list.getByRole('heading',{level:2,name:/笔记/})).toBeVisible();
    await expect(list.getByRole('searchbox')).toHaveValue('词典');
    await expect(list.getByLabel('按主题筛选')).toHaveValue('nlp');
    await expect(list.getByText('标题排序',{exact:true})).toHaveAttribute('aria-pressed','true');
    await expect(result).toHaveAttribute('href','/doc/read01');
  };
  await checkFilters();
  await result.click();
  await expect(page).toHaveURL('/doc/read01');
  await page.goBack();
  await checkFilters();
  await page.goForward();
  await expect(page).toHaveURL('/doc/read01');
  await page.reload();
  await expect(page.getByText('资料正文',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'列表',exact:true}).click();
  await checkFilters();
});

test('关闭最后一篇资料后，首页仍能反复打开全部资料并搜索',async({page})=>{
  await page.getByRole('link',{name:/零散想法/}).click();
  await page.getByRole('button',{name:/关闭 .*零散想法/}).click();
  const list=page.getByRole('region',{name:'资料列表'});
  for(let i=0;i<2;i++){
    await page.getByRole('link',{name:'全部资料'}).click();
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
  }
  const input=page.getByRole('searchbox',{name:'搜索知识库'});
  await page.keyboard.press('/');
  await expect(input).toBeFocused();
  await input.fill('词典');
  await input.press('Enter');
  await expect(list.getByRole('searchbox')).toHaveValue('词典');
  await expect(list.getByRole('link',{name:/分词实验/})).toBeVisible();
  await expect(list.getByRole('link',{name:/零散想法/})).toHaveCount(0);
  await list.getByRole('link',{name:/分词实验/}).click();
  await expect(page.getByRole('tab',{name:/分词实验/})).toBeVisible();
});

test('桌面工作台入口在侧栏，增减标签时阅读工具栏位置不变',async({page})=>{
  const rail=page.getByRole('navigation',{name:'模块切换'});
  await expect(rail.getByRole('link',{name:'工作台'})).toHaveAttribute('href','/agent');
  await expect(page.locator('.module-bar')).toHaveCount(0);
  expect((await page.getByRole('main').boundingBox())!.y).toBeCloseTo(0,0);
  await page.getByRole('link',{name:/零散想法/}).click();
  const bar=page.locator('.reader-bar:visible');
  const tabs=page.getByRole('tablist',{name:'打开的资料'});
  await expect(tabs.getByRole('tab',{name:/零散想法/})).toBeVisible();
  const toolbarY=(await bar.boundingBox())!.y;
  expect(toolbarY).toBeGreaterThan(0);
  await tabs.getByRole('button',{name:'新建标签页'}).click();
  await page.getByRole('textbox',{name:'快速跳转'}).fill('词典');
  await page.getByRole('option',{name:/分词实验/}).click();
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await expect(bar.getByRole('tablist')).toHaveCount(0);
  const strip=(await tabs.boundingBox())!;
  expect((await bar.boundingBox())!.y).toBeGreaterThanOrEqual(strip.y+strip.height-1);
  expect((await bar.boundingBox())!.y).toBeCloseTo(toolbarY,0);
  await tabs.getByRole('tab',{name:/零散想法/}).hover();
  await tabs.getByRole('button',{name:/关闭 .*零散想法/}).click();
  await expect(tabs.getByRole('tab',{name:/分词实验/})).toBeVisible();
  expect((await bar.boundingBox())!.y).toBeCloseTo(toolbarY,0);
  await tabs.getByRole('button',{name:/关闭 .*分词实验/}).click();
  await expect(tabs).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'知识总览'})).toBeVisible();
  await expect(page.getByRole('region',{name:'最近阅读'}).getByRole('link',{name:/分词实验/})).toBeVisible();
});

test('桌面长标题不会挤掉操作，滚动时保留标签栏',async({page})=>{
  await page.route('**/wiki/cards/read01.md',route=>route.fulfill({
    body:'## 实验方法\n\n'+'观察分词边界与匹配结果。\n\n'.repeat(70),contentType:'text/plain',
  }));
  await page.goto('/doc/read01');
  await expect(page.getByRole('heading',{name:'实验方法'})).toBeVisible();
  const bar=page.locator('.reader-bar');
  const tabs=page.getByRole('tablist',{name:'打开的资料'});
  const tab=tabs.getByRole('tab');
  const close=tabs.getByRole('button',{name:/关闭 卡片/});
  const add=tabs.getByRole('button',{name:'新建标签页'});
  const tools=bar.getByRole('toolbar');
  for(const width of [761,1024,1920]){
    await page.setViewportSize({width,height:840});
    await expect(close).toBeInViewport({ratio:1});
    await expect(add).toBeInViewport({ratio:1});
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(52);
    const nav=(await bar.getByRole('navigation').boundingBox())!;
    expect((await tools.boundingBox())!.x).toBeGreaterThanOrEqual(nav.x+nav.width);
    const boxes=await Promise.all([tab,close,add].map(el=>el.boundingBox()));
    boxes.slice(1).forEach((box,i)=>expect(box!.x).toBeGreaterThanOrEqual(boxes[i]!.x+boxes[i]!.width-1));
  }
  const pane=page.getByRole('region',{name:'阅读区域'});
  await pane.evaluate(el=>el.scrollTo({top:800,behavior:'instant'}));
  await expect(bar).not.toBeInViewport();
  expect((await pane.boundingBox())!.y).toBeCloseTo((await tabs.boundingBox())!.height,0);
  await page.mouse.move(520,10);
  await expect(tab).toBeInViewport({ratio:1});
});

test('窄屏最近阅读的长标题、进度和日期互不遮挡',async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.evaluate(()=>{
    localStorage.setItem('wiki.recentReads',JSON.stringify([{doc_id:'read01',view:'source',at:'2020-01-01T00:00:00Z'}]));
    localStorage.setItem('wiki.readingPosition.doc:read01:source',JSON.stringify({fraction:0.75}));
  });
  await page.reload();
  const row=page.getByRole('region',{name:'最近阅读'}).getByRole('link',{name:/分词实验/});
  await expect(row.getByText('75%')).toBeVisible();
  await expect(row.getByText('2020.01.01')).toBeInViewport({ratio:1});
  const [title,progress,date]=await row.locator('.home-title,.home-progress,time').evaluateAll(
    nodes=>nodes.map(node=>node.getBoundingClientRect().toJSON()));
  expect(title.right).toBeLessThanOrEqual(progress.left);
  expect(progress.right).toBeLessThanOrEqual(date.left);
});

test('首页就地预览搜索结果，Esc 恢复待整理列表，回车打开完整搜索',async({page})=>{
  const pending=page.getByRole('button',{name:'待整理'});
  const input=page.getByRole('searchbox',{name:'搜索知识库'});
  const draft=page.getByRole('link',{name:/零散想法/});
  await pending.click();
  await expect(draft).toBeVisible();
  await input.fill('词典');
  await expect(page.getByRole('link',{name:/分词实验/})).toBeVisible();
  await expect(draft).toHaveCount(0);
  await expect(page).toHaveURL('/');
  await input.press('Escape');
  await expect(input).toHaveValue('');
  await expect(pending).toHaveAttribute('aria-pressed','true');
  await expect(draft).toBeVisible();
  await input.fill('词典');
  await input.press('Enter');
  await expect(page).toHaveURL(url=>url.pathname==='/library'&&url.searchParams.get('q')==='词典');
  const list=page.getByRole('region',{name:'资料列表'});
  await expect(list.getByRole('link',{name:/分词实验/})).toBeVisible();
  await expect(list.getByRole('link',{name:/零散想法/})).toHaveCount(0);
});

test('四种列表的标题、搜索和排序对齐，筛选弹层不挤动正文',async({page})=>{
  await page.route('**/api/journal*',route=>route.fulfill({json:[]}));
  const rail=page.getByRole('navigation',{name:'快捷导航'});
  const checkPosition=async(side:'left'|'right')=>{
    await expect.poll(()=>page.locator('.list-filters:popover-open').evaluate((menu,edge)=>{
      const button=menu.previousElementSibling!.getBoundingClientRect();
      const rect=menu.getBoundingClientRect();
      return [Math.round(rect[edge]-button[edge]),Math.round(rect.top-button.bottom)];
    },side)).toEqual([0,6]);
  };
  let height;
  for(const name of ['外部资料','专题文章','笔记','随笔']){
    await (name==='随笔'?page.getByRole('navigation',{name:'模块切换'}):rail).getByRole('link',{name,exact:true}).click();
    const head=page.locator('.list-head');
    await expect(head.getByRole('heading',{name,exact:true})).toBeVisible();
    await expect(head.getByRole('searchbox')).toBeVisible();
    const sort=head.getByRole('button',{name:'排序',exact:true});
    await sort.click();
    await checkPosition('right');
    const options=head.getByRole('group',{name:'排列方式'});
    await expect(options.getByRole('button',{name:'最近更新'})).toHaveAttribute('aria-pressed','true');
    await expect(options.getByText('最近收录')).toHaveCount(name==='随笔'?0:1);
    await options.getByRole('button',{name:'标题排序'}).click();
    await expect(options).toBeHidden();
    await sort.click();
    await expect(options.getByText('标题排序')).toHaveAttribute('aria-pressed','true');
    await page.keyboard.press('Escape');
    await expect(head.locator('[aria-label="记一篇笔记"], [aria-label="写随笔"]')).toHaveCount(0);
    if(name==='随笔')break;
    height??=(await head.boundingBox())!.height;
    expect((await head.boundingBox())!.height).toBe(height);
    await head.getByRole('button',{name:'筛选'}).click();
    await checkPosition('left');
    await expect(head.getByLabel('按主题筛选')).toBeInViewport({ratio:1});
    expect((await head.boundingBox())!.height).toBe(height);
    await page.keyboard.press('Escape');
    await expect(head.getByLabel('按主题筛选')).toBeHidden();
    await expect(head).toBeVisible();
  }
});
