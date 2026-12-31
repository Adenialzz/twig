import {colors} from '../library';
import type {DocumentView, Library} from '../types';

export interface GraphNode {
  id:string; title:string; topic:boolean; slug?:string; description?:string; doc?:DocumentView;
  topics:string[]; color:string; x:number; y:number; vx:number; vy:number; degree:number;
}
export interface GraphEdge {a:GraphNode;b:GraphNode;membership:boolean}
export interface GraphModel {nodes:GraphNode[];edges:GraphEdge[]}
export function createGraph(library:Library):GraphModel {
  // 主题初始排成一圈，周长按主题数量放大，避免标签起步即重叠。
  const radius=Math.max(260,library.topics.length*150/(Math.PI*2));
  const nodes:GraphNode[]=library.topics.map((topic,i)=>{
    const angle=i/library.topics.length*Math.PI*2-Math.PI/2;
    return {id:'topic:'+topic.slug,title:topic.name,topic:true,slug:topic.slug,description:topic.description,topics:[],color:colors[i%colors.length],x:Math.cos(angle)*radius*1.15,y:Math.sin(angle)*radius*.9,vx:0,vy:0,degree:topic.count};
  });
  const topicMap=new Map(nodes.map(n=>[n.slug,n]));
  library.documents.forEach((doc,i)=>{
    const topic=topicMap.get(doc.topics[0]),angle=i*2.39996;
    nodes.push({id:doc.doc_id,title:doc.title,doc,topic:false,topics:doc.topics,color:topic?.color || colors[0],x:(topic?.x || 0)+Math.cos(angle)*80,y:(topic?.y || 0)+Math.sin(angle)*80,vx:0,vy:0,degree:0});
  });
  const byId=new Map(nodes.map(n=>[n.id,n])),seen=new Set<string>(),edges:GraphEdge[]=[];
  nodes.filter(n=>!n.topic).forEach(n=>{
    n.topics.forEach(slug=>{const topic=topicMap.get(slug);if(topic)edges.push({a:n,b:topic,membership:true});});
    n.doc!.related_to.forEach(id=>{
      const other=byId.get(id),key=[n.id,id].sort().join(':');
      if(other&&!seen.has(key)){seen.add(key);edges.push({a:n,b:other,membership:false});n.degree++;other.degree++;}
    });
  });
  return {nodes,edges};
}
export function filterGraph(graph:GraphModel,topic='',matchedIds?:string[],collection='') {
  const inScope=(n:GraphNode)=>!n.topic&&(!topic||n.topics.includes(topic))&&(!collection||!!n.doc?.collections?.includes(collection));
  const byId=new Map(graph.nodes.filter(inScope).map(n=>[n.id,n]));
  const matches=matchedIds?matchedIds.flatMap(id=>byId.get(id)||[]):[...byId.values()];
  const matched=new Set(matches.map(n=>n.id)),ids=new Set(matched);
  if(matchedIds)graph.edges.filter(e=>!e.membership).forEach(e=>{if(matched.has(e.a.id)&&inScope(e.b))ids.add(e.b.id);if(matched.has(e.b.id)&&inScope(e.a))ids.add(e.a.id);});
  graph.nodes.filter(n=>ids.has(n.id)).forEach(n=>n.topics.forEach(slug=>ids.add('topic:'+slug)));
  return {matches,nodes:graph.nodes.filter(n=>ids.has(n.id)),edges:graph.edges.filter(e=>ids.has(e.a.id)&&ids.has(e.b.id))};
}
export function mountCanvas(canvas:HTMLCanvasElement,graph:GraphModel,onSelect:(id?:string)=>void) {
  const ctx=canvas.getContext('2d')!;
  const topics=graph.nodes.filter(n=>n.topic),topicMap=new Map(topics.map(n=>[n.slug,n]));
  const docs=graph.nodes.filter(n=>!n.topic),links=graph.edges.filter(e=>!e.membership);
  const members=new Map(topics.map(t=>[t,docs.filter(n=>n.topics.includes(t.slug!))]));
  let visible=graph.nodes,edges=graph.edges,selected:GraphNode|undefined,hovered:GraphNode|undefined;
  type Point={x:number;y:number};
  let width=0,height=0,scale=1,offset:Point={x:0,y:0},ticks=0,animation=0,dirty=true;
  let drag:{start:Point;last:Point;node?:GraphNode;moved:boolean}|undefined;
  const activePointers=new Map<number,Point>();
  let pinchDist=0;
  let palette={edge:'',edgeActive:'',labelBg:'',labelInk:'',accent:'',surface:''};
  const labelCache=new Map<string,number>();
  function readPalette(){
    const css=getComputedStyle(canvas),token=(name:string)=>css.getPropertyValue(name).trim();
    palette={edge:token('--graph-edge'),edgeActive:token('--graph-edge-active'),labelBg:token('--graph-label-bg'),labelInk:token('--graph-label'),accent:token('--accent'),surface:token('--bg-elev')};
  }
  function measureLabel(text:string,isTopic:boolean){
    const key=(isTopic?'T:':'D:')+text;
    let w=labelCache.get(key);
    if(w===undefined){
      ctx.font=(isTopic?'600 12.5px ':'12px ')+'system-ui,-apple-system,"PingFang SC",sans-serif';
      w=ctx.measureText(text).width+10;
      labelCache.set(key,w);
    }
    return w;
  }
  function scheduleDraw(){
    dirty=true;
    if(!animation)animation=requestAnimationFrame(frame);
  }
  function resize(){const rect=canvas.parentElement!.getBoundingClientRect();width=rect.width;height=rect.height;canvas.width=width*devicePixelRatio;canvas.height=height*devicePixelRatio;ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);scheduleDraw();}
  const screen=(n:GraphNode)=>({x:width/2+offset.x+n.x*scale,y:height/2+offset.y+n.y*scale});
  const world=(x:number,y:number)=>({x:(x-width/2-offset.x)/scale,y:(y-height/2-offset.y)/scale});
  const radius=(n:GraphNode)=>Math.min(1,Math.max(.5,scale*3))*
    (n.topic?Math.min(16,7+Math.sqrt(n.degree)*1.6):Math.min(7,3.5+n.degree*.22));
  function fit(){
    if(!visible.length||!width||!height)return;
    const xs=visible.map(n=>n.x),ys=visible.map(n=>n.y);
    const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
    // 浮动筛选区占据左上角，按可用画布居中。小屏筛选区在画布外。
    const panel=canvas.closest('.graph-view')?.querySelector<HTMLElement>('.library-header');
    const floating=panel&&getComputedStyle(panel).position==='absolute';
    const inset=floating?panel.offsetWidth+panel.offsetLeft:0;
    const tools=floating?100:0;
    scale=Math.max(.02,Math.min(1.6,(width-inset-tools-64)/(right-left+80),(height-108)/(bottom-top+80)));
    offset={x:(inset-tools-(left+right)*scale)/2,y:-12-(top+bottom)/2*scale};
    scheduleDraw();
  }
  function simulate(){
    // 文档受所属主题吸引、彼此排斥并沿关联收缩；主题跟随成员重心移动，主题之间强排斥。
    for(const n of docs){const anchors=n.topics.flatMap(t=>topicMap.get(t)||[]);if(anchors.length){n.vx+=(anchors.reduce((s,t)=>s+t.x,0)/anchors.length-n.x)*.006;n.vy+=(anchors.reduce((s,t)=>s+t.y,0)/anchors.length-n.y)*.006;}}
    for(let i=0;i<docs.length;i++)for(let j=i+1;j<docs.length;j++){const a=docs[i],b=docs[j],dx=a.x-b.x,dy=a.y-b.y,d2=Math.max(80,dx*dx+dy*dy),force=Math.min(1.8,10/d2);a.vx+=dx*force;a.vy+=dy*force;b.vx-=dx*force;b.vy-=dy*force;}
    for(const e of links){const dx=e.b.x-e.a.x,dy=e.b.y-e.a.y,d=Math.hypot(dx,dy)||1,force=(d-85)*.0007;e.a.vx+=dx/d*force;e.a.vy+=dy/d*force;e.b.vx-=dx/d*force;e.b.vy-=dy/d*force;}
    for(const [t,list] of members){if(!list.length)continue;t.vx+=(list.reduce((s,n)=>s+n.x,0)/list.length-t.x)*.03;t.vy+=(list.reduce((s,n)=>s+n.y,0)/list.length-t.y)*.03;}
    for(let i=0;i<topics.length;i++)for(let j=i+1;j<topics.length;j++){const a=topics[i],b=topics[j],dx=a.x-b.x,dy=a.y-b.y,d2=Math.max(100,dx*dx+dy*dy),force=Math.min(2,4000/d2/Math.sqrt(d2));a.vx+=dx*force;a.vy+=dy*force;b.vx-=dx*force;b.vy-=dy*force;}
    graph.nodes.forEach(n=>{n.vx*=.72;n.vy*=.72;if(drag?.node===n)return;n.x+=n.vx;n.y+=n.vy;});
  }
  function draw(){
    const {edge,edgeActive,labelBg,labelInk,accent,surface}=palette;
    ctx.clearRect(0,0,width,height);const focus=selected||hovered,near=focus?new Set([focus.id,...edges.filter(e=>e.a===focus||e.b===focus).map(e=>e.a===focus?e.b.id:e.a.id)]):undefined;
    for(const e of edges){const a=screen(e.a),b=screen(e.b),active=focus&&(e.a===focus||e.b===focus);ctx.globalAlpha=active ? 1 : focus ? .08 : e.membership ? .22 : .38;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.strokeStyle=active?edgeActive:edge;ctx.lineWidth=active ? 1.8 : .8;ctx.setLineDash(e.membership?[2,4]:[]);ctx.stroke();}ctx.setLineDash([]);ctx.globalAlpha=1;
    for(const n of visible){const p=screen(n),dim=near&&!near.has(n.id),r=radius(n);ctx.globalAlpha=dim?.15:1;ctx.beginPath();ctx.arc(p.x,p.y,r,0,Math.PI*2);
      if(n.topic){ctx.fillStyle=surface;ctx.fill();ctx.lineWidth=2.2;ctx.strokeStyle=n.color;ctx.stroke();}else{ctx.fillStyle=n.color;ctx.fill();}
      if(n===focus){ctx.beginPath();ctx.arc(p.x,p.y,r+5,0,Math.PI*2);ctx.strokeStyle=accent;ctx.lineWidth=1.5;ctx.stroke();}}
    ctx.globalAlpha=1;
    // 标签按优先级放置，已占用的区域不再重叠绘制。
    const placed:{l:number;r:number;t:number;b:number}[]=[];
    const candidates=visible.filter(n=>n===focus||(!(near&&!near.has(n.id))&&(n.topic||scale>1.25||!!near)))
      .sort((a,b)=>Number(b===focus)-Number(a===focus)||Number(b.topic)-Number(a.topic)||b.degree-a.degree);
    for(const n of candidates){
      const p=screen(n),r=radius(n),title=n.title.length>22&&n!==focus?n.title.slice(0,21)+'…':n.title;
      const w=measureLabel(title,n.topic),box={l:p.x-w/2,r:p.x+w/2,t:p.y+r+4,b:p.y+r+24};
      if(n!==focus&&(box.l<0||box.r>width||box.b>height))continue;
      if(n!==focus&&placed.some(o=>box.l<o.r&&box.r>o.l&&box.t<o.b&&box.b>o.t))continue;
      const gap=near||scale>1.25 ? 3 : 16;
      placed.push({l:box.l-gap,r:box.r+gap,t:box.t-gap,b:box.b+gap});
      ctx.font=(n.topic?'600 12.5px ':'12px ')+'system-ui,-apple-system,"PingFang SC",sans-serif';
      ctx.fillStyle=labelBg;ctx.beginPath();ctx.roundRect(box.l,box.t,w,20,5);ctx.fill();
      ctx.fillStyle=n===focus?accent:labelInk;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(title,p.x,box.t+10.5);
    }
  }
  const hit=(x:number,y:number)=>[...visible].reverse().find(n=>{const p=screen(n);return Math.hypot(p.x-x,p.y-y)<radius(n)+6;});
  const point=(event:MouseEvent)=>{const r=canvas.getBoundingClientRect();return {x:event.clientX-r.left,y:event.clientY-r.top};};
  canvas.onpointerdown=event=>{
    const p=point(event);
    activePointers.set(event.pointerId,p);
    canvas.setPointerCapture(event.pointerId);
    if(activePointers.size===2){
      const [a,b]=[...activePointers.values()];
      pinchDist=Math.hypot(a.x-b.x,a.y-b.y);
      drag=undefined;
      return;
    }
    drag={start:p,last:p,node:hit(p.x,p.y),moved:false};
  };
  canvas.onpointermove=event=>{
    const p=point(event);
    if(activePointers.has(event.pointerId))activePointers.set(event.pointerId,p);
    if(activePointers.size===2){
      const [a,b]=[...activePointers.values()];
      const dist=Math.hypot(a.x-b.x,a.y-b.y);
      if(pinchDist>0&&dist>0)zoom(dist/pinchDist,(a.x+b.x)/2,(a.y+b.y)/2);
      pinchDist=dist;
      return;
    }
    if(drag){
      if(Math.hypot(p.x-drag.start.x,p.y-drag.start.y)>4)drag.moved=true;
      if(drag.moved){
        if(drag.node){const w=world(p.x,p.y);drag.node.x=w.x;drag.node.y=w.y;}
        else{offset.x+=p.x-drag.last.x;offset.y+=p.y-drag.last.y;}
        scheduleDraw();
      }
      drag.last=p;
    }else{
      const next=hit(p.x,p.y);
      if(next!==hovered){hovered=next;canvas.style.cursor=hovered?'pointer':'grab';scheduleDraw();}
    }
  };
  const endPointer=(event:PointerEvent)=>{
    activePointers.delete(event.pointerId);
    if(activePointers.size<2)pinchDist=0;
    if(drag&&!drag.moved)onSelect(drag.node?.id);
    drag=undefined;
  };
  canvas.onpointerup=endPointer;
  canvas.onpointercancel=event=>{activePointers.delete(event.pointerId);pinchDist=0;drag=undefined;};
  canvas.onpointerleave=()=>{if(hovered){hovered=undefined;scheduleDraw();}};
  function zoom(factor:number,x=width/2,y=height/2){const p=world(x,y);scale=Math.max(.02,Math.min(4,scale*factor));offset={x:x-width/2-p.x*scale,y:y-height/2-p.y*scale};scheduleDraw();}
  const wheel=(event:WheelEvent)=>{event.preventDefault();const p=point(event);zoom(Math.exp(-event.deltaY*.0015),p.x,p.y);};
  canvas.addEventListener('wheel',wheel,{passive:false});
  function frame(){
    animation=0;
    if(ticks<180){
      simulate();simulate();ticks+=2;dirty=true;
      if(ticks>=180&&!drag)fit();
    }
    if(dirty){dirty=false;draw();}
    if(ticks<180)animation=requestAnimationFrame(frame);
  }
  const onThemeChange=()=>{readPalette();scheduleDraw();};
  const themeObserver=new MutationObserver(onThemeChange);
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  const media=window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change',onThemeChange);
  readPalette();
  for(let i=0;i<60;i++)simulate();
  resize();fit();scheduleDraw();
  const observer=new ResizeObserver(()=>{resize();fit();});observer.observe(canvas.parentElement!);
  return {
    zoom,fit,
    update(nodes:GraphNode[],nextEdges:GraphEdge[],id?:string){
      let changed=false;
      if(visible!==nodes){visible=nodes;edges=nextEdges;fit();changed=true;}
      const nextSelected=visible.find(n=>n.id===id);
      if(nextSelected!==selected){selected=nextSelected;changed=true;}
      if(changed)scheduleDraw();
    },
    destroy(){cancelAnimationFrame(animation);observer.disconnect();themeObserver.disconnect();media?.removeEventListener?.('change',onThemeChange);canvas.removeEventListener('wheel',wheel);canvas.onpointerdown=null;canvas.onpointermove=null;canvas.onpointerup=null;canvas.onpointercancel=null;canvas.onpointerleave=null;},
  };
}
