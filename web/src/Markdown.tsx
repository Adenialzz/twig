import {copyToClipboard} from './clipboard';
import {mountInteractive} from './reader/interactive';
import {memo, useEffect, useMemo, useRef, useState} from 'react';
import MarkdownIt from 'markdown-it';
import {PageToc} from './reader/PageToc';
import {mergeBilingualHtml, type BilingualMode} from './reader/bilingual';
import {foldCitations, type CitationItem} from './reader/citations';
import {useAnnotations} from './reader/useAnnotations';
import texmath from 'markdown-it-texmath';
import katex from 'katex';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdownLang from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import {fileURL} from './library';
import {href} from './route';
import type {FileOpenTarget,Library,Route} from './types';

for (const [name, lang] of [
  ['bash', bash], ['sh', bash], ['shell', bash], ['cpp', cpp], ['c', cpp], ['css', css],
  ['diff', diff], ['go', go], ['javascript', javascript], ['js', javascript], ['json', json],
  ['markdown', markdownLang], ['md', markdownLang], ['python', python], ['py', python],
  ['rust', rust], ['sql', sql], ['typescript', typescript], ['ts', typescript],
  ['xml', xml], ['html', xml], ['yaml', yaml], ['yml', yaml],
] as const) hljs.registerLanguage(name, lang);

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function highlightCodeLines(code: string, language?: string): string[] {
  const html = language && hljs.getLanguage(language)
    ? hljs.highlight(code, {language, ignoreIllegals: true}).value
    : escapeHtml(code);
  const rawLines = html.split('\n');
  const openTags: string[] = [];
  return rawLines.map(line => {
    const prefix = openTags.join('');
    const tagRe = /<\/?span\b[^>]*>/g;
    let match: RegExpExecArray | null;
    while ((match = tagRe.exec(line))) {
      if (match[0].startsWith('</')) openTags.pop();
      else openTags.push(match[0]);
    }
    const suffix = '</span>'.repeat(openTags.length);
    return prefix + line + suffix;
  });
}

export function workspaceRawUrl(workspace: string, path: string, version?: number) {
  const params = new URLSearchParams({workspace, path});
  if (version) params.set('v', String(version));
  return '/api/agent/raw?' + params.toString();
}

export function parseAgentTarget(raw: string, basePath = ''): FileOpenTarget | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  if (/^(?:https?|mailto|data|javascript|tel):/i.test(trimmed)) return null;
  let pathPart = trimmed;
  let hashPart = '';
  if (trimmed.startsWith('file://')) {
    try {
      const parsed = new URL(trimmed);
      pathPart = decode(parsed.pathname);
      hashPart = decode(parsed.hash.slice(1));
    } catch {
      return null;
    }
  } else {
    const hashIdx = trimmed.indexOf('#');
    if (hashIdx >= 0) {
      pathPart = trimmed.slice(0, hashIdx);
      hashPart = decode(trimmed.slice(hashIdx + 1));
    }
    pathPart = decode(pathPart);
  }
  let line: number | undefined;
  let endLine: number | undefined;
  const hashLine = /^L(\d+)(?:-L?(\d+))?$/i.exec(hashPart);
  if (hashLine) {
    line = Number(hashLine[1]);
    if (hashLine[2]) endLine = Number(hashLine[2]);
  }
  const suffixLine = /:(\d+)(?::\d+)?(?:-(\d+))?$/.exec(pathPart);
  if (suffixLine) {
    pathPart = pathPart.slice(0, suffixLine.index);
    if (!line) {
      line = Number(suffixLine[1]);
      if (suffixLine[2]) endLine = Number(suffixLine[2]);
    }
  }
  if (!pathPart) return null;
  if (!pathPart.startsWith('/')) {
    try {
      const resolved = new URL(pathPart, 'https://workspace.local/' + (basePath && basePath !== 'README.md' ? basePath : ''));
      pathPart = decode(resolved.pathname).replace(/^\/+/, '');
    } catch {
      pathPart = pathPart.replace(/^\.\//, '');
    }
  }
  return {path: pathPart, line, endLine};
}

