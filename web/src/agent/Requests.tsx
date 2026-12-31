import {useState} from 'react';
import {api,errorMessage} from '../api';
import type {AgentRequest,ThreadItem} from '../types';

export function RequestCard({request,items}: {request:AgentRequest;items:ThreadItem[]}) {
  const [answers,setAnswers]=useState<Record<string,string>>({});
  const [content,setContent]=useState('{}');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function submit(payload:object) {
    if(busy)return;
    setBusy(true);setError('');
    try {await api('/api/agent/answer',{request_id:request.id,...payload});}
    catch(error){setError(errorMessage(error));setBusy(false);}
  }
  if(request.method==='item/tool/requestUserInput')return <section className="agent-approval"><h3>Codex 需要你的回答</h3><form onSubmit={event=>{event.preventDefault();void submit({answers});}}>
    {request.params.questions.map(question=><div key={question.id}><label htmlFor={'answer-'+question.id}>{question.question}</label>
      {!!question.options?.length&&<select aria-label={question.question+'（建议）'} value={question.options.some(o=>o.label===answers[question.id])?answers[question.id]:''} onChange={event=>setAnswers({...answers,[question.id]:event.target.value})}><option value="">选择建议，或直接输入…</option>{question.options.map(o=><option key={o.label} value={o.label}>{o.label}{o.description?' — '+o.description:''}</option>)}</select>}
      <input id={'answer-'+question.id} type={question.isSecret?'password':'text'} autoComplete="off" placeholder="输入你的回答" required value={answers[question.id]||''} onChange={event=>setAnswers({...answers,[question.id]:event.target.value})}/></div>)}
    {error&&<div className="agent-error" role="alert">{error}</div>}<button className="primary" disabled={busy}>提交回答</button></form></section>;
  const params=request.params,item=items.find(item=>item.id===params.itemId);
  const elicitation=request.method==='mcpServer/elicitation/request';
  const reason='reason' in params?params.reason:'message' in params?params.message:undefined;
  const review='command' in params&&params.command ? params.command : item?.type==='fileChange'?item.changes.map(c=>`${c.path}\n${c.diff||''}`).join('\n'):JSON.stringify('permissions' in params?params.permissions:params,null,2);
  const reject='availableDecisions' in params&&params.availableDecisions&&!params.availableDecisions.includes('decline')?'cancel':'decline';
  function respond(decision:string){
    // Rejecting a request must also work when an unfinished JSON form is invalid.
    try {void submit({decision,...(decision==='accept'&&'requestedSchema' in params?{content:JSON.parse(content)}:{})});}
    catch(error){setError('JSON 格式有误：'+errorMessage(error));}
  }
  return <section className="agent-approval"><h3>{elicitation?'工具需要你的补充':'操作等待确认'}</h3><p>{reason||'请查看具体操作后选择。'}</p><pre>{review}</pre>
    {'url' in params&&params.url&&/^https?:\/\//.test(params.url)&&<a href={params.url} target="_blank" rel="noopener noreferrer">打开工具验证页面 ↗</a>}
    {'requestedSchema' in params&&!!params.requestedSchema&&<label>按上面的字段要求填写 JSON<textarea rows={4} value={content} onChange={event=>setContent(event.target.value)}/></label>}
    {error&&<div className="agent-error" role="alert">{error}</div>}<div className="agent-actions"><button disabled={busy} onClick={()=>respond('accept')}>{elicitation?'提交并继续':request.method==='item/permissions/requestApproval'?'允许本轮所列权限':'允许本次操作'}</button><button disabled={busy} onClick={()=>respond(reject)}>{reject==='cancel'?'拒绝并停止':'拒绝'}</button></div>
  </section>;
}
