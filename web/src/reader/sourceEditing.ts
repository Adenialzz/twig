import type {KeyboardEvent} from 'react';

function applyEdit(
  el:HTMLTextAreaElement,
  start:number,
  end:number,
  replacement:string,
  selStart:number,
  selEnd:number,
  onChange:(value:string)=>void,
){
  const max=el.maxLength;
  if(max>0&&el.value.length-(end-start)+replacement.length>max)return false;
  const before=el.value;
  el.setSelectionRange(start,end);
  if(typeof document.execCommand==='function'){
    const ok=replacement===''?document.execCommand('delete'):document.execCommand('insertText',false,replacement);
    if(ok&&el.value!==before){
      el.setSelectionRange(selStart,selEnd);
      return true;
    }
  }
  const next=before.slice(0,start)+replacement+before.slice(end);
  el.value=next;
  el.setSelectionRange(selStart,selEnd);
  onChange(next);
  return true;
}

function nextContinuation(beforeCaret:string,afterCaret:string):{continueText?:string;clear?:boolean}{
  const quoteMatch=/^([ \t]*(?:>[ \t]?)+)(.*)$/.exec(beforeCaret);
  const quote=quoteMatch?quoteMatch[1]:'';
  const rest=quoteMatch?quoteMatch[2]:beforeCaret;

  const task=/^([ \t]*)([-*+])[ \t]+\[[ xX]\]([ \t]*)(.*)$/.exec(rest);
  if(task){
    if(!task[4].trim()&&!afterCaret.trim())return {clear:true};
    return {continueText:`\n${quote}${task[1]}${task[2]} [ ] `};
  }
  const bullet=/^([ \t]*)([-*+])([ \t]+)(.*)$/.exec(rest);
  if(bullet&&!/^[-*](?:[ \t]*[-*]){2,}$/.test((rest+afterCaret).trim())){
    if(!bullet[4].trim()&&!afterCaret.trim())return {clear:true};
    return {continueText:`\n${quote}${bullet[1]}${bullet[2]}${bullet[3]}`};
  }
  const ordered=/^([ \t]*)(\d+)([.)])([ \t]+)(.*)$/.exec(rest);
  if(ordered){
    if(!ordered[5].trim()&&!afterCaret.trim())return {clear:true};
    return {continueText:`\n${quote}${ordered[1]}${Number(ordered[2])+1}${ordered[3]}${ordered[4]}`};
  }
  if(quoteMatch){
    if(!quoteMatch[2].trim()&&!afterCaret.trim())return {clear:true};
    const normalized=quote.endsWith(' ')||quote.endsWith('\t')?quote:quote+' ';
    return {continueText:`\n${normalized}`};
  }
  return {};
}

export function handleSourceKeyDown(event:KeyboardEvent<HTMLTextAreaElement>,onChange:(value:string)=>void){
  const el=event.currentTarget;
  if(event.nativeEvent.isComposing||el.disabled||el.readOnly)return;

  if(event.key==='Tab'&&!event.metaKey&&!event.ctrlKey&&!event.altKey){
    event.preventDefault();
    const start=el.selectionStart,end=el.selectionEnd,value=el.value;
    const lineStart=value.lastIndexOf('\n',start-1)+1;
    const isListLine=/^[ \t]*(?:>[ \t]?)*(?:[-*+][ \t]+|\d+[.)][ \t]+)/.test(value.slice(lineStart,value.indexOf('\n',start)===-1?value.length:value.indexOf('\n',start)));
    if(!event.shiftKey&&start===end&&!isListLine&&start>lineStart&&value.slice(lineStart,start).trim().length>0){
      applyEdit(el,start,end,'  ',start+2,start+2,onChange);
      return;
    }
    const effectiveEnd=end>start&&value[end-1]==='\n'?end-1:end;
    const rawEnd=value.indexOf('\n',effectiveEnd);
    const lineEnd=rawEnd===-1?value.length:rawEnd;
    const lines=value.slice(lineStart,lineEnd).split('\n');
    if(!event.shiftKey){
      if(lines.length===1){
        const nextStart=start===end?start+2:start===lineStart?lineStart:start+2;
        applyEdit(el,lineStart,lineStart,'  ',nextStart,end+2,onChange);
      }else{
        const replacement=lines.map(line=>'  '+line).join('\n');
        const nextStart=start===end?start+2:start===lineStart?lineStart:start+2;
        const nextEnd=start===end?start+2:end+lines.length*2;
        applyEdit(el,lineStart,lineEnd,replacement,nextStart,nextEnd,onChange);
      }
    }else{
      let removedFirst=0,removedTotal=0;
      const out=lines.map((line,index)=>{
        const m=/^(?:  | |\t)/.exec(line);
        const count=m?m[0].length:0;
        if(index===0)removedFirst=count;
        removedTotal+=count;
        return line.slice(count);
      });
      if(!removedTotal)return;
      const nextStart=Math.max(lineStart,start-removedFirst);
      const nextEnd=Math.max(nextStart,end-removedTotal);
      if(lines.length===1){
        applyEdit(el,lineStart,lineStart+removedFirst,'',nextStart,nextEnd,onChange);
      }else{
        applyEdit(el,lineStart,lineEnd,out.join('\n'),nextStart,nextEnd,onChange);
      }
    }
    return;
  }

  if(event.key==='Enter'&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey&&el.selectionStart===el.selectionEnd){
    const start=el.selectionStart,value=el.value;
    const lineStart=value.lastIndexOf('\n',start-1)+1;
    const rawEnd=value.indexOf('\n',start);
    const lineEnd=rawEnd===-1?value.length:rawEnd;
    const action=nextContinuation(value.slice(lineStart,start),value.slice(start,lineEnd));
    if(action.clear){
      event.preventDefault();
      applyEdit(el,lineStart,lineEnd,'',lineStart,lineStart,onChange);
    }else if(action.continueText){
      event.preventDefault();
      const caret=start+action.continueText.length;
      applyEdit(el,start,start,action.continueText,caret,caret,onChange);
    }
  }
}
