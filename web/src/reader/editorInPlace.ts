import {$prose} from '@milkdown/kit/utils';
import {Plugin,PluginKey,TextSelection,NodeSelection} from '@milkdown/kit/prose/state';
import {Decoration,DecorationSet,type EditorView} from '@milkdown/kit/prose/view';
import {Slice,type Node as ProseNode} from '@milkdown/kit/prose/model';
import {closeHistory,undo,redo} from '@milkdown/kit/prose/history';
import katex from 'katex';

type Draft={id:number;from:number;to:number;block:boolean;input:HTMLTextAreaElement;dom:HTMLElement;error:HTMLElement;
  applied:string;original:string;content:Slice;valid:boolean;composing:boolean;texBlock:boolean};
type Options={serialize:(doc:ProseNode)=>string;parse:(source:string)=>ProseNode|undefined;
  validate:(doc:ProseNode,previous:ProseNode)=>string;pending:(value:boolean)=>void};

const pairedMarkers=['**','__','~~','$','*','_','`'];

function delimiterWidth(value:string){
  const marker=value.match(/^`+/)?.[0]??['***','___',...pairedMarkers].find(token=>value.startsWith(token)&&value.endsWith(token));
  return marker&&value.length>=2*marker.length&&value.endsWith(marker)?marker.length:0;
}

export function inPlaceEditor(options:Options){
  const key=new PluginKey<Draft|null>('wikiInPlace');let view:EditorView,sequence=0;
  // Markdown typing also clears stored marks. Only an explicit exit consumes the first arrow.
  let exitedSelection:TextSelection|undefined;
  const current=()=>view&&key.getState(view.state);
  const plugin=$prose(()=>new Plugin<Draft|null>({
    key,state:{init:()=>null,apply(tr,draft){
      const action=tr.getMeta(key);
      if(action!==undefined)return action;
      if(!draft||!tr.docChanged)return draft;
      const from=tr.mapping.map(draft.from,1),to=tr.mapping.map(draft.to,-1);
      const valid=from<=to&&draft.content.eq(tr.doc.slice(from,to));
      return {...draft,from,to,valid:draft.valid&&valid};
    }},
    props:{
      handleKeyDown(editor,event){
        const {selection}=editor.state,{$from}=selection;
        if(event.shiftKey||event.ctrlKey||event.metaKey||event.altKey||event.isComposing||!editor.editable||current()||!selection.empty)return false;
        if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
          // Native arrow movement can precede ProseMirror's selectionchange update.
          const native=editor.dom.ownerDocument.getSelection();
          if(!native?.isCollapsed||!native.anchorNode||!editor.dom.contains(native.anchorNode))return false;
          const caret=editor.state.doc.resolve(editor.posAtDOM(native.anchorNode,native.anchorOffset));
          const forward=event.key==='ArrowRight',node=forward?caret.nodeAfter:caret.nodeBefore;
          const inside=(forward?caret.nodeBefore:caret.nodeAfter)?.marks??[];
          const outside=node?.marks??[];
          const exited=selection===exitedSelection&&selection.from===caret.pos;
          if(!exited&&inside.some(mark=>!mark.isInSet(outside))){
            const tr=editor.state.tr;
            exitedSelection=TextSelection.create(tr.doc,caret.pos);
            tr.setSelection(exitedSelection);
            editor.dispatch(tr.setStoredMarks(inside.filter(mark=>mark.isInSet(outside))));
            event.preventDefault();return true;
          }
          if(node?.type.name!=='math_inline')return false;
          const from=forward?caret.pos:caret.pos-node.nodeSize,value=source(from,from+node.nodeSize,false);
          event.preventDefault();open(from,from+node.nodeSize,false,value,forward?1:value.length-1);return true;
        }
        if(event.key!=='Enter')return false;
        if($from.parent.type.name!=='paragraph'||$from.parent.textContent!=='$$'||$from.parentOffset!==2)return false;
        event.preventDefault();open($from.before(),$from.after(),true,'',0,true);return true;
      },
      decorations(state){
        const draft=key.getState(state);
        if(!draft){
          const {selection,storedMarks}=state,code=state.schema.marks.inlineCode;
          if(selection!==exitedSelection||!storedMarks||code.isInSet(storedMarks))return null;
          const {$from}=selection;
          const afterCode=!!code.isInSet($from.nodeBefore?.marks??[]);
          const beforeCode=!!code.isInSet($from.nodeAfter?.marks??[]);
          if(afterCode===beforeCode)return null;
          // Give the browser a caret stop outside the code padding, without adding document text.
          const boundary=Decoration.widget($from.pos,()=>{
            const span=document.createElement('span');
            span.className='editor-code-boundary';
            return span;
          },{side:afterCode?-1:1,marks:[],key:'code-boundary'});
          return DecorationSet.create(state.doc,[boundary]);
        }
        const decorations=[Decoration.widget(draft.from,()=>draft.dom,{key:String(draft.id),side:-1,stopEvent:()=>true,ignoreSelection:true})];
        if(draft.to>draft.from){
          if(draft.block)state.doc.nodesBetween(draft.from,draft.to,(node,pos)=>{
            if(node.isBlock){decorations.push(Decoration.node(pos,pos+node.nodeSize,{class:'editor-inplace-hidden'}));return false;}
          });
          else decorations.push(Decoration.inline(draft.from,draft.to,{class:'editor-inplace-hidden'}));
        }
        return DecorationSet.create(state.doc,decorations);
      },
      handleClick(editor,pos,event){
        if(event.shiftKey||!editor.editable||!(event.target instanceof Element))return false;
        if(current())return !!event.target.closest('a,strong,em,del,s,code,img,.editor-math,.editor-diagram');
        const target=event.target.closest('a,strong,em,del,s,code,img,.editor-math,.editor-diagram');
        if(!target||target.closest('.editor-code pre'))return false;
        if(target.closest('.editor-math,.editor-diagram'))return false; // Node views supply their exact position.
        if(target.tagName==='IMG'){
          let nodePos=editor.posAtDOM(target,0);const node=editor.state.doc.nodeAt(nodePos);
          if(node?.type.name==='image'){open(nodePos,nodePos+node.nodeSize,false);return true;}
          return false;
        }
        const name:Record<string,string>={A:'link',STRONG:'strong',EM:'emphasis',DEL:'strike_through',S:'strike_through',CODE:'inlineCode'};
        const type=name[target.tagName];if(!type)return false;
        const anchor=editor.state.doc.resolve(editor.posAtDOM(target,0));
        const mark=anchor.nodeAfter?.marks.find(mark=>mark.type.name===type)??anchor.marks().find(mark=>mark.type.name===type);
        if(!mark)return false;
        let start=anchor.index(),end=start+1;
        if(start===anchor.parent.childCount){start--;end--;}
        while(start>0&&mark.isInSet(anchor.parent.child(start-1).marks))start--;
        while(end<anchor.parent.childCount&&mark.isInSet(anchor.parent.child(end).marks))end++;
        const from=anchor.posAtIndex(start),to=anchor.posAtIndex(end);
        const value=source(from,to,false),label=editor.state.doc.textBetween(from,to);
        // Only map offsets when the visible label appears verbatim in the source.
        const offset=label?value.indexOf(label):-1;
        const caret=offset<0?undefined:offset+Math.max(0,Math.min(label.length,pos-from));
        open(from,to,false,value,caret);return true;
      },
      handleTextInput(editor,from,to,text){
        const $from=editor.state.doc.resolve(from);
        if(!editor.editable||from!==to||$from.parent.type.spec.code||$from.marks().some(mark=>mark.type.spec.code))return false;
        const before=$from.parent.textBetween(0,$from.parentOffset,'\n','\ufffc');
        const after=$from.parent.textBetween($from.parentOffset,$from.parent.content.size,'\n','\ufffc');
        // Keep an unfinished display delimiter out of the document: it could
        // otherwise pair with a later formula's opening delimiter when saved.
        if($from.parent.type.name==='paragraph'&&before+text==='$$'&&!after&&options.validate(editor.state.tr.insertText(text,from,to).doc,editor.state.doc)){
          open($from.before(),$from.after(),true,'$$',2);
          const draft=current()!;draft.applied=before;draft.original=before;options.pending(true);return true;
        }
        const marker=pairedMarkers.find(value=>before.endsWith(value)&&after.startsWith(value)&&!before.slice(0,-value.length).endsWith('\\'));
        if(!marker||text.includes(marker)||text.includes('\n'))return false;
        open(from-marker.length,to+marker.length,false,marker+marker,marker.length);
        const draft=current()!;draft.input.value=marker+text+marker;draft.input.setSelectionRange(marker.length+text.length,marker.length+text.length);
        draft.input.dispatchEvent(new Event('input'));return true;
      },
    },
    view(editor){view=editor;return {
      update(_view,previous){
        if(view.state.selection!==exitedSelection)exitedSelection=undefined;
        if(!previous.doc.eq(view.state.doc)||previous.selection.eq(view.state.selection))return;
        const selection=view.state.selection;
        if(!current()&&view.hasFocus()&&selection instanceof NodeSelection&&['math_inline','math_block','image'].includes(selection.node.type.name))
          queueMicrotask(()=>{if(!current()&&view.hasFocus()&&view.state.selection===selection)editNode(selection.from);});
      },
      destroy(){options.pending(false);},
    };},
  }));
  function resize(draft:Draft){
    if(!draft.block&&typeof CSS!=='undefined'&&CSS.supports('field-sizing','content'))return;
    draft.input.style.width=draft.block?'100%':`${Math.max(4,Math.min(90,draft.input.value.split('\n').reduce((n,line)=>Math.max(n,line.length),0)+2))}ch`;
    draft.input.style.height='0';draft.input.style.height=`${Math.max(28,draft.input.scrollHeight)}px`;
  }
  function source(from:number,to:number,block:boolean){
    const slice=view.state.doc.slice(from,to);
    const doc=view.state.schema.nodes.doc.create(null,block?slice.content:view.state.schema.nodes.paragraph.create(null,slice.content));
    return options.serialize(doc).replace(/\n$/,'');
  }
  function open(from:number,to:number,block:boolean,value=source(from,to,block),caret?:number,texBlock=false){
    if(!view.editable||!finish())return;
    const dom=document.createElement(block?'div':'span');dom.className=`editor-inplace ${block?'block':'inline'}`;dom.contentEditable='false';
    const input=document.createElement('textarea');input.className='editor-inplace-source';input.setAttribute('aria-label','原地编辑 Markdown');input.rows=1;input.spellcheck=false;input.value=value;
    const error=document.createElement('span');error.className='editor-inplace-error';error.setAttribute('role','alert');error.hidden=true;
    const cancel=document.createElement('button');cancel.type='button';cancel.textContent='放弃未保存修改';cancel.hidden=true;
    cancel.onmousedown=event=>event.preventDefault();cancel.onclick=()=>{cancelEdit();view.focus();};
    dom.append(input,error,cancel);
    const formula=texBlock||view.state.doc.nodeAt(from)?.type.name.startsWith('math_')||value.startsWith('$');
    let renderPreview=()=>{};
    if(formula){
      dom.classList.add('editor-formula-panel');
      const label=document.createElement('span');label.className='editor-formula-label';label.textContent='公式源码';
      const previewLabel=label.cloneNode() as HTMLElement;previewLabel.textContent='渲染效果';
      const preview=document.createElement('span');preview.className='editor-math-live';preview.setAttribute('aria-label','公式渲染效果');
      dom.prepend(label);input.after(previewLabel,preview);
      renderPreview=()=>{
        const parsed=options.parse(texBlock?`$$\n${input.value}\n$$`:input.value);preview.replaceChildren();
        parsed?.descendants(node=>{
          if(!['math_inline','math_block'].includes(node.type.name))return;
          const result=document.createElement('span');
          result.innerHTML=katex.renderToString(node.attrs.value,{displayMode:node.type.name==='math_block'||node.attrs.display,throwOnError:false,trust:false,strict:'ignore'});
          preview.append(result);
        });
        if(!preview.childNodes.length)preview.textContent=texBlock?'输入 TeX 公式后显示预览':'输入完整的 $…$ 或 $$…$$ 公式后显示预览';
      };
      input.addEventListener('input',renderPreview);renderPreview();
    }
    const draft:Draft={id:++sequence,from,to,block,input,dom,error,applied:value,original:value,content:view.state.doc.slice(from,to),valid:true,composing:false,texBlock};
    input.oninput=()=>{
      options.pending(true);if(!draft.composing){
        const applied=apply();
        if(applied&&draft.block&&!draft.texBlock&&['','$'].includes(draft.original)&&input.value.startsWith('$$')&&options.parse(input.value)?.firstChild?.type.name==='math_block'){
          if(finish())view.focus();return;
        }
      }
      resize(draft);
    };
    input.addEventListener('compositionstart',()=>{draft.composing=true;options.pending(true);});input.addEventListener('compositionend',()=>{draft.composing=false;apply();resize(draft);});
    input.onkeydown=event=>{
      if(event.isComposing||draft.composing)return;
      if(draft.block&&!draft.texBlock&&input.value==='$$'&&event.key==='Enter'){
        const latest=current()!;
        event.preventDefault();event.stopPropagation();cancelEdit();
        open(latest.from,latest.to,true,'',0,true);return;
      }
      if(!draft.block&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&input.selectionStart===input.selectionEnd){
        const caret=input.selectionStart,value=input.value;
        const width=delimiterWidth(value);
        const left=!event.shiftKey&&event.key==='ArrowLeft'&&caret<=width;
        const right=!event.shiftKey&&event.key==='ArrowRight'&&caret>=value.length-width;
        const closing=formula&&event.key==='$'&&value.endsWith('$')&&caret===value.length-1;
        if(left||right||closing){
          event.preventDefault();event.stopPropagation();
          if(finish(left?-1:1,true))view.focus();
          return;
        }
      }
      if((event.metaKey||event.ctrlKey)&&['z','y'].includes(event.key.toLowerCase())){
        event.preventDefault();event.stopPropagation();
        const latest=current();if(!latest)return;
        if(input.value!==latest.applied){input.value=latest.applied;renderPreview();latest.error.hidden=true;(latest.dom.lastElementChild as HTMLButtonElement).hidden=true;options.pending(false);resize(latest);return;}
        if(finish()){
          const command=event.shiftKey||event.key.toLowerCase()==='y'?redo:undo;
          command(view.state,view.dispatch.bind(view));view.focus();
        }
        return;
      }
      if(event.key==='Escape'||event.key==='Enter'&&!event.shiftKey&&!draft.block){event.preventDefault();event.stopPropagation();if(finish())view.focus();}
      if((event.metaKey||event.ctrlKey)&&event.key==='Enter'){event.preventDefault();event.stopPropagation();if(finish())view.focus();}
    };
    input.onblur=event=>{
      // When the browser deactivates this page it retains the focused control and its selection.
      if(formula&&event.relatedTarget===null&&(document.hidden||!document.hasFocus()))return;
      // Buttons commit through their click handler; collapsing on mousedown can move them before mouseup.
      if(formula&&event.relatedTarget instanceof HTMLButtonElement)return;
      if(!finish())queueMicrotask(()=>{if(current()?.id===draft.id)input.focus();});
    };
    view.dispatch(view.state.tr.setMeta(key,draft).setMeta('addToHistory',false));
    input.focus();const position=caret??Math.max(0,value.length-1);input.setSelectionRange(position,position);resize(draft);
  }
  function apply(){
    const draft=current();if(!draft)return true;
    const value=draft.input.value;if(value===draft.applied){options.pending(false);return true;}
    const showError=(error:string)=>{draft.error.textContent=error;draft.error.hidden=!error;(draft.dom.lastElementChild as HTMLButtonElement).hidden=!error;options.pending(!!error);};
    if(!draft.valid||!view.editable){showError(draft.valid?'编辑器暂不可修改。':'原编辑位置已被修改或删除，请放弃未保存修改后重新选择。');return false;}
    const parsed=options.parse(draft.texBlock?`$$\n${value}\n$$`:value),schema=view.state.schema;
    const content=draft.block
      ?parsed?.content??schema.nodes.paragraph.create(null,value?schema.text(value):null)
      :parsed?.childCount===1&&parsed.firstChild?.type.name==='paragraph'?parsed.firstChild.content
        :value?schema.text(value):[];
    const tr=view.state.tr.replaceWith(draft.from,draft.to,content);
    const error=options.validate(tr.doc,view.state.doc);showError(error);
    if(error)return false;
    const end=tr.mapping.map(draft.to,1),next={...draft,to:end,applied:value,content:tr.doc.slice(draft.from,end)};
    if(draft.applied===draft.original)closeHistory(tr);
    view.dispatch(tr.setMeta(key,next));options.pending(false);return true;
  }
  function finish(direction=1,exitInline=false){
    const draft=current();if(!draft)return true;
    if(!apply())return false;
    const latest=current()!;
    const tr=view.state.tr.setMeta(key,null).setMeta('addToHistory',false);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(direction<0?latest.from:latest.to,tr.doc.content.size)),latest.block?-1:direction));
    if(exitInline&&tr.selection instanceof TextSelection){
      exitedSelection=tr.selection;
      const {nodeBefore,nodeAfter}=tr.selection.$from;
      tr.setStoredMarks((nodeBefore?.marks??[]).filter(mark=>mark.isInSet(nodeAfter?.marks??[])));
    }
    view.dispatch(tr);options.pending(false);return true;
  }
  function cancelEdit(){if(current())view.dispatch(view.state.tr.setMeta(key,null).setMeta('addToHistory',false));options.pending(false);}
  function insert(kind:'link'|'image'|'math'){
    if(!finish()||!view.editable)return;
    const {selection,doc}=view.state;
    if(selection instanceof NodeSelection){open(selection.from,selection.to,!selection.node.isInline);return;}
    const text=doc.textBetween(selection.from,selection.to);
    const value=kind==='math'?`$${text}$`:kind==='image'?'![图片说明](图片路径)':`[${text||'链接文字'}](https://)`;
    open(selection.from,selection.to,false,value,kind==='math'?1:value.lastIndexOf('(')+1);
  }
  function editNode(pos:number){const node=view.state.doc.nodeAt(pos);if(node)open(pos,pos+node.nodeSize,!node.isInline);}
  return {plugin,finish,cancelEdit,insert,editNode,active:()=>!!current()};
}
