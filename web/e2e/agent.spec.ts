import {expect,test} from '@playwright/test';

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