const markdown = new MarkdownIt({html:false,linkify:true,highlight(code,language) {
  return language && hljs.getLanguage(language) ? hljs.highlight(code,{language,ignoreIllegals:true}).value : '';
}}).use(texmath,{engine:katex,delimiters:['dollars','brackets','beg_end'],katexOptions:{throwOnError:false,trust:false,strict:'ignore'}});
const defaultValidateLink = markdown.validateLink;
markdown.validateLink = (url: string) => defaultValidateLink(url) || /^file:\/\/\//i.test(url.trim());
markdown.linkify.set({fuzzyLink:false});
// Chinese punctuation inside bold text is often followed immediately by the next word.
markdown.inline.ruler.before('emphasis','chinese-label-ending',(state,silent)=>{
  const {src,pos}=state;
  if(silent || !src.startsWith('**',pos) || pos+2>=state.posMax || !'：，。；！？、）》」』】”’'.includes(src[pos-1]))return false;
  const next=String.fromCodePoint(src.codePointAt(pos+2)!);
  if(!/[\p{L}\p{N}]/u.test(next))return false;
  for(let i=0;i<2;i++){
    state.push('text','',0).content='*';
    state.delimiters.push({marker:42,length:2,token:state.tokens.length-1,end:-1,open:true,close:true});
  }
  state.pos+=2;
  return true;
});
// Parse only these attribute-free text formatting tags. Other HTML stays escaped.
markdown.inline.ruler.before('html_inline','text-formatting-tags',(state,silent)=>{
  if(state.src[state.pos]!=='<')return false;
  const match=/^<(br\s*\/?|(\/?)(sup|sub))>/i.exec(state.src.slice(state.pos,state.posMax));
  if(!match)return false;
  if(!silent){
    if(!match[3])state.push('hardbreak','br',0);
    else {
      // Keep unmatched tags from changing the parser's emphasis/link nesting.
      state.push('html_inline','',0).content='<'+match[2]+match[3].toLowerCase()+'>';
    }
  }
  state.pos+=match[0].length;
  return true;
});
const alertLabels:Record<string,string>={NOTE:'备注',TIP:'提示',IMPORTANT:'重要',WARNING:'警告',CAUTION:'注意'};
markdown.core.ruler.before('inline','github-alerts',state=>{
  for(let i=0;i<state.tokens.length-2;i++){
    const quote=state.tokens[i],paragraph=state.tokens[i+1],inline=state.tokens[i+2];
    if(quote.type!=='blockquote_open'||paragraph.type!=='paragraph_open'||inline.type!=='inline')continue;
    const marker=/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/.exec(inline.content);
    if(!marker)continue;
    quote.attrSet('data-alert',marker[1]);
    inline.content=inline.content.slice(marker[0].length);
  }
});
// Accept padding inside a single-dollar formula without rewriting its source.
// Keep the existing delimiter, single-line and adjacent-digit boundaries.
markdown.inline.ruler.before('math_inline','padded_inline_math',(state,silent)=>{
  const start=state.pos,before=state.src[start-1]||'';
  if(state.src[start]!=='$'||state.src[start+1]==='$'||/[\\$0-9]/.test(before))return false;
  const match=/^\$([^$\r\n]*?)\$/.exec(state.src.slice(start));
  if(!match)return false;
  const value=match[1],after=state.src[start+match[0].length]||'';
  if(!/^[ \t]|[ \t]$/.test(value)||!value.trim()||value.endsWith('\\')||/[0-9$]/.test(after))return false;
  if(!silent){const token=state.push('math_inline','math',0);token.content=value;token.markup='$';}
  state.pos+=match[0].length;return true;
});
// Inspect the original marker before rendering so escaped brackets and links stay literal.
// Task status is also part of markdownSemantics, including tasks with no text.
markdown.core.ruler.after('inline','task-items',state=>{
  for(let index=0;index<state.tokens.length-2;index++){
    const item=state.tokens[index],paragraph=state.tokens[index+1],inline=state.tokens[index+2];
    if(item.type!=='list_item_open'||paragraph.type!=='paragraph_open'||inline.type!=='inline')continue;
    const match=/^\[([ xX])\](?:[ \t]+|$)/.exec(inline.content),lead=inline.children?.[0];
    if(!match||lead?.type!=='text')continue;
    lead.content=lead.content.slice(match[0].length);
    item.attrSet('data-task-checked',String(match[1].toLowerCase()==='x'));
  }
});
export function isInlineFormula(source:string){
  const tokens=markdown.parseInline(source,{})[0]?.children;
  return tokens?.length===1&&tokens[0].type.startsWith('math_inline');
}
export function markdownFormulas(source:string){
  return markdown.parse(source,{}).flatMap(token=>token.children||[token])
    .filter(token=>token.type.startsWith('math_'))
    .map(token=>({value:token.content.trim(),display:token.type.includes('block')||token.type==='math_inline_double'}));
}
// Independent reading semantics for the editor's import check. Paragraph spacing,
// list markers and table padding may normalize; content and formatting may not.
export function markdownSemantics(text:string){
  return JSON.stringify(readingParts(markdown.parse(text,{})));
}
function readingParts(tokens:ReturnType<typeof markdown.parse>,lines?:number[]){
  let line=1,pendingLine=1;
  const result:unknown[]=[];
  let pending='';
  const flush=(beforeDisplay=false)=>{
    let value=pending.replace(/\s+/g,' ');
    if(beforeDisplay)value=value.trimEnd();
    const previous=result.at(-1) as unknown[]|undefined;
    if(previous?.[0]==='math'&&previous[1]==='display')value=value.trimStart();
    if(value){lines?.push(pendingLine);result.push(['text',value]);}pending='';
  };
  const visit=(tokens:ReturnType<typeof markdown.parse>)=>{
    for(const token of tokens){
      if(token.map)line=token.map[0]+1;
      if(!pending)pendingLine=line;
      if(token.type==='inline'){visit(token.children||[]);continue;}
      if(token.type==='text'){pending+=token.content;continue;}
      if(token.type==='softbreak'){pending+=' ';continue;}
      if(['paragraph_open','paragraph_close','thead_open','thead_close','tbody_open','tbody_close'].includes(token.type))continue;
      const display=token.type.includes('block')||token.type==='math_inline_double';
      flush(token.type.startsWith('math_')&&display);
      lines?.push(line);
      if(token.type.startsWith('math_'))result.push(['math',display?'display':'inline',token.content,token.type.endsWith('_eqno')?token.info:'']);
      else if(token.type==='image')result.push(['image',token.attrGet('src'),token.content,token.attrGet('title')||'']);
      else if(token.type==='fence'||token.type==='code_block')result.push(['code',token.info,token.content]);
      else {
        const attrs=token.attrs?.filter(([key,value])=>key!=='style'||value!=='text-align:left')||[];
        result.push([token.type,token.tag,token.content,attrs]);
      }
    }
  };
  visit(tokens);flush();return result;
}

