import {useEffect,useRef,useState} from 'react';
import {ApiError,errorMessage,isAbort} from '../api';

const equal=(a:unknown,b:unknown)=>typeof a==='string'?a===b:JSON.stringify(a)===JSON.stringify(b);
const retryDelays=[500,1000];
const isRetryable=(error:unknown)=>error instanceof ApiError?error.status>=500:!isAbort(error);

export function useAutosave<T>(initial:T,persist:(draft:T)=>Promise<void>,enabled=true,baseline=initial) {
  const [draft,setDraft]=useState(initial),[saved,setSaved]=useState(baseline);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [errorStatus,setErrorStatus]=useState<number|undefined>(undefined);
  const [retrying,setRetrying]=useState(false);
  const [savedAt,setSavedAt]=useState<number|null>(null);
  const latest=useRef({draft,saved,failed:false}),writer=useRef(persist);
  writer.current=persist;
  const saving=useRef<Promise<boolean>|null>(null);
  const retryCount=useRef(0),retryTimer=useRef<number|undefined>(undefined);
  const mounted=useRef(true),flushing=useRef(false),gen=useRef(0);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;window.clearTimeout(retryTimer.current);};
  },[]);
  const dirty=!equal(draft,saved)||!!error;
  function clearRetry(){
    window.clearTimeout(retryTimer.current);
    retryTimer.current=undefined;
    retryCount.current=0;
    setRetrying(false);
  }
  function change(value:T){
    latest.current.draft=value;
    if(retryTimer.current!==undefined||retrying){
      clearRetry();setError('');setErrorStatus(undefined);
      if(equal(value,latest.current.saved))latest.current.failed=false;
    }
    setDraft(value);
  }
  function reset(value:T){
    gen.current++;
    saving.current=null;
    clearRetry();
    latest.current={draft:value,saved:value,failed:false};
    setDraft(value);setSaved(value);setError('');setErrorStatus(undefined);setSavedAt(null);setBusy(false);
  }
  function save(force=false,manual=false):Promise<boolean>{
    if(saving.current)return saving.current;
    const value=latest.current.draft;
    if(!force&&!latest.current.failed&&equal(value,latest.current.saved))return Promise.resolve(true);
    window.clearTimeout(retryTimer.current);retryTimer.current=undefined;
    const runId=gen.current;
    setBusy(true);setError('');setErrorStatus(undefined);
    const promise=Promise.resolve().then(()=>writer.current(value)).then(()=>{
      if(runId!==gen.current)return false;
      latest.current.saved=value;latest.current.failed=false;
      if(mounted.current){setSaved(value);setSavedAt(Date.now());clearRetry();}
      return true;
    }).catch(err=>{
      if(runId!==gen.current)return false;
      latest.current.failed=true;
      const status=err instanceof ApiError?err.status:undefined;
      if(mounted.current){
        setError(errorMessage(err));
        setErrorStatus(status);
        if(!manual&&!flushing.current&&isRetryable(err)&&retryCount.current<retryDelays.length){
          const delay=retryDelays[retryCount.current++];
          setRetrying(true);
          retryTimer.current=window.setTimeout(()=>{if(mounted.current&&runId===gen.current)void save(false,false);},delay);
        }else{
          clearRetry();
        }
      }
      return false;
    }).finally(()=>{
      if(saving.current===promise)saving.current=null;
      if(mounted.current&&runId===gen.current)setBusy(false);
    });
    saving.current=promise;
    return promise;
  }
  async function flush(force=false){
    clearRetry();
    flushing.current=true;
    try{
      const runId=gen.current;
      if(saving.current){if(!await saving.current||runId!==gen.current)return false;force=false;}
      while(runId===gen.current&&(force||latest.current.failed||!equal(latest.current.draft,latest.current.saved))){
        if(!await save(force,true))return false;
        force=false;
      }
      return runId===gen.current;
    }finally{
      flushing.current=false;
    }
  }
  useEffect(()=>{
    if(!enabled||!dirty||busy||error||retrying)return;
    const timer=setTimeout(()=>void save(false,false),1000);
    return ()=>clearTimeout(timer);
  },[enabled,draft,saved,dirty,busy,error,retrying]);
  const conflict=errorStatus===409&&!/Agent 正在执行任务|已经存在|卡片缺失/.test(error);
  return {draft,saved,dirty,busy,retrying,error,errorStatus,conflict,savedAt,change,reset,flush,current:()=>latest.current.draft};
}
