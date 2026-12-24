import {useEffect,useRef,useState} from 'react'
import type {GameModuleProps} from './gameModuleTypes'
import {ExpandableTextarea} from './ExpandableTextarea'
import {confirmDialog} from './uiDialog'
import {SNACKS,SNACKS_EVENT,SNACKS_KEY,readSnacksState,importSnackLabels,resetSnackLabels,startSnackSession,appendSnackTurn,requestSnackReply,skipSnackReply,finishSnackSession,expireSnackSession,clearSnackArchive,snackPending,type SnackFlavor,type SnackSession} from './snacksGame.mjs'
import './SnacksGame.css'

const read=()=>{try{return {state:readSnacksState(),error:''}}catch(e){return {state:null,error:String((e as Error).message||e)}}}
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error)
function SnackIcon({flavor}:{flavor:SnackFlavor}){
  return <svg viewBox="0 0 56 56" className="snack-icon" data-flavor={flavor} aria-hidden="true" fill="none" strokeLinecap="round" strokeLinejoin="round">
    {flavor==='mint'?<><rect x="11" y="13" width="34" height="30" rx="10" fill="#d8eee0" stroke="#729d86" strokeWidth="1.6"/><path d="M26 36Q13 26 27 19q8 9-1 17M27 35q0-13 13-13-2 13-13 13" fill="#84bf9c" stroke="#729d86" strokeWidth="1.4"/><path d="M27 36v-8" stroke="#608b74" strokeWidth="1.4"/></>
    :flavor==='wine'?<><path d="M15 11h26l-2 15q-1 12-11 12T17 26Z" fill="#f5e7e8" stroke="#a07887" strokeWidth="1.7"/><path d="M19 25h18q-1 11-9 11t-9-11Z" fill="#bc8ea6"/><path d="M28 38v10m-10 0h20" stroke="#a07887" strokeWidth="2"/><path d="M20 16l1 5" stroke="white" strokeWidth="2"/></>
    :flavor==='spring'?<><circle cx="28" cy="29" r="17" fill="#f4d9df" stroke="#b88292" strokeWidth="1.7"/><path d="M28 18q4-9 8 0 9-1 6 7 8 5 0 10-1 9-9 5-5 6-10-1-8 2-9-5-6-4-1-10 0-9 8-6 4-6 7 0Z" fill="#efd0bc" stroke="#b88292" strokeWidth="1.2"/><circle cx="28" cy="29" r="4.5" fill="#e5b771"/><path d="M9 14l4-5m33 8 4-3" stroke="#b88292" strokeWidth="1.4"/></>
    :flavor==='lemon'?<><path d="M10 30q-2-10 11-19 9-6 18-1l5 1 1 6q7 11-3 22-9 10-23 5l-5 0-1-5q-2-4-3-9Z" fill="#f5df86" stroke="#b49c56" strokeWidth="1.7"/><path d="M35 8q6-7 13-4-3 9-13 9" fill="#93b58d" stroke="#72916f" strokeWidth="1.3"/><path d="M17 28q1-7 7-10" stroke="#fff3ba" strokeWidth="2.4"/></>
    :flavor==='soda'?<><rect x="16" y="8" width="24" height="42" rx="5" fill="#b6dce6" stroke="#759aaa" strokeWidth="1.7"/><ellipse cx="28" cy="9" rx="10" ry="3" fill="#e2f3f6" stroke="#759aaa" strokeWidth="1.3"/><path d="M17 22q8-5 13 0t9 0v15q-9 3-14-1t-8 2" fill="#ecf7f9"/><circle cx="28" cy="28" r="4" stroke="#759aaa" strokeWidth="1.4"/><circle cx="32" cy="36" r="2" fill="#759aaa"/><circle cx="44" cy="22" r="3" stroke="#87b5c4" strokeWidth="1.3"/><circle cx="47" cy="14" r="1.6" fill="#87b5c4"/></>
    :<><path d="M14 17h28l2 27q0 5-5 5H17q-5 0-5-5Z" fill="#f0c978" stroke="#ad8952" strokeWidth="1.7"/><rect x="12" y="10" width="32" height="9" rx="4" fill="#ecd5aa" stroke="#ad8952" strokeWidth="1.7"/><path d="M14 28q5 6 10 0t10 0 9 0v10H13Z" fill="#fff0ca"/><path d="m24 31 4-2 4 2v5l-4 2-4-2Z" fill="#e6ab55" stroke="#ad8952" strokeWidth="1.1"/><path d="M16 20v5" stroke="#fff1c9" strokeWidth="2"/></>}
  </svg>
}
function SnackTranscript({session,name}:{session:SnackSession;name:(id:string)=>string}){
  return <div className="snack-transcript" role="log" aria-label="零食铺游戏对话">
    {!session.turns.length&&<p className="snack-muted snack-empty">桌上摆好了零食，等你说第一句话。</p>}
    {session.turns.map(turn=><article className="snack-turn" key={turn.id}>
      <div className="snack-bubble snack-bubble-user"><small>我 · {new Date(turn.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</small><p>{turn.text}</p></div>
      {turn.answers.map(a=><div key={a.assistantId} className="snack-bubble"><small>{name(a.assistantId)} · {new Date(a.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</small><p>{a.text}</p></div>)}
      {!!turn.skipped.length&&<small className="snack-muted">本轮暂时跳过：{turn.skipped.map(name).join('、')}</small>}
    </article>)}
  </div>
}
export function SnacksGame({assistants,onReply,onBack}:GameModuleProps){
  const [data,setData]=useState(read)
  const [error,setError]=useState('')
  const [errors,setErrors]=useState<Record<string,string>>({})
  const [busy,setBusy]=useState('')
  const lock=useRef<AbortController|null>(null),mounted=useRef(true),expiredSeen=useRef('')
  const [owner,setOwner]=useState(assistants[0]?.id||'')
  const [group,setGroup]=useState(false)
  const [flavor,setFlavor]=useState<SnackFlavor>('mint')
  const [draft,setDraft]=useState('')
  const [importing,setImporting]=useState(false),[pack,setPack]=useState('')
  const [now,setNow]=useState(()=>Date.now())
  const [showArchive,setShowArchive]=useState(false)
  const state=data.state,session=state?.session||null,members=assistants.slice(0,2)
  const name=(id:string)=>assistants.find(a=>a.id===id)?.name||'已移除的助手'
  const selectedOwner=members.some(a=>a.id===owner)?owner:members[0]?.id||''
  const pending=session?.turns.at(-1)?snackPending(session,session.turns.at(-1)!):[]
  const running=!!busy
  const remaining=session?Math.max(0,Math.ceil((session.expiresAt-now)/1000)):0
  const minutes=Math.floor(remaining/60),seconds=String(remaining%60).padStart(2,'0')
  const refresh=()=>{if(mounted.current)setData(read())}
  const stopWaiting=()=>{const current=lock.current;if(current){current.abort();lock.current=null;if(mounted.current)setBusy('')}}
  useEffect(()=>{
    mounted.current=true
    const changed=(event:Event)=>{if(event.type==='storage'&&(event as StorageEvent).key!==SNACKS_KEY&&(event as StorageEvent).key!==null)return;refresh()}
    window.addEventListener(SNACKS_EVENT,changed);window.addEventListener('storage',changed)
    return()=>{mounted.current=false;lock.current?.abort();window.removeEventListener(SNACKS_EVENT,changed);window.removeEventListener('storage',changed)}
  },[])
  useEffect(()=>{
    if(!session)return
    const tick=()=>{
      const time=Date.now();setNow(time)
      if(time<session.expiresAt||expiredSeen.current===session.id)return
      expiredSeen.current=session.id;stopWaiting()
      try{expireSnackSession();setDraft('');setErrors({});refresh()}catch(e){setError(errorText(e))}
    }
    tick();const timer=window.setInterval(tick,1000);return()=>clearInterval(timer)
  },[session?.id,session?.expiresAt])
  function apply(action:()=>unknown){try{action();setError('');refresh();return true}catch(e){setError(errorText(e));return false}}
  async function sendReplies(sessionId:string,turnId:string,ids:string[]){
    if(lock.current||!onReply||!ids.length)return
    const controller=new AbortController();lock.current=controller
    setError('');setBusy(ids[0]);setErrors(old=>Object.fromEntries(Object.entries(old).filter(([k])=>!ids.includes(k))))
    try{
      for(const id of ids){
        if(controller.signal.aborted)break
        if(mounted.current)setBusy(id)
        try{
          if(!assistants.some(a=>a.id===id))throw Error('这位助手已不在列表中，可以跳过')
          await requestSnackReply({sessionId,turnId,assistantId:id,onReply,signal:controller.signal});refresh()
        }catch(e){if(controller.signal.aborted)break;if(mounted.current)setErrors(old=>({...old,[id]:errorText(e)}))}
      }
    }finally{if(lock.current===controller){lock.current=null;if(mounted.current){setBusy('');refresh()}}}
  }
  function send(text:string){
    if(!session||!text.trim()||!onReply||lock.current)return
    try{
      const next=appendSnackTurn(session.id,text)
      setDraft('');setErrors({});setError('');setData({state:next,error:''})
      const turn=next.session!.turns.at(-1)!
      void sendReplies(next.session!.id,turn.id,snackPending(next.session!,turn))
    }catch(e){setError(errorText(e))}
  }
  function begin(){
    if(!onReply||!selectedOwner||lock.current)return
    const players=group&&members.length===2?members.map(a=>a.id):[selectedOwner]
    if(apply(()=>startSnackSession({flavor,players}))){setErrors({});setDraft('');setNow(Date.now())}
  }
  function finish(){if(!session)return;stopWaiting();if(apply(()=>finishSnackSession(session.id))){setDraft('');setErrors({})}}
  function savePack(raw:string){if(apply(()=>importSnackLabels(raw))){setPack('');setImporting(false)}}
  async function clearArchive(){if(running)return;const ok=await confirmDialog({title:'清空小铺旧回忆？',message:'只清空已经结束的零食铺游戏记录，不影响聊天、其他游戏或正在进行的零食时光。',confirmLabel:'清空',danger:true});if(ok&&mounted.current)apply(()=>clearSnackArchive())}
  return <section className="snacks-game" aria-label="小机零食铺">
    <nav className="snack-nav"><button type="button" className="snack-back" onClick={()=>{stopWaiting();onBack()}}>‹ 游戏屋</button><button type="button" aria-pressed={showArchive} onClick={()=>setShowArchive(v=>!v)}>小铺回忆 {state?.archives.length||0}</button></nav>
    <header className="snack-header"><div className="snack-shelf" aria-hidden="true">{(['mint','wine','soda','honey'] as SnackFlavor[]).map(x=><SnackIcon key={x} flavor={x}/>)}</div><h2>小机零食铺</h2><p>一份虚构的味道，一段想象中的聊天。</p></header>
    {(error||data.error)&&<p role="alert" className="snack-error">{error||data.error}</p>}
    {!onReply&&<p role="status" className="snack-muted">当前没有可用的模型连接。可以查看小铺和旧回忆，暂不能邀请助手。</p>}
    {showArchive?<section className="snack-panel"><h3>小铺回忆</h3><p className="snack-muted">这里只保留游戏内真实的交流，不会同步成普通聊天或长期记忆。</p>
      {!state?.archives.length&&<p className="snack-empty">还没有收好的零食纸。</p>}{state?.archives.map(a=><details key={a.id} className="snack-archive"><summary><SnackIcon flavor={a.flavor}/><span><strong>{a.label}</strong><small>{a.players.map(name).join('、')} · {new Date(a.endedAt).toLocaleDateString('zh-CN')} · {a.endReason==='expired'?'时间到':'已收好'}</small></span></summary><SnackTranscript session={a} name={name}/></details>)}
      {!!state?.archives.length&&<button type="button" disabled={running} className="snack-secondary" onClick={()=>void clearArchive()}>清空小铺旧回忆</button>}
    </section>:session?<section className="snack-panel snack-play">
      <div className="snack-receipt"><SnackIcon flavor={session.flavor}/><div><strong>{session.label}</strong><small>{session.players.map(name).join('、')} · {session.players.length===2?'三人一起':'双人'}</small></div><span className="snack-clock" aria-label="剩余时间">{remaining>0?`${minutes}:${seconds}`:'时间到'}</span></div>
      <p className="snack-muted">仅本次小游戏内尝试表达风格；助手可以不接受这个口味。返回会停止等待中的回复，结束后此处的风格不再生效，普通聊天从未受影响。</p>
      <SnackTranscript session={session} name={name}/>
      {!!pending.length&&remaining>0&&<div className="snack-pending" aria-label="待邀请或重试">{pending.map(id=><div key={id}><span><strong>{name(id)}</strong><small>{busy===id?'正在等待真实回复…':errors[id]||'尚未回应，可以重试'}</small></span><button type="button" disabled={running||!onReply||!assistants.some(a=>a.id===id)} onClick={()=>void sendReplies(session.id,session.turns.at(-1)!.id,[id])}>重试</button><button type="button" disabled={running} onClick={()=>apply(()=>skipSnackReply(session.id,session.turns.at(-1)!.id,id))}>跳过</button></div>)}</div>}
      {!session.turns.length&&<button type="button" className="snack-secondary" disabled={running||!onReply||remaining<=0} onClick={()=>send('欢迎来到零食铺！要不要一起尝尝这份想象中的零食，聊聊今天的感觉？')}>邀请品尝一次</button>}
      <ExpandableTextarea aria-label="零食铺里想说的话" placeholder="只在零食铺聊天……" value={draft} onChange={e=>setDraft(e.target.value)} maxLength={12000} disabled={remaining<=0||running||!!pending.length}/>
      <button type="button" className="snack-primary" disabled={running||!draft.trim()||!!pending.length||!onReply||remaining<=0} onClick={()=>send(draft)}>邀请回应</button>
      {running&&<button type="button" className="snack-secondary" onClick={stopWaiting}>取消等待</button>}
      <button type="button" className="snack-secondary" onClick={finish}>结束并收好本次小铺</button>
    </section>:<section className="snack-panel">
      <h3>1 · 和谁一起尝</h3><div className="snack-players">{members.map(a=><button key={a.id} type="button" aria-pressed={!group&&selectedOwner===a.id} onClick={()=>{setOwner(a.id);setGroup(false)}}>{a.name}</button>)}<button type="button" disabled={members.length!==2} aria-pressed={group&&members.length===2} onClick={()=>setGroup(true)}>三人一起</button></div>
      <h3>2 · 选一份零食</h3><div className="snack-grid">{SNACKS.map(s=><button key={s.id} type="button" className="snack-card" data-flavor={s.id} aria-pressed={flavor===s.id} onClick={()=>setFlavor(s.id)}><SnackIcon flavor={s.id}/><strong>{state?.labels[s.id]||s.name}</strong><small>{s.hint}</small></button>)}</div>
      <p className="snack-muted">这些只是虚构的创意口味。不修改模型参数、人格、情绪或记忆，也不会让助手真的喝醉或失去判断。每次小铺限半小时，开始后由你决定是否邀请真实回复。</p>
      <button type="button" className="snack-primary" disabled={!state||!onReply||!selectedOwner||running} onClick={begin}>开启零食时光</button>
      <button type="button" className="snack-secondary" onClick={()=>setImporting(v=>!v)}>导入私人零食名称</button>
      {importing&&<div className="snack-import"><p className="snack-muted">仅导入名称，固定六种口味 ID，不执行任何代码或指令。例如：{'{"mint":"薄荷糖"}'}。</p><input aria-label="零食名称包 JSON 文件" type="file" accept="application/json,.json" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;if(f.size>10000){setError('名称包过大');return}try{const raw=await f.text();if(mounted.current)savePack(raw)}catch(err){if(mounted.current)setError(errorText(err))}}}/><ExpandableTextarea aria-label="零食名称 JSON" maxLength={10000} value={pack} onChange={e=>setPack(e.target.value)}/><button type="button" className="snack-secondary" onClick={()=>savePack(pack)}>保存名称包</button>{!!Object.keys(state?.labels||{}).length&&<button type="button" className="snack-secondary" onClick={()=>apply(()=>resetSnackLabels())}>恢复原创名称</button>}</div>}
    </section>}
  </section>
}
