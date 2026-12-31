export type Anchor={quote:string;prefix:string;suffix:string;start:number};
export type Annotation={id:string;anchor:Anchor;comments:{id:string;text:string}[]};
const excluded='.katex,.mermaid-diagram,.mermaid-error,code.language-mermaid,.bilingual-source,.bilingual-peek,.citation-ref,.citation-popover,.code-copy';
const blockElements='p,h1,h2,h3,h4,h5,h6,ul,ol,li,blockquote,pre,hr,table,div,details';
export function textNodes(root:HTMLElement) {
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:node=>node.parentElement?.closest(excluded)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
  const nodes:Text[]=[];
  while(walker.nextNode())nodes.push(walker.currentNode as Text);
  return nodes;
}
export function locateRange(text:string,anchor:Anchor):{start:number;end:number}|null {
  const candidates:number[]=[];
  for(let pos=text.indexOf(anchor.quote);pos!==-1;pos=text.indexOf(anchor.quote,pos+1))candidates.push(pos);
  const contextual=candidates.filter(pos=>(!anchor.prefix||text.slice(Math.max(0,pos-anchor.prefix.length),pos)===anchor.prefix)&&(!anchor.suffix||text.slice(pos+anchor.quote.length,pos+anchor.quote.length+anchor.suffix.length)===anchor.suffix));
  if(contextual.length===1)return {start:contextual[0],end:contextual[0]+anchor.quote.length};
  if(candidates.length===1)return {start:candidates[0],end:candidates[0]+anchor.quote.length};
  // 空白归一化兜底：原文仅改动空格或换行时仍尽量唯一锚定，并返回实际匹配起止范围。
  const normQuote=anchor.quote.replace(/\s+/g,' ').trim();
  if(!normQuote)return null;
  const escaped=normQuote.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/ /g,'\\s+');
  const fuzzy=[...text.matchAll(new RegExp(escaped,'g'))];
  return fuzzy.length===1?{start:fuzzy[0].index!,end:fuzzy[0].index!+fuzzy[0][0].length}:null;
}
function inExcluded(node:Node){
  const el=node.nodeType===Node.ELEMENT_NODE?node as Element:node.parentElement;
  return !!el?.closest('.bilingual-source,.bilingual-peek,.code-copy');
}
export function selectionAnchor(root:HTMLElement,range:Range):Anchor|null {
  if(!root.contains(range.startContainer)||!root.contains(range.endContainer)||range.collapsed)return null;
  if(inExcluded(range.startContainer)||inExcluded(range.endContainer))return null;
  const nodes=textNodes(root), text=nodes.map(n=>n.data).join('');
  let offset=0,start:number|undefined,end:number|undefined;
  for(const node of nodes){
    if(range.intersectsNode(node)){
      const from=node===range.startContainer?range.startOffset:0;
      const to=node===range.endContainer?range.endOffset:node.length;
      if(to>from){start??=offset+from;end=offset+to;}
    }
    offset+=node.length;
  }
  if(start===undefined||end===undefined)return null;
  const quote=text.slice(start,end);
  if(!quote.trim()||quote.length>20000)return null;
  return {quote,start,prefix:text.slice(Math.max(0,start-64),start),suffix:text.slice(end,end+64)};
}
export function paintAnnotations(root:HTMLElement,items:Annotation[]) {
  root.querySelectorAll('mark[data-annotations]').forEach(mark=>mark.replaceWith(...mark.childNodes));
  root.normalize();
  const nodes=textNodes(root),text=nodes.map(n=>n.data).join('');
  const ranges=new Map(items.map(item=>[item.id,locateRange(text,item.anchor)]));
  const positions=new Map(items.map(item=>[item.id,ranges.get(item.id)?.start ?? null]));
  let offset=0;
  for(const node of nodes){
    const begin=offset,end=begin+node.length;offset=end;
    // Keep Markdown block separators in anchor offsets, without giving them an inline box.
    if(/^[\t\n\r ]+$/.test(node.data) && (node.previousElementSibling?.matches(blockElements) || node.nextElementSibling?.matches(blockElements)))continue;
    const spans=items.flatMap(item=>{
      const range=ranges.get(item.id);
      return range&&range.start<end&&range.end>begin?[{id:item.id,start:Math.max(begin,range.start)-begin,end:Math.min(end,range.end)-begin}]:[];
    });
    if(!spans.length)continue;
    const cuts=[...new Set([0,node.length,...spans.flatMap(s=>[s.start,s.end])])].sort((a,b)=>a-b),fragment=document.createDocumentFragment();
    for(let i=0;i<cuts.length-1;i++){
      const start=cuts[i],end=cuts[i+1],ids=spans.filter(s=>s.start<=start&&s.end>=end).map(s=>s.id);
      const value=node.data.slice(start,end);
      if(!ids.length){fragment.append(value);continue;}
      const mark=document.createElement('mark');mark.dataset.annotations=ids.join(' ');mark.textContent=value;mark.className='annotation-mark';fragment.append(mark);
    }
    node.replaceWith(fragment);
  }
  return positions;
}
