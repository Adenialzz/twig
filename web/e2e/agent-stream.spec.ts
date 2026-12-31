import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {expect,test} from '@playwright/test';

test('Web 与桌面模式通过真实 Python SSE 同步正文和会话名',async({browser})=>{
  const fixture=spawn('uv',['run','python','-m','tests.agent_stream_fixture'],{cwd:'..',stdio:['pipe','pipe','inherit']});
  const exited=once(fixture,'exit');
  const lines=createInterface({input:fixture.stdout});
  const ready=once(lines,'line');
  const pages=await Promise.all([browser.newPage(),browser.newPage()]);
  try{
    const [url]=await Promise.race([ready,exited.then(()=>{throw Error('测试服务启动失败');})]);
    const thread=new URL(url).searchParams.get('thread');
    await pages[1].addInitScript(()=>{window.wikiDesktop=true;});
    const reads=[0,0];
    await Promise.all(pages.map(async(page,i)=>{
      page.on('request',request=>{if(new URL(request.url()).pathname==='/api/agent/state')reads[i]++;});
      const connected=page.waitForResponse(r=>r.url().includes('/api/agent/events?')&&r.ok());
      await page.goto(url);
      await connected;
      await expect(page).toHaveURL(target=>target.pathname==='/agent/'+thread&&!target.search);
      await expect(page.getByText('开始',{exact:true})).toBeVisible();
    }));
    fixture.stdin.write('append\n');
    for(const page of pages)await expect(page.getByText('开始同步',{exact:true})).toBeVisible();
    fixture.stdin.write('rename\n');
    for(const page of pages){
      await expect(page.getByText('同步后的会话名',{exact:true}).first()).toBeVisible();
      await expect(page.getByText('开始同步',{exact:true})).toBeVisible();
    }
    expect(reads).toEqual([1,1]);
  }finally{
    await Promise.all(pages.map(page=>page.close()));
    fixture.stdin.end();
    await exited;
  }
});
