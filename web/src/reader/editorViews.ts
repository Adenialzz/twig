import type {Node as ProseNode} from '@milkdown/kit/prose/model';
import type {EditorView,NodeViewConstructor,NodeView} from '@milkdown/kit/prose/view';
import {TextSelection} from '@milkdown/kit/prose/state';
import {closeHistory} from '@milkdown/kit/prose/history';
import katex from 'katex';
import {fileURL} from '../library';

export function resourceURL(source:string,path:string){
  if(!source.trim())return '';
  try{
    const url=new URL(source,new URL(fileURL(path),location.origin));
    return ['javascript:','vbscript:','data:','blob:'].includes(url.protocol)?'':url.href;
  }catch{return '';}
}

function updateAttributes(view:EditorView,getPos:()=>number|undefined,node:ProseNode,attributes:Record<string,unknown>){
  const pos=getPos();
  if(pos!==undefined&&view.editable)view.dispatch(view.state.tr.setNodeMarkup(pos,undefined,{...node.attrs,...attributes}));
}

function leaveNode(view:EditorView,getPos:()=>number|undefined,node:ProseNode){
  const pos=getPos();if(pos===undefined)return;
  const end=pos+node.nodeSize;
  let tr=view.state.tr;
  if(!node.isInline&&end===tr.doc.content.size)tr=tr.insert(end,view.state.schema.nodes.paragraph.create());
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(end),1)));view.focus();
}

export const mathView=(onEdit:(pos:number)=>void):NodeViewConstructor=>(initial,view,getPos)=>{
  let node=initial;
  const block=node.type.name==='math_block';
  const dom=document.createElement(block?'div':'span');dom.className=`editor-math ${block?'block':'inline'}`;dom.contentEditable='false';
  const preview=document.createElement('button');preview.type='button';preview.className='math-preview';preview.setAttribute('aria-label','编辑公式');
  const render=()=>{
    preview.innerHTML=katex.renderToString(node.attrs.value||'\\square',{displayMode:block||node.attrs.display,throwOnError:false,trust:false,strict:'ignore'});
  };
  preview.onclick=()=>{const pos=getPos();if(view.editable&&pos!==undefined)onEdit(pos);};
  dom.append(preview);render();
  return {dom,stopEvent:event=>event.target instanceof Element&&!!event.target.closest('button'),ignoreMutation:()=>true,
    update(next){if(next.type!==node.type)return false;node=next;render();return true;},
    selectNode(){dom.classList.add('ProseMirror-selectednode');},deselectNode(){dom.classList.remove('ProseMirror-selectednode');},
  };
};

