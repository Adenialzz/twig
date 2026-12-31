import {$remark,$prose} from '@milkdown/kit/utils';
import {Plugin,TextSelection} from '@milkdown/kit/prose/state';
import {isHistoryTransaction} from '@milkdown/kit/prose/history';
import type {Node as ProseNode} from '@milkdown/kit/prose/model';
import type {Root,Text} from 'mdast';
import type {Extension,CompileContext} from 'mdast-util-from-markdown';
import type {Processor} from 'unified';

// Remember user-written escapes before Markdown decodes them. Restore spelling only
// on text nodes; URL/title/code buffers retain their normal decoded attributes.
export const textSpelling=$remark('wikiTextSpelling',()=>function(this:Processor){
  const spellings=new WeakMap<Text,{from:number;to:number;raw:string}[]>();
  const starts=new WeakMap<object,number>();
  const enter:NonNullable<Extension['enter']>[string]=function(token){
    const parent=this.stack.at(-1)! as {children:Text[]};
    let tail=parent.children.at(-1);
    if(tail?.type!=='text'){
      tail={type:'text',value:'',position:{start:{...token.start},end:{...token.end}}};parent.children.push(tail);
    }
    this.stack.push(tail);starts.set(token,tail.value.length);
  };
  const remember=(context:CompileContext,token:Parameters<typeof enter>[0],tail:Text)=>{
    const items=spellings.get(tail)||[];
    items.push({from:starts.get(token)!,to:tail.value.length,raw:context.sliceSerialize(token)});
    spellings.set(tail,items);tail.position!.end={...token.end};
  };
  const data=this.data();
  (data.fromMarkdownExtensions||=[]).push({
    enter:{characterEscape:enter,characterReference:enter},
    exit:{
      characterEscapeValue(token){
        const tail=this.stack.at(-1)! as Text;tail.value+=this.sliceSerialize(token);
      },
      characterEscape(token){remember(this,token,this.stack.pop()! as Text);},
      characterReference(token){remember(this,token,this.stack.pop()! as Text);},
    },
  });
  return (tree:Root)=>{
    const visit=(node:Root|Root['children'][number])=>{
      if(node.type==='text'){
        for(const item of [...(spellings.get(node)||[])].reverse())node.value=node.value.slice(0,item.from)+item.raw+node.value.slice(item.to);
      }
      if('children' in node)for(const child of node.children)visit(child as Root['children'][number]);
    };
    visit(tree);
  };
});

export const finishMarkdown='wikiFinishMarkdown';
export function markdownTyping(parse:(source:string)=>ProseNode|undefined,serialize:(doc:ProseNode)=>string,editing:()=>boolean=()=>false){
  return $prose(()=>new Plugin({
    props:{
      handleTextInput(view,from,to,text){
        const $from=view.state.doc.resolve(from),parent=$from.parent;
        if(!view.editable||from!==to||!['paragraph','heading'].includes(parent.type.name)||$from.parentOffset!==parent.content.size||!/[*_`~)$>]/.test(text.at(-1)||''))return false;
        if((view.state.storedMarks??$from.marks()).length)return false;
        const wrapper=view.state.schema.nodes.doc.create(null,view.state.schema.nodes.paragraph.create(null,parent.content));
        const source=serialize(wrapper).replace(/\n$/,'')+text;
        if(text==='*'&&(source.match(/(?<!\\)\*/g)||[]).length%2)return false;
        const parsed=parse(source);
        if(!parsed||parsed.childCount!==1)return false;
        const node=parsed.firstChild!;
        if(!['paragraph','math_block'].includes(node.type.name))return false;
        if(node.type.name==='paragraph'&&[...Array(node.childCount)].every((_,i)=>node.child(i).isText&&!node.child(i).marks.length))return false;
        if(node.type.name==='math_block'&&!node.attrs.value)return false;
        const replacement=parent.type.name==='heading'&&node.type.name==='paragraph'?parent.copy(node.content):node;
        if(parent.type.name==='heading'&&replacement.type!==parent.type)return false;
        const tr=view.state.tr.replaceWith($from.before(),$from.after(),replacement);
        tr.setSelection(TextSelection.near(tr.doc.resolve($from.before()+replacement.nodeSize),-1));
        view.dispatch(tr.setStoredMarks([]));return true;
      },
      handleDOMEvents:{blur(view){
        if(editing())return false;
        let syntax=false;view.state.doc.descendants(node=>{if(node.isText&&!node.marks.length&&/[$*_~`[\]<>#|]/.test(node.text!))syntax=true;});
        if(view.editable&&syntax)view.dispatch(view.state.tr.setMeta(finishMarkdown,true));return false;
      }},
    },
    appendTransaction(transactions,old,state){
      if(editing()||transactions.some(isHistoryTransaction))return;
      const finish=transactions.some(tr=>tr.getMeta(finishMarkdown));
      if(!finish&&old.selection.eq(state.selection))return;
      const tr=state.tr;
      state.doc.descendants((node,pos)=>{
        if(!['paragraph','heading'].includes(node.type.name)||!node.content.size)return;
        // While editing, retain incomplete syntax and the caret's source position.
        if(!finish&&state.selection.from>pos&&state.selection.to<pos+node.nodeSize)return false;
        // Only revisit text blocks containing literal Markdown punctuation.
        let literal=false;node.forEach(child=>{if(child.isText&&!child.marks.length&&/[$*_~`[\]<>#|]/.test(child.text!))literal=true;});
        if(!literal)return false;
        const wrapper=state.schema.nodes.doc.create(null,state.schema.nodes.paragraph.create(null,node.content));
        const parsed=parse(serialize(wrapper));if(!parsed||!parsed.content.size)return false;
        let content=parsed.content;
        if(node.type.name==='heading'){
          if(parsed.childCount!==1||parsed.firstChild!.type.name!=='paragraph')return false;
          content=content.replaceChild(0,node.copy(parsed.firstChild!.content));
        }
        if(content.childCount===1&&content.firstChild!.eq(node))return false;
        if(content.childCount===1&&content.firstChild!.type.name==='math_block'&&!content.firstChild!.attrs.value)return false;
        const $pos=state.doc.resolve(pos);
        if(!$pos.parent.canReplace($pos.index(),$pos.index()+1,content))return false;
        tr.replaceWith(tr.mapping.map(pos),tr.mapping.map(pos+node.nodeSize),content);return false;
      });
      if(tr.docChanged)return tr;
    },
  }));
}
