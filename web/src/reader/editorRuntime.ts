import {commandsCtx,editorViewCtx,editorViewOptionsCtx,parserCtx,serializerCtx} from '@milkdown/kit/core';
import {history} from '@milkdown/kit/plugin/history';
import {clipboard} from '@milkdown/kit/plugin/clipboard';
import {gapCursor} from '@milkdown/kit/prose/gapcursor';
import {wrapInHeadingCommand,createCodeBlockCommand,wrapInBlockquoteCommand,wrapInBulletListCommand,wrapInOrderedListCommand,
  toggleStrongCommand,toggleEmphasisCommand,toggleInlineCodeCommand,linkSchema} from '@milkdown/kit/preset/commonmark';
import {toggleStrikethroughCommand,insertTableCommand,addRowAfterCommand,addColAfterCommand,setAlignCommand} from '@milkdown/kit/preset/gfm';
import {EditorState,Plugin,Selection,TextSelection} from '@milkdown/kit/prose/state';
import {Slice,type Node as ProseNode} from '@milkdown/kit/prose/model';
import {deleteColumn,deleteRow,deleteTable,isInTable,selectedRect} from '@milkdown/kit/prose/tables';
import {undo,redo,undoDepth,redoDepth,closeHistory,isHistoryTransaction} from '@milkdown/kit/prose/history';
import {lift} from '@milkdown/kit/prose/commands';
import {wrapInList,liftListItem} from '@milkdown/kit/prose/schema-list';
import {$prose} from '@milkdown/kit/utils';
import {inPlaceEditor} from './editorInPlace';
import {markdownTyping,finishMarkdown} from './editorText';
import {syntaxEditor,sourceModeReason,adjacentFormulaLines} from './editorSyntax';
import {mathView,codeView,imageView,listItemView,resourceURL} from './editorViews';
import {readingDifference,markdownSemantics,markdownFormulas,isInlineFormula} from '../Markdown';

export type ToolbarState={
  block:string;bold:boolean;italic:boolean;strike:boolean;inlineCode:boolean;
  bullet:boolean;ordered:boolean;task:boolean;quote:boolean;inTable:boolean;
  canUndo:boolean;canRedo:boolean;hasEdited:boolean;
};
export type EditorOptions={value:string;path:string;label:string;placeholder:string;disabled:boolean;maxLength?:number;
  onChange:(value:string)=>void;onNotice:(message:string)=>void;onPendingChange?:(pending:boolean)=>void;onStateChange?:(state:ToolbarState)=>void};
export type EditorRuntime=Awaited<ReturnType<typeof createEditor>>;
const incompatibleSyntax='此文的部分语法无法保持相同的阅读结果，已保留原文，请使用源码编辑。';

function computeToolbarState(state:EditorState,hasEdited:boolean):ToolbarState{
  const {$from,from,to,empty}=state.selection;
  const {marks}=state.schema;
  const hasMark=(name:string)=>{
    const type=marks[name];
    if(!type)return false;
    if(empty)return !!(state.storedMarks??$from.marks()).some(mark=>mark.type===type);
    return state.doc.rangeHasMark(from,to,type);
  };
  let block='';
  if($from.parent.type.name==='heading')block=`heading-${$from.parent.attrs.level}`;
  else if($from.parent.type.name==='paragraph')block='heading-0';
  let bullet=false,ordered=false,task=false,quote=false,seenList=false;
  for(let depth=$from.depth;depth>0;depth--){
    const node=$from.node(depth);
    if(node.type.name==='blockquote')quote=true;
    if(node.type.name==='list_item'&&!seenList){
      seenList=true;
      if(node.attrs.checked!==null)task=true;
      else{
        const parent=$from.node(depth-1);
        if(parent.type.name==='bullet_list')bullet=true;
        else if(parent.type.name==='ordered_list')ordered=true;
      }
    }
  }
  return {
    block,
    bold:hasMark('strong'),italic:hasMark('emphasis'),strike:hasMark('strike_through'),inlineCode:hasMark('inlineCode'),
    bullet,ordered,task,quote,inTable:isInTable(state),
    canUndo:undoDepth(state)>0,canRedo:redoDepth(state)>0,hasEdited,
  };
}