export const codeView=(onEdit:(pos:number)=>void):NodeViewConstructor=>(initial,view,getPos)=>{
  let node=initial,previewing=initial.attrs.language==='mermaid',generation=0;
  const dom=document.createElement('div');dom.className='editor-code';
  const bar=document.createElement('div');bar.className='code-toolbar';bar.contentEditable='false';
  const language=document.createElement('input');language.setAttribute('aria-label','代码语言');language.placeholder='语言';language.value=node.attrs.language;
  language.oninput=()=>updateAttributes(view,getPos,node,{language:language.value.trim()});
  language.onkeydown=event=>{
    if(event.key!=='Enter'||event.isComposing||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
    event.preventDefault();language.blur();
    const pos=getPos();if(pos===undefined||!view.editable)return;
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos+1))));view.focus();
  };
  const toggle=document.createElement('button');toggle.type='button';toggle.textContent=previewing?'编辑图表':'预览图表';
  const exit=document.createElement('button');exit.type='button';exit.textContent='退出代码块';exit.onclick=()=>leaveNode(view,getPos,node);
  const remove=document.createElement('button');remove.type='button';remove.className='code-delete';remove.textContent='删除';remove.setAttribute('aria-label','删除代码块');remove.title='删除代码块（可撤销）';
  remove.onclick=()=>{
    const pos=getPos();if(pos===undefined||!view.editable)return;
    const tr=closeHistory(view.state.tr.delete(pos,pos+node.nodeSize));
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos,tr.doc.content.size))));
    view.dispatch(tr.scrollIntoView());view.focus();
  };
  const pre=document.createElement('pre'),contentDOM=document.createElement('code');pre.append(contentDOM);
  const preview=document.createElement('div');preview.className='editor-diagram';preview.contentEditable='false';preview.hidden=!previewing;pre.hidden=previewing;
  preview.onclick=()=>{const pos=getPos();if(view.editable&&pos!==undefined)onEdit(pos);};
  async function renderDiagram(){
    const current=++generation;preview.textContent='正在绘制…';
    try{
      const {renderDiagram}=await import('../mermaid');
      const svg=await renderDiagram(node.textContent);
      if(current===generation)preview.innerHTML=svg;
    }catch(error){if(current===generation){preview.textContent=`图表渲染失败，源码已保留：${error instanceof Error?error.message:String(error)}`;pre.hidden=false;}}
  }
  language.onblur=()=>{if(node.attrs.language==='mermaid'&&!previewing){previewing=true;toggle.textContent='编辑图表';preview.hidden=false;pre.hidden=true;void renderDiagram();}};
  toggle.onclick=()=>{previewing=!previewing;toggle.textContent=previewing?'编辑图表':'预览图表';preview.hidden=!previewing;pre.hidden=previewing;if(previewing)void renderDiagram();else generation++;};
  toggle.hidden=node.attrs.language!=='mermaid';
  bar.append(language,toggle,exit,remove);dom.append(bar,pre,preview);if(previewing)void renderDiagram();
  return {dom,contentDOM,stopEvent:event=>bar.contains(event.target as globalThis.Node),
    // Deleting the last character can replace <code> itself; observe its parent too.
    ignoreMutation:mutation=>mutation.type!=='selection'&&(bar.contains(mutation.target)||preview.contains(mutation.target)||mutation.type==='attributes'&&mutation.target===pre),
    update(next){
      if(next.type!==node.type)return false;
      const changed=!next.eq(node);node=next;
      if(language.value!==node.attrs.language)language.value=node.attrs.language;
      toggle.hidden=node.attrs.language!=='mermaid';
      if(previewing&&toggle.hidden){previewing=false;preview.hidden=true;pre.hidden=false;toggle.textContent='预览图表';generation++;}
      if(previewing&&changed)void renderDiagram();return true;
    },destroy(){generation++;},
  };
};

export function imageView(path:()=>string):NodeViewConstructor {
  return (initial)=>{
    let node=initial;
    const dom=document.createElement('span');dom.className='editor-image';
    const image=document.createElement('img');image.loading='lazy';image.referrerPolicy='no-referrer';
    const caption=document.createElement('span');caption.className='image-fallback';caption.hidden=true;
    image.onerror=()=>{caption.hidden=false;caption.textContent=`图片无法加载：${node.attrs.alt||node.attrs.src}`;};
    image.onload=()=>{caption.hidden=true;};
    function render(){image.dataset.source=node.attrs.src;image.src=resourceURL(node.attrs.src,path());image.alt=node.attrs.alt;image.title=node.attrs.title;}
    render();dom.append(image,caption);
    return {dom,update(next){if(next.type!==node.type)return false;node=next;render();return true;},ignoreMutation:()=>true} satisfies NodeView;
  };
}

export const listItemView:NodeViewConstructor=(initial,view,getPos)=>{
  let node=initial;
  const dom=document.createElement('li'),contentDOM=document.createElement('div');
  const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.contentEditable='false';checkbox.setAttribute('aria-label','完成任务');
  checkbox.onchange=()=>updateAttributes(view,getPos,node,{checked:checkbox.checked});
  function render(){
    const task=node.attrs.checked!==null;
    dom.classList.toggle('editor-task',task);checkbox.hidden=!task;checkbox.checked=!!node.attrs.checked;checkbox.disabled=!view.editable;
  }
  dom.append(checkbox,contentDOM);render();
  return {dom,contentDOM,stopEvent:event=>event.target===checkbox,
    ignoreMutation:mutation=>mutation.type!=='selection'&&(mutation.target===dom||mutation.target===checkbox),
    update(next){if(next.type!==node.type)return false;node=next;render();return true;},
  };
};
