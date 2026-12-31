import {test,expect} from '@playwright/test';

test.beforeEach(async({page})=>{
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(route.request().method()!=='GET')throw new Error('Reader test must not write');
    if(path==='/api/library')return route.fulfill({json:{root:'/fixture',documents:[{doc_id:'test01',title:'Figure test',doc_type:'user_note',source:'source/notes/test.md',topics:[],related_to:[],ingested_at:'2026-11-15'}],topics:[],cards:{test01:'wiki/cards/test01-test.md'},summaries:{},snapshots:{}}});
    if(path==='/api/agent/state')return route.fulfill({json:{revision:1,connected:false,active:null,sessions:[],requests:[]}});
    if(path.startsWith('/api/annotations')||path==='/api/summaries/recent')return route.fulfill({json:[]});
    if(path==='/api/search')return route.fulfill({json:{results:[]}});
    throw new Error(`Unexpected request: ${path}`);
  });
});

test('figure panels share a row on wide screens and wrap without overflow on narrow screens',async({page})=>{
  const source='![Left](/left.svg) ![Middle](/middle.svg) ![Right](/right.svg)\n\nFigure 2: Shared caption.\n\n![Separate](/separate.svg)';
  await page.route('**/wiki/cards/test01-test.md',route=>route.fulfill({body:source,contentType:'text/plain'}));
  await page.route('**/*.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="lightblue"/></svg>'}));
  await page.setViewportSize({width:1600,height:1000});
  await page.goto('/doc/test01');
  const panels=page.locator('.prose .image-group > img');
  await expect(panels).toHaveCount(3);
  await expect.poll(()=>panels.evaluateAll(images=>images.every(img=>(img as HTMLImageElement).complete))).toBe(true);
  const wide=await panels.evaluateAll(images=>images.map(img=>({x:img.getBoundingClientRect().x,y:img.getBoundingClientRect().y})));
  expect(wide[1].x).toBeGreaterThan(wide[0].x);expect(wide[2].x).toBeGreaterThan(wide[1].x);
  expect(wide[1].y).toBeCloseTo(wide[0].y);expect(wide[2].y).toBeCloseTo(wide[0].y);
  await expect(page.locator('.image-group + p')).toHaveText('Figure 2: Shared caption.');
  await expect(page.locator('.prose p:not(.image-group) > img')).toHaveCount(1);
  await page.setViewportSize({width:390,height:900});
  await expect.poll(()=>panels.evaluateAll(images=>images[1].getBoundingClientRect().y>images[0].getBoundingClientRect().y)).toBe(true);
  expect(await page.locator('.image-group').evaluate(group=>group.scrollWidth<=group.clientWidth)).toBe(true);
});

test('interactive embeds isolate scripts, resize and retain failed references',async({page})=>{
  const source=['slider','../other','missing'].map(name=>'\x60\x60\x60interactive\n'+name+'\n\x60\x60\x60').join('\n\n');
  await page.route('**/wiki/cards/test01-test.md',route=>route.fulfill({body:source,contentType:'text/plain'}));
  await page.route('**/wiki/figures/test01/missing.html',route=>route.fulfill({status:404}));
  await page.route('**/wiki/figures/test01/slider.html',route=>route.fulfill({contentType:'text/plain',body:`
    <input type="range" oninput="document.body.style.height=this.value*4+'px'">
    <output></output><script>
      try { parent.document.title='unsafe' } catch { document.querySelector('output').textContent='isolated' }
      fetch('/api/library').catch(()=>document.querySelector('output').textContent+=' offline')
    </script>`}));
  await page.goto('/doc/test01');
  const frame=page.locator('iframe.interactive-embed');
  await expect(frame).toHaveCount(1);
  await expect(frame.contentFrame().locator('output')).toHaveText('isolated offline');
  await expect(frame).toHaveAttribute('height','48');
  await frame.contentFrame().getByRole('slider').press('End');
  await expect(frame).toHaveAttribute('height','416');
  await expect(page.locator('.interactive-error')).toHaveCount(2);
  await expect(page.locator('code.language-interactive')).toHaveCount(2);
  await page.getByRole('link',{name:'知识总览'}).click();
  await expect(frame).toHaveCount(0);
});

test('embeds receive the latest sibling state and track reader appearance without resetting',async({page})=>{
  const source=['control','result'].map(name=>'\x60\x60\x60interactive\n'+name+'\n\x60\x60\x60').join('\n\n');
  await page.route('**/wiki/cards/test01-test.md',route=>route.fulfill({body:source,contentType:'text/plain'}));
  await page.route('**/wiki/figures/test01/control.html',route=>route.fulfill({body:`
    <button onclick="wikiPublish(6)">移动</button>
    <script>addEventListener('wiki-ready',()=>wikiPublish(5))</script>`}));
  let release!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve});
  await page.route('**/wiki/figures/test01/result.html',async route=>{
    await wait;
    await route.fulfill({body:`<output></output><script>
      addEventListener('wiki-state',({detail})=>{
        document.querySelector('output').textContent=detail.name+' '+detail.value;
      });
    </script>`});
  });
  await page.goto('/doc/test01',{waitUntil:'domcontentloaded'});
  const control=page.frameLocator('iframe[title=control]');
  const result=page.frameLocator('iframe[title=result]');
  await expect(control.locator('html')).toHaveAttribute('data-theme','light');
  release();
  await expect(result.locator('output')).toHaveText('control 5');
  await control.getByRole('button').click();
  await expect(result.locator('output')).toHaveText('control 6');
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await expect(result.locator('html')).toHaveAttribute('data-theme','dark');
  await page.setViewportSize({width:390,height:844});
  const size=await page.locator('.prose').first().evaluate(el=>getComputedStyle(el).fontSize);
  await expect(result.locator('html')).toHaveCSS('font-size',size);
  await expect(result.locator('output')).toHaveText('control 6');
});

test('资料短链接支持刷新、后退和前进',async({page})=>{
  await page.route('**/wiki/cards/test01-test.md',route=>route.fulfill({body:'路由测试正文'}));
  await page.goto('/doc/test01');
  await expect(page.getByText('路由测试正文',{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByText('路由测试正文',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:'知识总览'}).click();
  await expect(page).toHaveURL('/');
  await page.goBack();
  await expect(page.getByText('路由测试正文',{exact:true})).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading',{name:'知识总览'})).toBeVisible();
});
