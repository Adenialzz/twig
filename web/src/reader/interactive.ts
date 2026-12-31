const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";
// srcdoc 使用独立来源。每个组件只与本次正文实例的专属端口通信。
const bridge=`<style>
body{color:var(--wiki-ink);accent-color:var(--wiki-accent)}
button,input,select,textarea{font:inherit}
</style><script>
addEventListener('message',function connect(event){
  if(event.source!==parent||event.data!=='wiki-connect'||!event.ports.length)return;
  removeEventListener('message',connect);
  const port=event.ports[0],root=document.documentElement;
  window.wikiPublish=value=>port.postMessage({type:'state',value});
  port.onmessage=({data})=>{
    if(data.type==='theme'){
      root.dataset.theme=data.scheme;
      root.style.colorScheme=data.scheme;
      root.style.fontFamily=data.family;
      root.style.fontSize=data.size;
      for(const [key,value] of Object.entries(data.colors))root.style.setProperty('--wiki-'+key,value);
      dispatchEvent(new Event('wiki-theme'));
    }else if(data.type==='state'){
      dispatchEvent(new CustomEvent('wiki-state',{detail:data}));
    }
  };
  let height=0;
  function measure(){
    const next=Math.ceil(root.getBoundingClientRect().height);
    if(next===height)return;
    height=next;
    port.postMessage({type:'height',height});
  }
  new ResizeObserver(measure).observe(root);
  measure();
  dispatchEvent(new Event('wiki-ready'));
});
</script>`;

function appearance(root:HTMLElement){
  const style=getComputedStyle(root);
  const colors=Object.fromEntries(['bg','bg-elev','ink','ink-2','ink-3','line-strong','accent','code-bg']
    .map(key=>[key,style.getPropertyValue('--'+key)]));
  return {type:'theme',scheme:style.colorScheme,family:style.fontFamily,size:style.fontSize,colors};
}

export function mountInteractive(root:HTMLElement,docId:string){
  const blocks=root.querySelectorAll<HTMLElement>('pre > code.language-interactive');
  if(!blocks.length)return;
  const controller=new AbortController();
  const ports=new Set<MessagePort>();
  const latest=new Map<string,unknown>();
  const refresh=()=>{
    const theme=appearance(root);
    for(const port of ports)port.postMessage(theme);
  };
  const observer=new MutationObserver(refresh);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','style','class']});
  const {signal}=controller;
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change',refresh,{signal});
  window.addEventListener('resize',refresh,{signal});

  function connect(frame:HTMLIFrameElement,name:string){
    const {port1,port2}=new MessageChannel();
    ports.add(port1);
    port1.onmessage=({data})=>{
      if(data?.type==='height'&&Number.isFinite(data.height)){
        frame.height=String(Math.min(2000,Math.max(48,data.height)));
      }else if(data?.type==='state'){
        const message={type:'state',name,value:data.value};
        latest.set(name,message);
        for(const peer of ports)if(peer!==port1)peer.postMessage(message);
      }
    };
    frame.contentWindow!.postMessage('wiki-connect','*',[port2]);
    port1.postMessage(appearance(root));
    for(const message of latest.values())port1.postMessage(message);
  }
  blocks.forEach(async code=>{
    if(code.closest('.bilingual-source'))return;
    const name=code.textContent.trim();
    const pre=code.parentElement!;
    try {
      if(!/^[a-zA-Z0-9_-]+$/.test(docId)||!/^[-_\p{L}\p{N}]+$/u.test(name))
        throw new Error('请填写单个组件名，省略路径和扩展名');
      const response=await fetch(`/wiki/figures/${docId}/${encodeURIComponent(name)}.html`,{signal:controller.signal});
      if(!response.ok)throw new Error(`${name}.html（HTTP ${response.status}）`);
      const html=await response.text();
      if(controller.signal.aborted)return;
      const frame=document.createElement('iframe');
      frame.className='interactive-embed';
      frame.title=name;
      frame.height='320';
      frame.setAttribute('sandbox','allow-scripts');
      frame.referrerPolicy='no-referrer';
      frame.srcdoc=`<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">${bridge}${html}`;
      frame.addEventListener('load',()=>connect(frame,name),{once:true,signal});
      pre.replaceWith(frame);
    }catch(error){
      if(controller.signal.aborted)return;
      const message=document.createElement('p');
      message.className='interactive-error';
      message.setAttribute('role','alert');
      message.textContent='交互组件加载失败：'+(error instanceof Error?error.message:String(error));
      pre.before(message);
    }
  });
  return ()=>{
    controller.abort();
    observer.disconnect();
    for(const port of ports)port.close();
  };
}
