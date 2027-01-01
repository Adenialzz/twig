import {Editor, rootCtx, defaultValueCtx, remarkCtx, remarkStringifyOptionsCtx} from '@milkdown/kit/core';
import {commonmark, remarkInlineLinkPlugin, remarkPreserveEmptyLinePlugin, codeBlockSchema, paragraphSchema,markInputRules} from '@milkdown/kit/preset/commonmark';
import {gfm,strikethroughInputRule} from '@milkdown/kit/preset/gfm';
import {$node, $remark} from '@milkdown/kit/utils';
import remarkMath from 'remark-math';
import {textSpelling} from './editorText';
import type {Root, RootContent, Definition, LinkReference, ImageReference} from 'mdast';
import type {Ctx} from '@milkdown/kit/ctx';
import {isInlineFormula,markdownFormulas} from '../Markdown';

const mathRemark = $remark('wikiMath', () => remarkMath);

// GFM leaves a bare task marker as text. Keep empty tasks as tasks, without filler content.
const emptyTasks = $remark('wikiEmptyTasks', () => () => (tree:Root, file) => {
  const source=String(file);
  walk(tree,node=>{
    if(node.type!=='listItem'||node.checked!=null)return;
    const paragraph=node.children[0];
    if(paragraph?.type!=='paragraph'||paragraph.children.length!==1||paragraph.children[0].type!=='text')return;
    const raw=source.slice(paragraph.position?.start.offset,paragraph.position?.end.offset);
    const match=/^\[([ xX])\][ \t]*$/.exec(raw);
    if(match){node.checked=match[1].toLowerCase()==='x';paragraph.children=[];}
  });
});

// Keep definitions, including unused ones. References become ordinary links after editing.
const references = $remark('wikiReferences', () => () => (tree:Root, file) => {
  const definitions = new Map<string, Definition>();
  walk(tree, node => {if(node.type==='definition'&&!definitions.has(node.identifier))definitions.set(node.identifier,node);});
  walk(tree, node => {
    if(node.type==='definition')Object.assign(node,{raw:String(file).slice(node.position?.start.offset,node.position?.end.offset)});
    if(node.type!=='linkReference'&&node.type!=='imageReference')return;
    const reference=node as LinkReference|ImageReference, definition=definitions.get(reference.identifier);
    if(definition)Object.assign(node,{type:node.type==='linkReference'?'link':'image',url:definition.url,title:definition.title});
  });
});

const definition = $node('reference_definition', () => ({
  group:'block',atom:true,attrs:{raw:{default:''}},
  toDOM:node=>['pre',{'data-reference-definition':node.attrs.raw},node.attrs.raw],
  parseDOM:[{tag:'pre[data-reference-definition]',getAttrs:dom=>({raw:(dom as HTMLElement).dataset.referenceDefinition})}],
  parseMarkdown:{match:node=>node.type==='definition',runner:(state,node,type)=>{state.addNode(type,{raw:node.raw});}},
  toMarkdown:{match:node=>node.type.name==='reference_definition',runner:(state,node)=>{state.addNode('html',undefined,node.attrs.raw);}},
}));

const mathShape = $remark('wikiMathShape', () => () => (tree:Root, file) => {
  const source=String(file);
  walk(tree,node=>{
    if(node.type==='math'&&!node.value.trim()){
      Object.assign(node,{type:'paragraph',value:undefined,children:[{type:'text',value:source.slice(node.position?.start.offset,node.position?.end.offset).trimEnd()}]});return;
    }
    if(node.type!=='inlineMath')return;
    const raw=source.slice(node.position?.start.offset,node.position?.end.offset);
    const match=/^(\$+)([\s\S]*?)\1$/.exec(raw);
    if(match)Object.assign(node,{value:match[2],display:match[1].length>1});
  });
  walk(tree,node=>{
    if(node.type==='paragraph'&&node.children.length===1){
      const child=node.children[0];
      if(child.type==='inlineMath'&&(child as unknown as {display:boolean}).display)
        Object.assign(node,{type:'math',value:child.value,singleLine:true,children:undefined});
    }
  });
});

export const inlineMath = $node('math_inline', () => ({
  group:'inline',inline:true,atom:true,attrs:{value:{default:''},display:{default:false}},
  toDOM:node=>['span',{'data-math-inline':node.attrs.value,'data-display':String(node.attrs.display)},node.attrs.value],
  parseDOM:[{tag:'span[data-math-inline]',getAttrs:dom=>({value:(dom as HTMLElement).dataset.mathInline,display:(dom as HTMLElement).dataset.display==='true'})}],
  parseMarkdown:{match:node=>node.type==='inlineMath',runner:(state,node,type)=>{state.addNode(type,{value:node.value,display:!!node.display});}},
  toMarkdown:{match:node=>node.type.name==='math_inline',runner:(state,node)=>{state.addNode('inlineMath',undefined,undefined,{value:node.attrs.value,display:node.attrs.display});}},
}));

