import {expect,test} from '@playwright/test';

test('新建小窗可记笔记或直接收录，提交后进入对应工作台会话',async({page})=>{
  const submissions:string[]=[];
  let libraryReads=0;
  let finish!:()=>void;
  const completed=new Promise<void>(resolve=>{finish=resolve;});
  const session=(done:boolean)=>({
    revision:done?2:1,connected:true,active:done?[]:['saved'],requests:[],
    sessions:[{id:'saved',title:'收录网页',turn_id:'one',updated_at:1,state:done?'completed':'running',checks:done?{ok:true}:undefined}],
    thread:{id:'saved',turns:[{id:'one',status:done?'completed':'inProgress',items:[
      {id:'question',type:'userMessage',content:[{type:'text',text:submissions[0]}]},
      {id:'reply',type:'agentMessage',text:done?'实验方法已整理到知识卡片':'正在核对实验方法'},
    ]}]},
  });
  await page.route('**/api/**',route=>{
    const req=route.request(),url=new URL(req.url());
    const reply=(json:unknown)=>route.fulfill({json});
    switch(url.pathname){
      case '/api/library':
        libraryReads++;
        return reply({root:'/fixture',documents:[],topics:[],cards:{},summaries:{},snapshots:{}});
      case '/api/agent/state':
        expect(url.searchParams.get('thread_id')).toBe('saved');
        if(!url.searchParams.has('after'))return reply(session(false));
        if(url.searchParams.get('after')==='1')return completed.then(()=>reply(session(true)));
        return;
      case '/api/agent/models':return reply({models:[]});
      case '/api/agent/connect':return reply({ok:true});
      case '/api/agent/send':submissions.push(req.postDataJSON().text);return reply({thread_id:'saved'});
      default:return reply([]);
    }
  });
  await page.goto('/library');
  const plus=page.getByRole('button',{name:'新建',exact:true});
  const dialog=page.getByRole('dialog',{name:'新建或收录'});
  const input=dialog.getByRole('textbox',{name:'资料链接'});
  const overlay=page.getByRole('button',{name:'关闭列表浮层'});
  await expect(overlay).toBeVisible();
  await plus.click();
  await expect(dialog).toBeInViewport({ratio:1});
  await expect(dialog.getByRole('tab',{name:'记一篇笔记'})).toHaveAttribute('aria-selected','false');
  await expect(dialog.getByRole('tab',{name:'收录外部资料'})).toHaveAttribute('aria-selected','true');
  await expect(dialog).not.toContainText('提交后自动打开工作台会话');
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(overlay).toBeVisible();
  await expect(plus).toBeFocused();
  await plus.click();
  await dialog.getByRole('button',{name:'取消'}).click();
  await expect(dialog).toBeHidden();
  await expect(overlay).toBeVisible();
  await page.setViewportSize({width:375,height:720});
  await plus.click();
  await expect(dialog).toBeInViewport({ratio:1});
  await expect(input).toBeFocused();
  await input.fill('https://example.org/notes');
  await dialog.getByRole('button',{name:'补充说明'}).click();
  await dialog.getByRole('textbox',{name:'补充说明'}).fill('请关注实验方法');
  expect(submissions).toHaveLength(0);
  const before=libraryReads;
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/agent\?thread=saved$/);
  await expect(page.getByText('正在核对实验方法')).toBeVisible();
  expect(submissions).toEqual([expect.stringMatching(/收录.*https:\/\/example\.org\/notes\n请关注实验方法$/)]);
  finish();
  await expect(page.getByText('实验方法已整理到知识卡片')).toBeVisible();
  await expect.poll(()=>libraryReads).toBe(before+1);
  await expect(page).toHaveURL(/\/agent\?thread=saved$/);
});

