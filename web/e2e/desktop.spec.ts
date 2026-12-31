import {test,expect} from '@playwright/test';

test('桌面端重开窗口恢复阅读标签，未保存的编辑阻止退出',async({page,context})=>{
  // Supply only the marker injected by the shell. All data stays in this fixture.
  await context.addInitScript(()=>{Object.assign(window,{wikiDesktop:true});});
  await context.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/library')return route.fulfill({json:{
      root:'/fixture',topics:[],cards:{test01:'wiki/cards/test01.md'},summaries:{},snapshots:{},
      documents:[{doc_id:'test01',doc_type:'user_note',title:'桌面测试',source:'source/notes/test.md',topics:[],related_to:[]}]
    }});
    return route.fulfill({json:[]});
  });
  await context.route('**/source/notes/test.md',route=>route.fulfill({body:'重开后看到的正文'}));
  await page.goto('/doc/test01?view=source');
  await expect(page.getByText('重开后看到的正文')).toBeVisible();
  await page.close();
  const next=await context.newPage();
  await next.goto('/');
  await expect(next).toHaveURL(/doc\/test01\?view=source/);
  await expect(next.getByText('重开后看到的正文')).toBeVisible();
  await next.evaluate(()=>window.dispatchEvent(new Event('wiki-desktop-search')));
  await expect(next.getByPlaceholder('搜索全库资料…')).toBeFocused();
  await next.keyboard.press('Escape');
  await next.goto('/note-new');
  const quit=()=>next.evaluate(()=>Reflect.get(window,'wikiQuitState')());
  const title=next.getByLabel('标题（可选）');
  await expect(title).toBeVisible();
  await expect.poll(quit).toBe('ready');
  await title.fill('未填写正文的草稿');
  await expect.poll(quit).toBe('dirty');
});