// editorSyntax writes plain text verbatim. Keep the full serializer for all structured content.
function plainParagraphs(doc:ProseNode){
  const lines:string[]=[];
  for(let i=0;i<doc.childCount;i++){
    const block=doc.child(i),child=block.firstChild;
    if(block.type.name!=='paragraph'||block.childCount!==1||!child?.isText||child.marks.length||/[\r\n]/.test(child.text!))return;
    lines.push(child.text!);
  }
  return lines.join('\n\n')+'\n';
}

export async function createEditor(root:HTMLElement,initial:EditorOptions){
  let options=initial,raw=initial.value,active=false,hasEdited=false;
  let baselineDoc:ProseNode,baselineRaw=raw;
  const serialized=new WeakMap<ProseNode,string>();
  const checkedDocuments=new WeakMap<ProseNode,string>();
  const editor=syntaxEditor(root);
  const links=linkSchema.extendSchema(previous=>ctx=>({...previous(ctx),
    toDOM:mark=>['a',{href:resourceURL(mark.attrs.href,options.path),'data-original-href':mark.attrs.href,title:mark.attrs.title},0],
    parseDOM:[{tag:'a[href]',getAttrs:dom=>{const link=dom as HTMLAnchorElement;return {href:link.dataset.originalHref||link.getAttribute('href'),title:link.getAttribute('title')};}}],
  }));
  const serialize=(doc:ProseNode)=>{
    let value=serialized.get(doc);
    if(value===undefined){value=plainParagraphs(doc)??editor.action(ctx=>ctx.get(serializerCtx)(doc));serialized.set(doc,value);}
    return value;
  };
  const formulaMismatch='公式与周围正文无法一致预览。行内公式与数字之间请留空格，或将数字写进公式。';
  function documentError(doc:ProseNode,previous:ProseNode){
    const value=serialize(doc);
    if(options.maxLength&&value.length>options.maxLength&&value.length>serialize(previous).length)
      return `正文最多 ${options.maxLength.toLocaleString()} 个字符，超出的输入未插入。`;
    const checked=checkedDocuments.get(doc);if(checked!==undefined)return checked;
    let error='';
    const formulas:ReturnType<typeof markdownFormulas>=[];
    doc.descendants((node,pos)=>{
      if(error)return false;
      if(node.type.name==='hardbreak'){
        const parent=doc.resolve(pos);
        for(let depth=parent.depth;depth>0;depth--)
          if(['table_cell','table_header'].includes(parent.node(depth).type.name))
            error='表格单元格不支持硬换行，此次输入未插入；请拆成多行表格或粘贴到表格外。';
      }
      if(node.type.name==='image'&&!resourceURL(node.attrs.src,options.path))error='请使用有效的持久图片路径或 URL，临时图片地址不能保存。';
      if(node.marks.some(mark=>mark.type.name==='link'&&!resourceURL(mark.attrs.href,options.path)))error='请输入有效的链接地址。';
      if(node.type.name==='math_inline'){
        const delimiter=node.attrs.display?'$$':'$';
        if(!isInlineFormula(`${delimiter}${node.attrs.value}${delimiter}`))error='行内公式须为非空单行；多行公式请使用独立公式。';
      }
      if(node.type.name==='math_block'&&(!node.attrs.singleLine||!node.attrs.value||node.attrs.value.includes('\n')||node.attrs.value.endsWith('\\'))){
        const parent=doc.resolve(pos);
        for(let depth=parent.depth;depth>0;depth--)if(parent.node(depth).type.name==='blockquote')error='引用中的独立公式请保持单行；多行公式请切换源码编辑。';
      }
      if(node.isText&&/[$\\]/.test(node.text!)&&!node.marks.some(mark=>mark.type.spec.code))formulas.push(...markdownFormulas(node.text!));
      if(node.type.name==='math_inline'||node.type.name==='math_block')formulas.push({value:node.attrs.value.trim(),display:node.type.name==='math_block'||!!node.attrs.display});
    });
    if(!error&&formulas.length&&JSON.stringify(formulas)!==JSON.stringify(markdownFormulas(value)))
      error=formulaMismatch;
    checkedDocuments.set(doc,error);return error;
  }
  const guard=$prose(()=>new Plugin({
    appendTransaction(transactions,_old,state){
      if(transactions.some(isHistoryTransaction))return;
      if(transactions.some(tr=>tr.docChanged)&&!['paragraph','heading'].includes(state.doc.lastChild!.type.name))
        return state.tr.insert(state.doc.content.size,state.schema.nodes.paragraph.create());
    },
    filterTransaction(tr,state){
      if(!active||!tr.docChanged)return true;
      if(options.disabled)return false;
      const error=documentError(tr.doc,state.doc);
      if(error)options.onNotice(error);
      return !error;
    },
  }));
  const parseEditable=(source:string)=>editor.action(ctx=>{
    if(sourceModeReason(ctx,source))return;
    const doc=ctx.get(parserCtx)(source);
    if(markdownSemantics(source)!==markdownSemantics(serialize(doc)))return;
    return doc;
  });
  const inlineEditor=inPlaceEditor({serialize,parse:parseEditable,validate:documentError,
    pending:value=>options.onPendingChange?.(value)});
  editor.config(ctx=>ctx.set(editorViewOptionsCtx,{
    attributes:{role:'textbox','aria-multiline':'true','aria-label':options.label,'data-placeholder':options.placeholder,class:'prose visual-editor'},
    editable:()=>!options.disabled,
    nodeViews:{math_inline:mathView(pos=>inlineEditor.editNode(pos)),math_block:mathView(pos=>inlineEditor.editNode(pos)),code_block:codeView(pos=>inlineEditor.editNode(pos)),image:imageView(()=>options.path),list_item:listItemView},
    dispatchTransaction(tr){
      const view=ctx.get(editorViewCtx),old=view.state.doc;
      const result=view.state.applyTransaction(tr);
      view.updateState(result.state);
      if(active&&!old.eq(result.state.doc)){
        hasEdited=true;
        raw=result.state.doc.eq(baselineDoc)?baselineRaw:serialize(result.state.doc);options.onChange(raw);
      }
      if(active)options.onStateChange?.(computeToolbarState(result.state,hasEdited));
    },
    handleKeyDown(view,event){
      if(!event.isComposing&&(event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey&&(event.key.toLowerCase()==='s'||event.key==='Enter'))return true;
      if(event.key!=='Backspace'||event.isComposing||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||!view.editable)return false;
      const {empty,$from}=view.state.selection;
      if(!empty)return false;
      if(($from.parent.type.name==='heading'&&$from.parentOffset===0)||($from.parent.type.name==='code_block'&&!$from.parent.content.size)){
        view.dispatch(closeHistory(view.state.tr.setNodeMarkup($from.before(),view.state.schema.nodes.paragraph)).scrollIntoView());
        return true;
      }
      if($from.parentOffset===0&&$from.depth>=2&&$from.node(-1).type.name==='list_item'&&$from.index(-1)===0&&$from.index(-2)===0)
        return liftListItem(view.state.schema.nodes.list_item)(view.state,view.dispatch.bind(view));
      return false;
    },
    handleDOMEvents:{drop:(_view,event)=>{
      if(!event.dataTransfer?.files.length)return false;
      event.preventDefault();options.onNotice('暂不支持拖入文件，请使用图片路径或 URL。');return true;
    }},
    handlePaste(view,event){
      const data=event.clipboardData;if(!data)return false;
      if(data.files.length){options.onNotice('暂不支持粘贴图片文件，请使用工具栏插入图片路径或 URL。');return true;}
      const text=data.getData('text/plain');
      if(!text||view.state.selection.$from.parent.type.spec.code)return false;
      const reason=sourceModeReason(ctx,text);
      if(reason){options.onNotice(`${reason}。请切换源码后粘贴，原内容未改动。`);return true;}
      // Prefer Markdown/plain text; rich HTML can carry temporary images or unsupported attributes.
      const doc=ctx.get(parserCtx)(text);
      if(markdownSemantics(text)!==markdownSemantics(serialize(doc))){options.onNotice(incompatibleSyntax);return true;}
      view.dispatch(view.state.tr.replaceSelection(Slice.maxOpen(doc.content)).scrollIntoView());return true;
    },
  })).use(links).use(history).use(clipboard).use($prose(()=>gapCursor())).use(guard).use(inlineEditor.plugin)
    .use(markdownTyping(parseEditable,serialize,inlineEditor.active));
  await editor.create();
  const view=editor.action(ctx=>ctx.get(editorViewCtx));
  let fallbackLines:number[]=[];
  function setValue(value:string){
    fallbackLines=[];
    if(active&&value===raw)return '';
    const reason=editor.action(ctx=>sourceModeReason(ctx,value,fallbackLines));
    if(reason)return reason;
    const doc=editor.action(ctx=>ctx.get(parserCtx)(value));doc.check();
    const serializedValue=serialize(doc);
    if(markdownSemantics(value)!==markdownSemantics(serializedValue)){
      const difference=readingDifference(value,serializedValue);
      fallbackLines=difference.lines;
      return difference.message;
    }
    const error=documentError(doc,doc);
    if(error===formulaMismatch)fallbackLines=editor.action(ctx=>adjacentFormulaLines(ctx,value));
    if(error)return `${error} 请使用源码编辑。`;
    inlineEditor.cancelEdit();
    active=false;
    view.updateState(EditorState.create({doc,schema:view.state.schema,plugins:view.state.plugins}));
    baselineDoc=doc;baselineRaw=value;raw=value;active=true;
    options.onStateChange?.(computeToolbarState(view.state,hasEdited));
    return '';
  }
  const reason=setValue(raw);
  const cursorKey='wiki.cursor.'+initial.path+'.visual';
  const rememberCursor=!reason&&initial.path.startsWith('journal/');
  const saveCursor=()=>localStorage.setItem(cursorKey,String(view.state.selection.head));
  if(rememberCursor){
    const pos=Number(localStorage.getItem(cursorKey));
    if(pos>0&&pos<=view.state.doc.content.size)view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos))));
    window.addEventListener('pagehide',saveCursor);
  }
  function run(action:string){
    if(options.disabled||!inlineEditor.finish())return;
    const command=(fn:(state:EditorState,dispatch?:typeof view.dispatch)=>boolean)=>fn(view.state,view.dispatch.bind(view));
    editor.action(ctx=>{
      const commands=ctx.get(commandsCtx);
      switch(action){
        case 'undo':command(undo);break;
        case 'redo':command(redo);break;
        case 'bold':commands.call(toggleStrongCommand.key);break;
        case 'italic':commands.call(toggleEmphasisCommand.key);break;
        case 'strike':commands.call(toggleStrikethroughCommand.key);break;
        case 'inline-code':commands.call(toggleInlineCodeCommand.key);break;
        case 'quote':
          if(computeToolbarState(view.state,hasEdited).quote)command(lift);
          else commands.call(wrapInBlockquoteCommand.key);
          break;
        case 'bullet':
          if(computeToolbarState(view.state,hasEdited).bullet)command(liftListItem(view.state.schema.nodes.list_item));
          else commands.call(wrapInBulletListCommand.key);
          break;
        case 'ordered':
          if(computeToolbarState(view.state,hasEdited).ordered)command(liftListItem(view.state.schema.nodes.list_item));
          else commands.call(wrapInOrderedListCommand.key);
          break;
        case 'code':commands.call(createCodeBlockCommand.key,'');break;
        case 'table':commands.call(insertTableCommand.key,{row:3,col:3});break;
        case 'row':commands.call(addRowAfterCommand.key);break;
        case 'column':commands.call(addColAfterCommand.key);break;
        case 'delete-row':
          if(isInTable(view.state)&&selectedRect(view.state).top===0)options.onNotice('请保留表头；可以使用“删除表格”移除整张表。');
          else command(deleteRow);break;
        case 'delete-column':command(deleteColumn);break;
        case 'delete-table':command(deleteTable);break;
        case 'left':case 'center':case 'right':commands.call(setAlignCommand.key,action);break;
        case 'task':{
          const {$from}=view.state.selection;
          for(let depth=$from.depth;depth>0;depth--){
            const item=$from.node(depth);if(item.type.name!=='list_item')continue;
            view.dispatch(view.state.tr.setNodeMarkup($from.before(depth),undefined,{...item.attrs,checked:item.attrs.checked===null?false:null}));return;
          }
          wrapInList(view.state.schema.nodes.bullet_list)(view.state,tr=>{
            tr.doc.nodesBetween(tr.selection.from,tr.selection.to,(node,pos)=>{
              if(node.type.name!=='list_item')return;
              tr.setNodeMarkup(pos,undefined,{...node.attrs,checked:false});return false;
            });
            view.dispatch(tr);
          });break;
        }
        default:if(action.startsWith('heading-'))commands.call(wrapInHeadingCommand.key,Number(action.slice(8)));
      }
    });view.focus();
  }
  return {reason,get fallbackLines(){return fallbackLines;},view,run,setValue,insertInPlace:inlineEditor.insert,cancelEdit:inlineEditor.cancelEdit,
    state:()=>computeToolbarState(view.state,hasEdited),
    tableElement(){
      if(!isInTable(view.state))return null;
      const {$from}=view.state.selection;
      for(let depth=$from.depth;depth>0;depth--){
        if($from.node(depth).type.name!=='table')continue;
        const dom=view.nodeDOM($from.before(depth));
        if(dom instanceof HTMLTableElement)return dom;
        if(dom instanceof Element)return dom.querySelector('table')??(dom as HTMLElement);
      }
      return null;
    },
    focusStart(position:'start'|'end'='start'){if(!inlineEditor.finish()||options.disabled)return;view.dispatch(view.state.tr.setSelection(position==='end'?Selection.atEnd(view.state.doc):Selection.atStart(view.state.doc)).scrollIntoView());view.focus();},
    focusHeading(domIndex:number){
      if(!inlineEditor.finish()||options.disabled)return null;
      let count=0,targetPos=-1;
      view.state.doc.forEach((node,offset)=>{
        if(targetPos!==-1||node.type.name!=='heading')return;
        if(count===domIndex)targetPos=offset;
        count++;
      });
      if(targetPos<0)return null;
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(targetPos+1))));
      // 从目录返回时同步 ProseMirror 的选区，避免再次输入落到旧光标处。
      view.focus();
      const dom=view.nodeDOM(targetPos);
      return dom instanceof HTMLElement?dom:null;
    },
    commit(){if(!inlineEditor.finish())return false;view.dispatch(view.state.tr.setMeta(finishMarkdown,true));return true;},
    read(){return raw;},
    update(next:EditorOptions){
      const oldPath=options.path;options=next;view.setProps({editable:()=>!options.disabled});
      if(active)options.onStateChange?.(computeToolbarState(view.state,hasEdited));
      if(oldPath!==options.path){
        view.dom.querySelectorAll<HTMLImageElement>('img[data-source]').forEach(img=>{img.src=resourceURL(img.dataset.source!,options.path);});
        view.dom.querySelectorAll<HTMLAnchorElement>('a[data-original-href]').forEach(link=>{link.href=resourceURL(link.dataset.originalHref!,options.path);});
      }
    },
    async destroy(){
      if(rememberCursor){saveCursor();window.removeEventListener('pagehide',saveCursor);}
      active=false;await editor.destroy();
    },
  };
}