test('小窗切换保留两份草稿，保存笔记后原地刷新列表',async({page})=>{
  const writes:unknown[]=[];
  const note={doc_id:'quick1',title:'雨后散步',source:'source/notes/雨后散步-quick1.md',revision:'r1',collections:[]};
  const content='今天走了一条新路线。';
  await page.route('**/api/**',route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path==='/api/library'){
      const documents=writes.length?[{...note,doc_type:'user_note',topics:[],related_to:[],ingested_at:'2026-12-31'}]:[];
      return route.fulfill({json:{root:'/fixture',documents,topics:[],cards:{},summaries:{},snapshots:{}}});
    }
    if(path==='/api/notes'&&req.method()==='POST'){
      writes.push(req.postDataJSON());
      return route.fulfill({json:note});
    }
    throw new Error('Unexpected request: '+path);
  });
  await page.goto('/library?type=user_note');
  await expect(page.getByRole('region',{name:'资料列表'})).toBeVisible();
  const original=page.url();
  await page.getByRole('button',{name:'新建',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'新建或收录'});
  const link=dialog.getByRole('textbox',{name:'资料链接'});
  const noteTab=dialog.getByRole('tab',{name:'记一篇笔记'});
  const title=dialog.getByRole('textbox',{name:'标题（可选）'});
  const body=dialog.getByRole('textbox',{name:'正文',exact:true});
  await link.fill('https://example.org/walk');
  const originalTabY=(await noteTab.boundingBox())!.y;
  await noteTab.click();
  await expect(noteTab).toHaveAttribute('aria-selected','true');
  await expect(page).toHaveURL(original);
  await title.fill(note.title);
  await body.fill(content);
  expect((await noteTab.boundingBox())!.y).toBeCloseTo(originalTabY,0);
  await dialog.getByRole('tab',{name:'收录外部资料'}).click();
  await expect(link).toHaveValue('https://example.org/walk');
  await noteTab.click();
  await expect(title).toHaveValue(note.title);
  await expect(body).toHaveValue(content);
  await page.setViewportSize({width:375,height:720});
  await expect(dialog).toBeInViewport({ratio:1});
  await expect(dialog.getByRole('button',{name:'保存笔记'})).toBeInViewport({ratio:1});
  await page.setViewportSize({width:1280,height:720});
  expect(writes).toHaveLength(0);
  await dialog.getByRole('button',{name:'保存笔记'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region',{name:'资料列表'}).getByRole('heading',{name:note.title})).toBeVisible();
  expect(writes).toEqual([expect.objectContaining({title:note.title,content})]);
  await expect(page).toHaveURL(original);
});

test('queue, steer, references and diff feedback stay in the current conversation',async({page})=>{
  const actions:Record<string,string>[]=[];
  await page.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url());
    const reply=(json:unknown)=>route.fulfill({json});
    switch(url.pathname){
      case '/api/library':return reply({root:'/fixture',documents:[{doc_id:'doc1',title:'任务调度',doc_type:'user_note',source:'source/notes/test.md',topics:[],collections:['工作台'],related_to:[],ingested_at:'2026-11-15'}],topics:[],cards:{},summaries:{},snapshots:{}});
      case '/api/agent/state':
        if(url.searchParams.has('after'))return;
        return reply({revision:1,connected:true,active:['a'],sessions:[
          {id:'a',title:'检查任务队列',state:'running',turn_id:'one',updated_at:1},
          {id:'b',title:'确认范围',state:'waiting',updated_at:1},
          {id:'c',title:'调研记录',state:'completed',pinned:true,unread:true,updated_at:1}],
          queue:[{id:'q1',text:'查看日志'},{id:'q2',text:'补充测试'}],requests:[],
          thread:{id:'a',turns:[{id:'one',status:'inProgress',items:[{type:'fileChange',id:'e',status:'completed',changes:[{path:'a.py',diff:'@@ -3 +3 @@\n-old\n+new'}]}]}]}});
      case '/api/search':return reply({results:[{doc_id:'doc1'}]});
      case '/api/agent/files':return reply({entries:[{path:'a.py',name:'a.py',kind:'file'}]});
      case '/api/agent/file':return reply({kind:'code',name:'a.py',path:'a.py',content:'new',language:'python'});
      case '/api/agent/models':return reply({models:[]});
      case '/api/agent/connect':return reply({ok:true});
      case '/api/agent/queue':actions.push(req.postDataJSON());return reply({ok:true});
      default:throw Error(url.pathname);
    }
  });
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/agent?thread=a');
  const input=page.locator('#agent-text');
  await expect(page.getByText('等待回复',{exact:true})).toBeVisible();
  await expect(page.locator('.session-unread')).toHaveCount(1);
  await page.getByLabel('下移').first().click();
  await expect.poll(()=>actions[0]).toMatchObject({action:'move',id:'q1',target:'q2'});
  await input.fill('@');
  await page.getByRole('option',{name:/任务调度/}).click();
  await input.press('Enter');
  await expect.poll(()=>actions[1]).toMatchObject({action:'add',thread_id:'a',text:expect.stringContaining('doc1')});
  await input.fill('补充限制');
  await input.press('Control+Enter');
  await expect.poll(()=>actions[2]).toMatchObject({action:'steer',turn_id:'one',text:'补充限制'});
  await page.getByRole('button',{name:'打开文件栏'}).click();
  await page.locator('.file-tree-section').last().getByRole('button',{name:'a.py'}).dragTo(input);
  await expect(input).toHaveValue(/文件 a.py/);
  await input.fill('');
  await page.locator('.file-tree-section').first().getByRole('button').click();
  await page.getByRole('button',{name:'评论 新 L3'}).click();
  await page.getByLabel('意见 1').fill('恢复默认值');
  await page.getByText('将 1 条意见加入输入框').click();
  await expect(input).toHaveValue(/第 1 轮 · a.py · 新 L3 \+new.*恢复默认值/s);
  await page.getByRole('button',{name:'文件',exact:true}).click();
  await page.locator('.file-code-table').getByText('new',{exact:true}).dblclick();
  await page.getByText('引用选区到对话').click();
  await expect(input).toHaveValue(/来自 a.py.*new/s);
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'关闭文件栏',exact:true}).click();
  await expect(page.getByText('排队',{exact:true})).toBeInViewport();
});

