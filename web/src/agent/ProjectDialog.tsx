import {useEffect,useRef,useState} from 'react';
import {api,errorMessage,isAbort} from '../api';
import {Icon} from '../Icon';

type Directory={path:string;parent:string;folders:string[]};
const endpoint='/api/agent/projects';

export function ProjectDialog({remove,onClose,onAdded}:{
  remove:string;onClose:()=>void;onAdded:(name:string)=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [create,setCreate]=useState(false),[name,setName]=useState('');
  const [directory,setDirectory]=useState<Directory>(),[loading,setLoading]=useState(!remove);
  const [saving,setSaving]=useState(false),[error,setError]=useState('');
  async function browse(path?:string,signal?:AbortSignal){
    setLoading(true);setError('');
    try{
      const next=await api<Directory>(endpoint,{action:'browse',path},signal);
      setDirectory(next);
      if(!create)setName(next.path.split('/').pop()||'');
    }catch(e){if(!isAbort(e))setError(errorMessage(e));}
    finally{if(!signal?.aborted)setLoading(false);}
  }
  useEffect(()=>{
    const modal=dialog.current!,abort=new AbortController();
    modal.showModal();
    if(!remove)void browse(undefined,abort.signal);
    return ()=>{abort.abort();modal.close();};
  },[]);
  async function save(){
    if(saving||loading)return;
    setSaving(true);setError('');
    try{
      await api(endpoint,remove?{action:'remove',name:remove}:{action:create?'create':'open',path:directory?.path,name:name.trim()});
      onClose();
      if(!remove)onAdded(name.trim());
    }catch(e){setSaving(false);setError(errorMessage(e));}
  }
  return <dialog ref={dialog} className="project-dialog" aria-labelledby="project-heading" onCancel={event=>{event.preventDefault();if(!saving)onClose();}}>
    <form onSubmit={event=>{event.preventDefault();void save();}}>
      <h2 id="project-heading">{remove?'移除项目':'添加项目'}</h2>
      {remove?<p>从工作台移除「{remove}」？磁盘文件和历史会话都会保留。恢复原项目后才能继续会话。</p>:<>
        <div className="project-modes">{['打开已有项目','创建新项目'].map((title,i)=>
          <button key={title} type="button" disabled={loading||saving} aria-pressed={create===!!i} onClick={()=>{
            if(create===!!i)return;
            setCreate(!!i);setError('');setName(i?'':directory?.path.split('/').pop()||'');
          }}>{title}</button>)}</div>
        <p>{create?'选择服务器上的父目录，新文件夹将使用项目名。':'进入要添加的服务器目录，然后确认项目名。'}</p>
        {directory&&<>
          <div className="project-path">
            <button type="button" aria-label="上一级" disabled={loading||saving||directory.parent===directory.path} onClick={()=>void browse(directory.parent)}><Icon name="up"/></button>
            <span>{directory.path}</span>
          </div>
          <div className="project-folders" key={directory.path} aria-busy={loading}>
            {directory.folders.map(folder=><button type="button" key={folder} disabled={loading||saving} onClick={()=>void browse(directory.path.replace(/\/$/,'')+'/'+folder)}>
              <Icon name="project" size={18}/><span>{folder}</span><Icon name="chevron" size={14}/>
            </button>)}
            {!directory.folders.length&&<p>没有可见的子目录</p>}
          </div>
          <label>项目名<input required disabled={saving||loading} value={name} onChange={event=>setName(event.target.value)} placeholder="输入项目名称"/></label>
        </>}
        {loading&&<p role="status">正在读取目录…</p>}
      </>}
      {error&&<div className="agent-error" role="alert">{error}</div>}
      <footer><button type="button" disabled={saving} onClick={onClose}>取消</button>
        <button className="primary" disabled={saving||loading||(!remove&&(!directory||!name.trim()))}>{saving?'保存中…':remove?'确认移除':create?'创建并打开':'打开项目'}</button>
      </footer>
    </form>
  </dialog>;
}