export const blockMath = $node('math_block', () => ({
  group:'block',atom:true,attrs:{value:{default:''},singleLine:{default:true}},
  toDOM:node=>['div',{'data-math-block':node.attrs.value,'data-single-line':String(node.attrs.singleLine)},node.attrs.value],
  parseDOM:[{tag:'div[data-math-block]',getAttrs:dom=>({value:(dom as HTMLElement).dataset.mathBlock,singleLine:(dom as HTMLElement).dataset.singleLine==='true'})}],
  parseMarkdown:{match:node=>node.type==='math',runner:(state,node,type)=>{state.addNode(type,{value:node.value,singleLine:!!node.singleLine});}},
  toMarkdown:{match:node=>node.type.name==='math_block',runner:(state,node)=>{state.addNode('math',undefined,undefined,{value:node.attrs.value,singleLine:node.attrs.singleLine});}},
}));

// Fenced code metadata is content too (e.g. a filename following the language).
const codeMetadata=codeBlockSchema.extendSchema(previous=>ctx=>{
  const base=previous(ctx);
  return {...base,attrs:{...base.attrs,meta:{default:null}},
    toDOM:node=>['pre',{'data-language':node.attrs.language,'data-meta':node.attrs.meta||''},['code',0]],
    parseDOM:[{tag:'pre',preserveWhitespace:'full',getAttrs:dom=>({language:(dom as HTMLElement).dataset.language||'',meta:(dom as HTMLElement).dataset.meta||null})}],
    parseMarkdown:{...base.parseMarkdown,runner:(state,node,type)=>{
      state.openNode(type,{language:node.lang||'',meta:node.meta||null});
      if(node.value)state.addText(String(node.value));
      state.closeNode();
    }},
    toMarkdown:{...base.toMarkdown,runner:(state,node)=>{
      state.addNode('code',undefined,node.textContent,{lang:node.attrs.language,meta:node.attrs.meta});
    }},
  };
});

// GFM task items require a paragraph's children even when it is empty.
const paragraphs=paragraphSchema.extendSchema(previous=>ctx=>{
  const base=previous(ctx);
  return {...base,toMarkdown:{...base.toMarkdown,runner:(state,node)=>{
    if(!node.content.size)state.addNode('paragraph',[]);
    else base.toMarkdown.runner(state,node);
  }}};
});

function walk(node:Root|RootContent, visit:(node:Root|RootContent)=>void){
  visit(node);
  if('children' in node&&node.children)for(const child of node.children)walk(child as RootContent,visit);
}

export function adjacentFormulaLines(ctx:Ctx,source:string){
  const lines=new Set<number>();
  walk(ctx.get(remarkCtx).parse(source) as Root,node=>{
    if(node.type!=='inlineMath'||!node.position)return;
    const {start,end}=node.position;
    if(/\d/.test(source[(start.offset??0)-1])||/\d/.test(source[end.offset??source.length]))lines.add(start.line);
  });
  return [...lines];
}

/** Check the original syntax before conversion; code and literal HTML are opaque. */
export function sourceModeReason(ctx:Ctx,source:string,lines?:number[]):string {
  const tree=ctx.get(remarkCtx).parse(source) as Root;
  let reason='';
  walk(tree,node=>{
    if(reason)return;
    if(node.type==='footnoteDefinition'||node.type==='footnoteReference')reason='脚注暂不支持可视编辑，请使用源码编辑';
    if(node.type==='text'){
      const raw=source.slice(node.position?.start.offset,node.position?.end.offset);
      if(/(?<!\\)(?:\\\(|\\\[|\\begin\{)/.test(raw)&&(raw.includes('\\begin{')||markdownFormulas(raw).length))reason='此文包含括号公式或裸 TeX 环境，请使用源码编辑';
      else if(/(?<!\\)(?:!?\[\[[^\]]+\]\]|==[^=\n]+==|^:::+)/m.test(raw))reason='此文包含暂未支持的扩展语法，请使用源码编辑';
    }
    if(node.type==='math'&&node.meta)reason='带附加标记的公式块请使用源码编辑';
    if(node.type==='inlineMath'&&!isInlineFormula(source.slice(node.position?.start.offset,node.position?.end.offset)))
      reason='此文包含预览不支持的行内公式格式，请使用源码编辑';
    if(reason&&node.position)lines?.push(node.position.start.line);
  });
  return reason;
}

export function syntaxEditor(root:HTMLElement) {
  const excluded=new Set([...remarkPreserveEmptyLinePlugin,...remarkInlineLinkPlugin,...markInputRules]);
  return Editor.make().config(ctx=>{
    ctx.set(rootCtx,root);ctx.set(defaultValueCtx,'');
    ctx.update(remarkStringifyOptionsCtx,options=>({...options,
      bullet:'-' as const,fences:true,handlers:{...options.handlers,
        text:node=>node.value,
        break:()=> '  \n',
        math:node=>!node.singleLine||!node.value||node.value.includes('\n')||node.value.endsWith('\\')?`$$\n${node.value}\n$$`:`$$${node.value}$$`,
        inlineMath:node=>`${node.display?'$$':'$'}${node.value}${node.display?'$$':'$'}`,
      },
    }));
  }).use(textSpelling).use(commonmark.filter(plugin=>!excluded.has(plugin))).use(gfm.filter(plugin=>plugin!==strikethroughInputRule))
    .use(emptyTasks).use(mathRemark).use(mathShape).use(references).use(definition).use(inlineMath).use(blockMath).use(codeMetadata).use(paragraphs);
}