test('工作台收放侧栏及窄屏时，左上角只显示返回 Wiki 图标，顶栏按钮不重叠',async({page})=>{
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url());
    const reply=(json:unknown)=>route.fulfill({json});
    switch(url.pathname){
      case '/api/library':return reply({root:'/fixture',requires_login:true,documents:[],topics:[],cards:{},summaries:{},snapshots:{}});
      case '/api/agent/state':
        if(url.searchParams.has('after'))return;
        return reply({revision:1,connected:false,connection_error:'服务暂不可用，请检查连接',sessions:[],active:[],requests:[]});
      case '/api/agent/connect':return reply({ok:true});
      case '/api/agent/models':return reply({models:[]});
      default:return reply([]);
    }
  });
  const button=(name:string|RegExp)=>page.getByRole('button',{name,exact:true});
  const back=page.getByRole('link',{name:'返回 Wiki',exact:true});
  const newSession=page.getByRole('link',{name:'新建会话',exact:true});
  async function check(toggle:string){
    const {width}=page.viewportSize()!;
    await expect(back).toHaveCount(1);
    await expect(back).toHaveAttribute('title','返回 Wiki');
    await expect(back).toHaveAttribute('href','/');
    await expect(back).toHaveText('');
    await expect(back.locator('svg')).toHaveCount(1);
    await expect(page.getByRole('navigation',{name:'模块切换'})).toHaveCount(0);
    const controls=[back,button(toggle),button('重新连接'),button('打开文件栏'),button('退出登录'),button(/^主题：/)];
    if(toggle==='收起侧边栏'){
      await expect(newSession).toBeInViewport({ratio:1});
      const icon=(await back.boundingBox())!,session=(await newSession.boundingBox())!;
      expect(session.y+session.height/2).toBeCloseTo(icon.y+icon.height/2,0);
      controls.splice(1,0,newSession);
    }
    let end=0;
    for(const control of controls){
      await expect(control).toBeInViewport({ratio:1});
      const box=(await control.boundingBox())!;
      if(control===back)expect(box.x).toBeLessThanOrEqual(12);
      expect(box.x).toBeGreaterThanOrEqual(end);
      expect(box.y+box.height).toBeLessThanOrEqual(48);
      end=box.x+box.width;
    }
    expect(width-end).toBeLessThanOrEqual(12);
  }
  await page.setViewportSize({width:1280,height:800});
  await page.goto('/agent');
  await check('收起侧边栏');
  await button('收起侧边栏').click();
  await check('展开侧边栏');
  await button('展开侧边栏').click();
  await check('收起侧边栏');
  for(const width of [375,320]){
    await page.setViewportSize({width,height:720});
    await check('历史');
  }
  await button('历史').click();
  await expect(page.locator('#agent-history').getByRole('link',{name:'返回 Wiki'})).toBeVisible();
  await back.click();
  await expect(page).toHaveURL('/');
});
