export type TocHeading={
  domIndex:number;
  level:number;
  text:string;
  offset:number;
  line:number;
};

function stripInlineMarkdown(raw:string):string{
  const codeSpans:string[]=[];
  let text=raw.replace(/(`+)([\s\S]*?)\1/g,(_m,_ticks,inner)=>{
    const token=`\u0000${codeSpans.length}\u0000`;
    codeSpans.push(inner);
    return token;
  });
  text=text.replace(/!\[([^\]]*)\]\([^)]*\)/g,'$1');
  text=text.replace(/\[([^\]]+)\]\([^)]*\)/g,'$1');
  text=text.replace(/\[([^\]]+)\]\[[^\]]*\]/g,'$1');
  text=text.replace(/~~(.+?)~~/g,'$1');
  text=text.replace(/\*\*\*(.+?)\*\*\*/g,'$1').replace(/\*\*(.+?)\*\*/g,'$1').replace(/\*(.+?)\*/g,'$1');
  text=text.replace(/(^|[^\w])___(.+?)___(?=$|[^\w])/g,'$1$2')
    .replace(/(^|[^\w])__(.+?)__(?=$|[^\w])/g,'$1$2')
    .replace(/(^|[^\w])_(.+?)_(?=$|[^\w])/g,'$1$2');
  text=text.replace(/\\([\\`*_{}[\]()#+\-.!~|>$])/g,'$1');
  text=text.replace(/\u0000(\d+)\u0000/g,(_,index)=>codeSpans[Number(index)]??'');
  return text.replace(/\s+/g,' ').trim();
}

export function extractHeadings(source:string):TocHeading[]{
  const headings:TocHeading[]=[];
  let pos=0,line=0,domIndex=0;
  let fence:{char:string;len:number}|null=null;
  let inContainer=false;
  let paraLines:string[]=[],paraOffset=0,paraLine=0;
  while(pos<=source.length){
    const nl=source.indexOf('\n',pos);
    const end=nl===-1?source.length:nl;
    const rawLine=source.slice(pos,end).replace(/\r$/,'');
    if(fence){
      const close=/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(rawLine);
      if(close&&close[1][0]===fence.char&&close[1].length>=fence.len)fence=null;
    }else if(/^[ \t]*$/.test(rawLine)){
      paraLines=[];inContainer=false;
    }else{
      const open=/^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
      if(open&&!(open[1][0]==='`'&&open[2].includes('`'))){
        fence={char:open[1][0],len:open[1].length};
        paraLines=[];inContainer=false;
      }else{
        const setext=paraLines.length>0&&/^[ ]{0,3}(=+|-+)[ \t]*$/.exec(rawLine);
        if(setext){
          const cleaned=stripInlineMarkdown(paraLines.join(' '));
          if(cleaned)headings.push({domIndex,level:setext[1][0]==='='?1:2,text:cleaned,offset:paraOffset,line:paraLine});
          domIndex++;
          paraLines=[];
        }else{
          const atx=/^[ ]{0,3}(#{1,6})(?:[ \t]+(.*?)|[ \t]*)$/.exec(rawLine);
          if(atx){
            if(inContainer&&!/^[ ]{2,}/.test(rawLine))inContainer=false;
            const cleaned=stripInlineMarkdown((atx[2]??'').replace(/[ \t]+#+[ \t]*$/,'').replace(/^#+[ \t]*$/,''));
            if(cleaned&&!inContainer)headings.push({domIndex,level:atx[1].length,text:cleaned,offset:pos,line});
            if(!inContainer)domIndex++;
            paraLines=[];
          }else if(/^[ ]{0,3}(?:(\*[ \t]*){3,}|(_[ \t]*){3,}|(-[ \t]*){3,})$/.test(rawLine)){
            paraLines=[];inContainer=false;
          }else if(/^[ ]{0,3}(?:>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))/.test(rawLine)){
            paraLines=[];inContainer=true;
          }else if(paraLines.length===0&&(/^(?: {4}|\t)/.test(rawLine)||/^[ ]{0,3}(?:\$\$|<\/?[a-zA-Z!])/.test(rawLine))){
            paraLines=[];
          }else if(!inContainer){
            if(paraLines.length===0){paraOffset=pos;paraLine=line;}
            paraLines.push(rawLine.trim());
          }
        }
      }
    }
    if(nl===-1)break;
    pos=nl+1;
    line++;
  }
  return headings;
}

export function measureTextareaOffsetTop(textarea:HTMLTextAreaElement,offset:number):number{
  const style=getComputedStyle(textarea);
  const mirror=document.createElement('div');
  mirror.style.position='fixed';
  mirror.style.visibility='hidden';
  mirror.style.pointerEvents='none';
  mirror.style.top='0';
  mirror.style.left='-99999px';
  mirror.style.width=`${textarea.clientWidth}px`;
  mirror.style.padding=style.padding;
  mirror.style.border='0';
  mirror.style.boxSizing='border-box';
  mirror.style.fontFamily=style.fontFamily;
  mirror.style.fontSize=style.fontSize;
  mirror.style.fontWeight=style.fontWeight;
  mirror.style.fontStyle=style.fontStyle;
  mirror.style.letterSpacing=style.letterSpacing;
  mirror.style.lineHeight=style.lineHeight;
  mirror.style.tabSize=style.tabSize;
  mirror.style.whiteSpace='pre-wrap';
  mirror.style.overflowWrap='anywhere';
  mirror.textContent=textarea.value.slice(0,offset);
  const marker=document.createElement('span');
  marker.textContent='\u200b';
  mirror.append(marker);
  document.body.append(mirror);
  try{
    return marker.offsetTop;
  }finally{
    mirror.remove();
  }
}