// Only diagnose indentation when aligning actual sibling markers resolves the entire difference.
export function readingDifference(source:string,serialized:string){
  const tokens=markdown.parse(source,{}),rows=source.split('\n');
  const changes:number[]=[],widths=new Set<number>();
  let indent=0;
  for(const token of tokens){
    if(!token.map)continue;
    const start=token.map[0],row=rows[start];
    if(token.level===0&&(token.type==='ordered_list_open'||token.type==='bullet_list_open'))
      indent=row.length-row.trimStart().length;
    if(token.type!=='list_item_open'||token.level!==1)continue;
    const spaces=row.match(/^ +(?=(?:\d+[.)]|[-+*])\s)/)?.[0].length;
    if(spaces&&spaces>indent){
      rows[start]=row.slice(spaces-indent);
      changes.push(start+1);widths.add(spaces-indent);
    }
  }
  const after=readingParts(markdown.parse(serialized,{}));
  if(changes.length&&markdownSemantics(rows.join('\n'))===JSON.stringify(after)){
    const extra=widths.size===1?`${[...widths][0]} 个`:'多余的';
    return {lines:changes,message:`列表缩进可能影响排版\n请删去行首 ${extra}空格，与同级首项对齐。`};
  }
  const lines:number[]=[];
  const before=readingParts(tokens,lines);
  const index=before.findIndex((part,i)=>JSON.stringify(part)!==JSON.stringify(after[i]));
  return {lines:lines.length?[lines[index<0?lines.length-1:index]]:[],message:'可视编辑可能改变这段内容的显示效果\n请检查附近的 Markdown 标记。'};
}
const slug = (text: string) => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu,'').replace(/\s/g,'-');
function decode(value: string) {
  try {return decodeURIComponent(value);} catch {return value;}
}
export function renderMarkdown(text: string, path: string, library: Library, route: Route, origin: string, agentWorkspace?: string) {
  // Transform only the parsed Markdown fragment. React owns the surrounding UI.
  const body = new DOMParser().parseFromString(markdown.render(text), 'text/html').body;
  const seen = new Map<string, number>();
  body.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(heading=>{
    const id=slug(heading.textContent || ''), count=seen.get(id) || 0;
    heading.id=count ? `${id}-${count}` : id;
    seen.set(id,count+1);
  });
  body.querySelectorAll('section.eqno').forEach(equation=>{
    const label=equation.lastElementChild?.textContent?.match(/^\((\d+)\)$/)?.[1];
    if(label && !seen.has(label)){equation.id=label;seen.set(label,1);}
  });
  const headings=[...body.querySelectorAll('h2,h3')].map(h=>({id:h.id,text:h.textContent || '',level:Number(h.tagName.slice(1))}));
  body.querySelectorAll('li[data-task-checked]').forEach(item=>{
    const checkbox=body.ownerDocument.createElement('input');checkbox.type='checkbox';checkbox.disabled=true;checkbox.defaultChecked=item.getAttribute('data-task-checked')==='true';
    checkbox.setAttribute('aria-label',checkbox.checked?'已完成':'未完成');
    const content=item.firstElementChild?.tagName==='P'?item.firstElementChild:item;
    content.prepend(checkbox);item.classList.add('task-list-item');item.removeAttribute('data-task-checked');
  });
  // Obsidian 风格 callout：`> [!type]- 标题` 默认折叠，`[!type]+` 默认展开；首行是标题，其余是正文。
  body.querySelectorAll('blockquote').forEach(quote=>{
    if(quote.dataset.alert){
      const note=body.ownerDocument.createElement('aside'),title=body.ownerDocument.createElement('strong');
      note.className='callout';
      title.textContent=alertLabels[quote.dataset.alert];
      if(!quote.firstElementChild?.hasChildNodes())quote.firstElementChild?.remove();
      note.append(title,...quote.childNodes);
      quote.replaceWith(note);
      return;
    }
    const first=quote.firstElementChild, lead=first?.tagName==='P' ? first.firstChild : null;
    const match=lead?.nodeType===Node.TEXT_NODE ? /^\[!\w+\]([+-])[ \t]*/.exec(lead.textContent!) : null;
    if(!match)return;
    lead!.textContent=lead!.textContent!.slice(match[0].length);
    const doc=body.ownerDocument, details=doc.createElement('details'), summary=doc.createElement('summary');
    details.className='callout';
    if(match[1]==='+')details.setAttribute('open','');
    while(first!.firstChild){
      const node=first!.firstChild, cut=node.nodeType===Node.TEXT_NODE ? node.textContent!.indexOf('\n') : -1;
      if(cut<0){summary.append(node);continue;}
      summary.append(node.textContent!.slice(0,cut));node.textContent=node.textContent!.slice(cut+1);
      break;
    }
    if(!first!.textContent!.trim())first!.remove();
    details.append(summary,...quote.childNodes);
    quote.replaceWith(details);
  });
  body.querySelectorAll('table').forEach(table=>{
    const wrap=body.ownerDocument.createElement('div');wrap.className='table-scroll';table.before(wrap);wrap.append(table);
  });
  const base=new URL(fileURL(path),origin);
  const safeURL=(raw:string)=>{try{return new URL(raw,base);}catch{return null;}};
  body.querySelectorAll('a[href]').forEach(link=>{
    const rawHref=link.getAttribute('href')!;
    if(agentWorkspace){
      const fileTarget=parseAgentTarget(rawHref,path);
      if(fileTarget){
        link.setAttribute('href','#agent-file');
        link.setAttribute('data-agent-file',fileTarget.path);
        if(fileTarget.line)link.setAttribute('data-agent-line',String(fileTarget.line));
        if(fileTarget.endLine)link.setAttribute('data-agent-end-line',String(fileTarget.endLine));
        link.classList.add('agent-file-link');
        return;
      }
    }
    const target=safeURL(rawHref);
    if(!target)return;
    if(target.origin===origin){
      let targetPath=decode(target.pathname).slice(1);
      const prefix=library.root.replace(/^\//,'')+'/';
      if(targetPath.startsWith(prefix)) targetPath=targetPath.slice(prefix.length);
      targetPath=targetPath.replace(/(\.md):\d+(?::\d+)?$/,'$1');
      const anchor=decode(target.hash.slice(1));
      if(targetPath===path && anchor){
        link.setAttribute('href',href({...route,anchor}));link.setAttribute('data-scroll',anchor);
      } else if(library.pathRoutes.has(targetPath)) link.setAttribute('href',href({...library.pathRoutes.get(targetPath),anchor}));
      else if(targetPath.endsWith('.md')) link.setAttribute('href',href({page:'library',path:targetPath,anchor}));
      else link.setAttribute('href',target.href);
    } else {link.setAttribute('target','_blank');link.setAttribute('rel','noopener noreferrer');}
  });
  foldCitations(body);
  body.querySelectorAll('img').forEach(img=>{
    const rawSrc=img.getAttribute('src')!;
    if(agentWorkspace){
      const imgTarget=parseAgentTarget(rawSrc,path);
      if(imgTarget){
        img.src=workspaceRawUrl(agentWorkspace,imgTarget.path);
        img.setAttribute('data-agent-image',imgTarget.path);
        img.classList.add('agent-clickable-image');
      } else {
        const resolved=safeURL(rawSrc);
        if(resolved)img.src=resolved.href;
      }
    } else {
      const resolved=safeURL(rawSrc);
      if(resolved)img.src=resolved.href;
    }
    img.setAttribute('loading','lazy');img.setAttribute('referrerpolicy','no-referrer');
    const block=img.closest('p, li, td, th, h1, h2, h3, h4, h5, h6');
    if(block?.textContent?.trim()) img.classList.add('inline-icon');
  });
  body.querySelectorAll('p').forEach(paragraph=>{
    if(paragraph.children.length>1 && !paragraph.textContent?.trim() &&
      [...paragraph.children].every(child=>child.tagName==='IMG')) paragraph.classList.add('image-group');
  });
  return {html:body.innerHTML,headings};
}
export const Markdown = memo(function Markdown({text,path='README.md',library,route={},tocTarget,annotationKey,annotationTarget,bilingualSource,bilingualMode='zh',agentWorkspace,onOpenFile}: {
  text: string; path?: string; library: Library; route?: Route; tocTarget?: HTMLElement | null; annotationKey?: string; annotationTarget?: HTMLElement | null;
  bilingualSource?: { text: string; path: string }; bilingualMode?: BilingualMode;
  agentWorkspace?: string; onOpenFile?: (target: FileOpenTarget) => void;
}) {
  const baseRoute=useMemo(()=>({...route,anchor:'',annotation:''}),[href({...route,anchor:'',annotation:''})]);
  const baseRouteKey=href(baseRoute);
  const rendered=useMemo(()=>{
    const main=renderMarkdown(text,path,library,baseRoute,location.origin,agentWorkspace);
    if(!bilingualSource)return main;
    const source=renderMarkdown(bilingualSource.text,bilingualSource.path,library,{...baseRoute,view:'source'},location.origin,agentWorkspace);
    return {html:mergeBilingualHtml(main.html,source.html),headings:main.headings};
  },[text,path,library,baseRouteKey,bilingualSource?.text,bilingualSource?.path,agentWorkspace]);
  const article=useRef<HTMLElement>(null);
  const popoverRef=useRef<HTMLDivElement>(null);
  const [current,setCurrent]=useState('');
  const [citation,setCitation]=useState<{items:CitationItem[];anchor:HTMLButtonElement;pos?:{top:number;left:number}}|null>(null);
  const supportsPopover=typeof HTMLElement!=='undefined' && 'popover' in HTMLElement.prototype;
  const supportsAnchorPos=typeof CSS!=='undefined' && typeof CSS.supports==='function' && CSS.supports('position-area: block-end');
  const clearCitationAnchor=(btn?:HTMLButtonElement|null)=>{
    if(!btn)return;
    btn.removeAttribute('data-citation-anchor');
    btn.setAttribute('aria-expanded','false');
  };
  const closeCitation=()=>{
    if(citation)clearCitationAnchor(citation.anchor);
    const el=popoverRef.current;
    if(supportsPopover && el?.matches?.(':popover-open'))el.hidePopover();
    setCitation(null);
  };
  useEffect(()=>{
    setCitation(prev=>{if(prev)clearCitationAnchor(prev.anchor);return null;});
  },[rendered.html]);
  useEffect(()=>{
    const el=popoverRef.current;
    if(!el)return;
    if(supportsPopover){
      if(citation){
        if(!el.matches?.(':popover-open'))el.showPopover();
      } else if(el.matches?.(':popover-open')){
        el.hidePopover();
      }
      const onToggle=(event:Event)=>{
        if((event as ToggleEvent).newState==='closed'){
          setCitation(prev=>{if(prev)clearCitationAnchor(prev.anchor);return null;});
        }
      };
      el.addEventListener('toggle',onToggle);
      return ()=>el.removeEventListener('toggle',onToggle);
    }
    if(!citation)return;
    const onPointerDown=(event:PointerEvent)=>{
      const target=event.target as Node|null;
      if(target && (el.contains(target) || citation.anchor.contains(target)))return;
      closeCitation();
    };
    const onKeyDown=(event:KeyboardEvent)=>{if(event.key==='Escape')closeCitation();};
    document.addEventListener('pointerdown',onPointerDown);
    document.addEventListener('keydown',onKeyDown);
    return ()=>{document.removeEventListener('pointerdown',onPointerDown);document.removeEventListener('keydown',onKeyDown);};
  },[citation,supportsPopover]);
  const outline=!!tocTarget && rendered.headings.length>0;
  useEffect(()=>{
    const root=article.current!;
    root.innerHTML=rendered.html;
    root.querySelectorAll<HTMLElement>('pre > code:not(.language-mermaid)').forEach(code=>{
      const pre=code.parentElement!;
      if(pre.querySelector('.code-copy'))return;
      const btn=document.createElement('button');
      btn.type='button';btn.className='code-copy';btn.textContent='复制';btn.setAttribute('aria-label','复制代码');
      btn.onclick=()=>{
        void copyToClipboard(code.textContent||'').then(ok=>{
          if(!ok)return;
          btn.textContent='已复制';
          window.setTimeout(()=>{btn.textContent='复制';},1500);
        });
      };
      pre.append(btn);
    });
    const dispose=route.doc&&!agentWorkspace?mountInteractive(root,route.doc):undefined;
    const blocks=[...root.querySelectorAll<HTMLElement>('pre > code.language-mermaid')].filter(code=>!code.closest('.bilingual-source'));
    if(!blocks.length)return dispose;
    let cancelled=false;
    void (async()=>{
      for(const code of blocks){
        if(cancelled)return;
        try {
          const {renderDiagram}=await import('./mermaid');
          if(cancelled)return;
          const svg=await renderDiagram(code.textContent || '');
          if(cancelled)return;
          const figure=document.createElement('div');
          figure.className='mermaid-diagram';
          figure.innerHTML=svg;
          const diagram=figure.querySelector('svg');
          const width=diagram?.getAttribute('viewBox')?.split(/\s+/)[2];
          if(width)diagram!.setAttribute('width',width);
          code.parentElement!.replaceWith(figure);
        } catch(error) {
          if(cancelled)return;
          const message=document.createElement('p');
          message.className='mermaid-error';
          message.setAttribute('role','alert');
          message.textContent=`图表渲染失败，已保留源码：${error instanceof Error ? error.message : String(error)}`;
          code.parentElement!.before(message);
        }
      }
    })();
    return ()=>{cancelled=true;dispose?.();};
  },[rendered.html,route.doc,agentWorkspace]);
  useEffect(()=>{
    // 目录高亮跟随阅读区滚动：目录可见时 rAF 节流，移动端目录收起后仅在滚动结束时更新。
    const pane=article.current?.closest<HTMLElement>('.reader');
    if(!outline || !pane || !tocTarget)return;
    const headings=[...article.current!.querySelectorAll<HTMLElement>('h2[id],h3[id]')];
    if(!headings.length)return;
    let raf=0,timer=0;
    const update=()=>{
      raf=0;
      const top=pane.getBoundingClientRect().top+160;
      const passed=headings.filter(h=>h.getBoundingClientRect().top<=top);
      setCurrent(passed.at(-1)?.id || '');
    };
    const supportsScrollEnd='onscrollend' in window;
    const onScroll=()=>{
      if(tocTarget.clientWidth>0){
        if(!raf)raf=requestAnimationFrame(update);
      } else if(!supportsScrollEnd){
        window.clearTimeout(timer);
        timer=window.setTimeout(update,160);
      }
    };
    update();
    pane.addEventListener('scroll',onScroll,{passive:true});
    if(supportsScrollEnd)pane.addEventListener('scrollend',update,{passive:true});
    return ()=>{
      pane.removeEventListener('scroll',onScroll);
      if(supportsScrollEnd)pane.removeEventListener('scrollend',update);
      if(raf)cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  },[outline,tocTarget,rendered.html,bilingualMode]);
  const annotations=useAnnotations(article,annotationKey,rendered.html,annotationTarget,route.annotation);
  const altPeekActive=!!bilingualSource && bilingualMode==='zh';
  useEffect(()=>{
    const root=article.current;
    if(!root || !altPeekActive){root?.removeAttribute('data-alt-peek');return;}
    const setAlt=(active:boolean)=>{
      if(active)root.setAttribute('data-alt-peek','true');
      else root.removeAttribute('data-alt-peek');
    };
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Alt')setAlt(event.type==='keydown');};
    const onBlur=()=>setAlt(false);
    window.addEventListener('keydown',onKey);
    window.addEventListener('keyup',onKey);
    window.addEventListener('blur',onBlur);
    return ()=>{
      setAlt(false);
      window.removeEventListener('keydown',onKey);
      window.removeEventListener('keyup',onKey);
      window.removeEventListener('blur',onBlur);
    };
  },[altPeekActive]);
  const tocItems=rendered.headings.map(h=>({
    key:h.id,
    text:h.text,
    subheading:h.level===3,
    active:h.id===current,
    href:href({...route,anchor:h.id}),
    scrollId:h.id,
  }));
  return <div onClick={event=>{
    const badge=(event.target as Element).closest<HTMLButtonElement>('button.citation-badge');
    if(badge){
      event.preventDefault();
      if(citation?.anchor===badge){closeCitation();return;}
      if(citation)clearCitationAnchor(citation.anchor);
      const items=JSON.parse(badge.dataset.citations || '[]') as CitationItem[];
      badge.setAttribute('data-citation-anchor','true');
      badge.setAttribute('aria-expanded','true');
      let pos:{top:number;left:number}|undefined;
      if(!supportsAnchorPos){
        const rect=badge.getBoundingClientRect();
        const width=Math.min(380,window.innerWidth-24);
        const left=Math.max(12,Math.min(rect.left,window.innerWidth-width-12));
        const top=rect.bottom+6;
        pos={top,left};
      }
      setCitation({items,anchor:badge,pos});
      return;
    }
    const peek=(event.target as Element).closest<HTMLButtonElement>('button.bilingual-peek');
    if(peek){
      const pair=peek.closest<HTMLElement>('.bilingual-pair');
      if(pair){
        const open=pair.getAttribute('data-open')==='true';
        if(open)pair.removeAttribute('data-open');
        else pair.setAttribute('data-open','true');
        peek.setAttribute('aria-expanded',String(!open));
        peek.textContent=open?'原文':'收起';
      }
      return;
    }
    if(onOpenFile){
      const agentLink=(event.target as Element).closest<HTMLAnchorElement>('a[data-agent-file]');
      if(agentLink){
        event.preventDefault();
        const line=agentLink.dataset.agentLine?Number(agentLink.dataset.agentLine):undefined;
        const endLine=agentLink.dataset.agentEndLine?Number(agentLink.dataset.agentEndLine):undefined;
        onOpenFile({path:agentLink.dataset.agentFile!,line,endLine});
        return;
      }
      const agentImg=(event.target as Element).closest<HTMLImageElement>('img[data-agent-image]');
      if(agentImg){
        event.preventDefault();
        onOpenFile({path:agentImg.dataset.agentImage!});
        return;
      }
    }
    const link=(event.target as Element).closest<HTMLAnchorElement>('a[data-scroll]');
    if(!link)return;
    event.preventDefault();
    const target=[...article.current!.querySelectorAll<HTMLElement>('[id]')].find(node=>node.id===link.dataset.scroll);
    target?.scrollIntoView({block:'start'});
  }}>
    <PageToc tocTarget={tocTarget} items={tocItems} closeKey={path+'\n'+text} onSelect={(item,event)=>{
      event.preventDefault();
      event.stopPropagation();
      const target=[...article.current!.querySelectorAll<HTMLElement>('[id]')].find(node=>node.id===item.scrollId);
      target?.scrollIntoView({block:'start'});
    }}/>
    {annotations}
    <article ref={article} className="prose" data-bilingual={bilingualSource ? bilingualMode : undefined} />
    <div
      ref={popoverRef}
      {...(supportsPopover ? ({popover:'auto'} as Record<string,string>) : {})}
      className="citation-popover"
      role="region"
      aria-label="参考文献"
      hidden={!supportsPopover && !citation}
      style={!supportsAnchorPos && citation?.pos ? {position:'fixed',inset:'auto',margin:0,top:citation.pos.top,left:citation.pos.left} : undefined}
    >
      {citation && <ul className="citation-popover-list">
        {citation.items.map((item,idx)=><li key={`${item.num}-${idx}`} className="citation-popover-item">
          <div className="citation-popover-head">
            <span className="citation-popover-num">[{item.num}]</span>
            <a href={item.href} target="_blank" rel="noopener noreferrer" className="citation-popover-link">
              {item.label}
            </a>
          </div>
          {item.entry && <p className="citation-popover-entry">{item.entry}</p>}
        </li>)}
      </ul>}
    </div>
  </div>;
});
