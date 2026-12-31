import {useState} from 'react';
import type {QueuedMessage} from '../types';

export function Queue({items,busy,dispatching,change}:{
  items:QueuedMessage[];busy:boolean;dispatching?:boolean;
  change:(action:string,fields?:Record<string,string>)=>Promise<boolean>;
}){
  const [editing,setEditing]=useState<QueuedMessage>();
  const [target,setTarget]=useState('');
  if(!items.length)return null;
  return <section className="message-queue" aria-label="消息队列">
    <header aria-live="polite">待发送 · {items.length}
      {!busy&&!dispatching&&<button type="button" onClick={()=>void change('resume')}>继续发送</button>}
    </header>
    {items.map(({id,text},i)=>{
      const locked=dispatching&&i===0;
      const move=(to:number)=>change('move',{id,target:items[to].id});
      return <div key={id} className={target===id?'drop-target':''}
        onDragOver={e=>{if(!locked&&e.dataTransfer.types.includes('application/x-queue')){e.preventDefault();setTarget(id);}}}
        onDragLeave={()=>setTarget('')}
        onDrop={e=>{e.preventDefault();setTarget('');const from=e.dataTransfer.getData('application/x-queue');if(from&&from!==id)void change('move',{id:from,target:id});}}>
        {editing?.id===id&&!locked?<><textarea aria-label="编辑待发消息" value={editing.text} onChange={e=>setEditing({...editing,text:e.target.value})}/>
          <button disabled={!editing.text.trim()} onClick={async()=>{if(await change('edit',{id,text:editing.text}))setEditing(undefined);}}>保存</button>
          <button onClick={()=>setEditing(undefined)}>取消</button></>:<>
          <span draggable={!locked} onDragStart={e=>e.dataTransfer.setData('application/x-queue',id)} onDragEnd={()=>setTarget('')} title={text}>{locked?'发送中':'⠿'} {text}</span>
          <button disabled={i===0||!!dispatching&&i===1} onClick={()=>void move(i-1)} aria-label="上移">↑</button>
          <button disabled={locked||i===items.length-1} onClick={()=>void move(i+1)} aria-label="下移">↓</button>
          <button disabled={locked} onClick={()=>setEditing({id,text})}>编辑</button>
          <button disabled={locked} onClick={()=>void change('remove',{id})}>移除</button>
        </>}
      </div>;
    })}
  </section>;
}
