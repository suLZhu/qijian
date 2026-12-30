import {pushBackHandler} from './backStack.mjs'
import {useFailureNotice} from './useFailureNotice'
import {IconTrash} from './icons'
import {useEffect,useRef,useState} from 'react'
import {ExpandableTextarea} from './ExpandableTextarea'
import type {GameModuleProps} from './gameModuleTypes'
import {QUESTIONS_EVENT,PRACTICE_QUESTIONS,readQuestionsState,importQuestionsPack,startQuestionsSession,generateQuestionsSession,nextGeneratedQuestion,submitQuestionsHuman,askQuestionsAssistant,skipQuestionsAssistant,clearQuestionsPack,revealQuestions,advanceQuestions,deleteQuestionsSession,visibleQuestionAnswers,questionsStorageNotice,type QuestionsSource,type QuestionsState,type QuestionsSession} from './questionsGame.mjs'
import './QuestionsGame.css'

const label=(source:QuestionsSource)=>source==='personal'?'个人题包':source==='custom'?'我的自拟题':source==='assistant'?'助手出题':'原创练习题'
function readSafe(){try{return {state:readQuestionsState(),error:''}}catch(e){return {state:null,error:String((e as Error).message)}}}
export function QuestionsGame({assistants,onReply,onBack}:GameModuleProps){
  const [loaded,setLoaded]=useState(readSafe)
  const [selected,setSelected]=useState(assistants[0]?.id||'')
  const [group,setGroup]=useState(false)
  const [source,setSource]=useState<QuestionsSource>(loaded.state?.pack?'personal':'practice')
  const [question,setQuestion]=useState('')
  const [setter,setSetter]=useState(assistants[0]?.id||'')
  const [sessionId,setSessionId]=useState<string|null>(null)
  const [answer,setAnswer]=useState('')
  const [error,setError]=useFailureNotice('默契问答')
  const [busy,setBusy]=useState<string|null>(null)
  const [importing,setImporting]=useState(false)
  const [packText,setPackText]=useState('')
  const [packMode,setPackMode]=useState<'replace'|'merge'>('merge')
  const [review,setReview]=useState<number|null>(null)
  const [confirmDelete,setConfirmDelete]=useState<string|null>(null)
  const mounted=useRef(false), controller=useRef<AbortController|null>(null)
  const members=assistants.slice(0,2)
  const selectedOwner=members.some(a=>a.id===selected)?selected:members[0]?.id||''
  const selectedSetter=members.some(a=>a.id===setter)?setter:members[0]?.id||''
  const names=(ids:string[])=>ids.map(id=>assistants.find(a=>a.id===id)?.name||'已移除的助手').join('、')
  const name=(id:string)=>names([id])
  const state=loaded.state
  const session=state?.sessions.find(s=>s.id===sessionId)
  const round=session&&session.index<session.questions.length?session.rounds[session.index]:null
  const canEdit=!busy&&!!state
  const status=(s:QuestionsSession)=>`${Math.min(s.index,s.questions.length)} / ${s.questions.length} 题${s.index===s.questions.length?' · 完成':''}`
  useEffect(()=>{
    mounted.current=true
    const refresh=()=>{setLoaded(readSafe())}
    window.addEventListener(QUESTIONS_EVENT,refresh);window.addEventListener('storage',refresh)
    return()=>{mounted.current=false;controller.current?.abort();controller.current=null;window.removeEventListener(QUESTIONS_EVENT,refresh);window.removeEventListener('storage',refresh)}
  },[])
  function update(fn:()=>QuestionsState){try{setLoaded({state:fn(),error:''});setError('');return true}catch(e){setError(String((e as Error).message));return false}}
  async function generate(players:string[]){
    if(controller.current||!onReply)return
    const current=new AbortController();controller.current=current;setBusy('question');setError('')
    try{
      const result=await generateQuestionsSession({players,assistantId:group?selectedSetter:selectedOwner,onReply,signal:current.signal})
      if(mounted.current&&!current.signal.aborted&&controller.current===current){setLoaded({state:result.state,error:''});setSessionId(result.sessionId);setAnswer('');setReview(null)}
    }catch(e){if(mounted.current&&!current.signal.aborted&&controller.current===current)setError(String((e as Error).message))}
    finally{if(mounted.current&&controller.current===current){controller.current=null;setBusy(null)}}
  }
  async function generateNext(){
    if(controller.current||!onReply||!session)return
    const current=new AbortController();controller.current=current;setBusy('question');setError('')
    try{
      const next=await nextGeneratedQuestion({sessionId:session.id,index:session.index,onReply,signal:current.signal})
      if(mounted.current&&!current.signal.aborted&&controller.current===current){setLoaded({state:next,error:''});setAnswer('')}
    }catch(e){if(mounted.current&&!current.signal.aborted&&controller.current===current)setError(String((e as Error).message))}
    finally{if(mounted.current&&controller.current===current){controller.current=null;setBusy(null)}}
  }
  function cancelQuestion(){controller.current?.abort();controller.current=null;setBusy(null)}
  function start(){
    try{
      const players=group?members.map(a=>a.id):[selectedOwner]
      if((group&&players.length!==2)||!players.every(p=>members.some(a=>a.id===p)))throw Error('请选择仍在小手机中的助手')
      if(source==='assistant'){void generate(players);return}
      const result=startQuestionsSession({players,source,question})
      setLoaded({state:result.state,error:''});setSessionId(result.sessionId);setAnswer('');setReview(null);setError('')
    }catch(e){setError(String((e as Error).message))}
  }
  function backToList(){controller.current?.abort();controller.current=null;setBusy(null);setSessionId(null);setReview(null);setAnswer('');setError('')}
  function back(){controller.current?.abort();controller.current=null;onBack()}
  useEffect(()=>pushBackHandler(()=>{
    if(confirmDelete){setConfirmDelete(null);return true}
    if(review!==null){setReview(null);return true}
    if(sessionId){backToList();return true}
    back();return true
  }),[confirmDelete,review,sessionId,onBack])
  function savePack(raw:string){if(update(()=>importQuestionsPack(raw,undefined,packMode))){setSource('personal');setImporting(false);setPackText('')}}
  async function submitAssistant(assistantId:string){
    if(controller.current||!session||!round||!onReply||!assistants.some(a=>a.id===assistantId))return
    const current=new AbortController();controller.current=current;setBusy(assistantId);setError('')
    try{
      const next=await askQuestionsAssistant({sessionId:session.id,index:session.index,assistantId,onReply,signal:current.signal})
      if(mounted.current&&!current.signal.aborted&&controller.current===current)setLoaded({state:next,error:''})
    }catch(e){if(mounted.current&&!current.signal.aborted&&controller.current===current)setError(String((e as Error).message))}
    finally{if(mounted.current&&controller.current===current){controller.current=null;setBusy(null)}}
  }
  function submitHuman(skipped:boolean){if(session&&update(()=>submitQuestionsHuman(session.id,session.index,{text:answer,skipped})))setAnswer('')}
  function renderRevealed(s:QuestionsSession,index:number){const visible=visibleQuestionAnswers(s,index);if(!visible)return null;return <div className="q50-exchange"><article><b>你的答案</b><p>{visible.human.skipped?'你选择了跳过':visible.human.text}</p></article>{visible.assistants.map(a=><article key={a.assistantId}><b>{name(a.assistantId)}的答案{a.skipped?' · 跳过':''}</b><p>{a.text}</p></article>)}</div>}
  return <section className="q50-game" aria-label="默契五十问">
    <div className="q50-nav"><button type="button" onClick={session?backToList:back}>‹ {session?'我的问答册':'游戏屋'}</button><span>✉ · 密封信笺</span></div>
    <header className="q50-head"><div className="q50-envelopes" aria-hidden="true"><span>✦</span><i>♥</i><i>✿</i><span>✧</span></div><div><small>CONVERSATION CLUB</small><h2>默契五十问</h2><p>各自写下心声，换信那刻才揭晓。</p></div></header>
    {(error||loaded.error)&&<p role="alert" className="q50-error">{error||loaded.error}</p>}
    {!!questionsStorageNotice()&&<p role="status">{questionsStorageNotice()}</p>}
    {assistants.length>2&&<p>默契五十问一次带两位伙伴：{members.map(a=>a.name).join('、')}。{assistants.slice(2).map(a=>a.name).join('、')}暂未加入。</p>}
    {!session?<>
      <section className="q50-card"><h3>选一起回答的伙伴</h3><div className="q50-choices">{members.map(a=><button type="button" key={a.id} aria-pressed={!group&&selectedOwner===a.id} disabled={!!busy} onClick={()=>{setSelected(a.id);setGroup(false)}}>{a.name}</button>)}<button type="button" disabled={members.length!==2||!!busy} aria-pressed={group} onClick={()=>setGroup(true)}>三人一起</button></div><h3>选择问答内容</h3><div className="q50-choices"><button type="button" disabled={!!busy} aria-pressed={source==='practice'} onClick={()=>setSource('practice')}>原创练习 · {PRACTICE_QUESTIONS.length} 题</button><button type="button" disabled={!state?.pack||!!busy} aria-pressed={source==='personal'} onClick={()=>setSource('personal')}>个人题包{state?.pack?` · ${state.pack.length} 题`:''}</button><button type="button" disabled={!!busy} aria-pressed={source==='custom'} onClick={()=>setSource('custom')}>自拟一题</button><button type="button" disabled={!!busy} aria-pressed={source==='assistant'} onClick={()=>setSource('assistant')}>助手出题</button></div>
      {source==='assistant'&&<><p>让{group?'一位参与者':name(selectedOwner)}亲自想一道题，出题人也独立作答。不发送私聊或密封答案。</p>{group&&<div className="q50-choices">{members.map(a=><button type="button" key={a.id} disabled={!!busy} aria-pressed={selectedSetter===a.id} onClick={()=>setSetter(a.id)}>{a.name} 出题</button>)}</div>}</>}
      {source==='custom'&&<ExpandableTextarea aria-label="自拟题目" value={question} maxLength={500} onChange={e=>setQuestion(e.target.value)} placeholder="你想问大家什么？"/>}
      <button type="button" className="q50-primary" onClick={start} disabled={!canEdit||!members.length||(group&&members.length!==2)||(!group&&!members.some(a=>a.id===selectedOwner))||(source==='personal'&&!state?.pack)||(source==='custom'&&!question.trim())||(source==='assistant'&&(!onReply||(group&&!members.some(a=>a.id===selectedSetter))))}>{busy==='question'?'助手正在出题…':source==='assistant'?'请助手出题 / 继续同一组':'开启问答 / 继续同一组'}</button>{busy==='question'&&<button type="button" onClick={cancelQuestion}>取消出题</button>}
      <button type="button" className="q50-subtle" disabled={!!busy} onClick={()=>setImporting(v=>!v)} aria-expanded={importing}>导入个人题包</button>
      {importing&&<div className="q50-import"><p>选择已保存的 JSON 文件，或粘贴题目数组。题包只存本机；每次向助手仅发送选中的题目，不发送整包或其他参与者的答案。</p><div className="q50-choices"><button type="button" aria-pressed={packMode==='merge'} onClick={()=>setPackMode('merge')}>合并导入</button><button type="button" aria-pressed={packMode==='replace'} onClick={()=>setPackMode('replace')}>替换导入</button></div><input aria-label="选择题包文件" type="file" accept="application/json,.json" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;if(f.size>100000){setError('题包过大');return}try{const raw=await f.text();if(mounted.current)savePack(raw)}catch{if(mounted.current)setError('题包文件读取失败，请重新选择')}}}/><ExpandableTextarea aria-label="题包 JSON" value={packText} maxLength={100000} onChange={e=>setPackText(e.target.value)} placeholder={'["题目一", "题目二"]'}/><button type="button" disabled={!canEdit||!packText.trim()} onClick={()=>savePack(packText)}>保存题包</button>{!!state?.pack&&<button type="button" disabled={!canEdit} onClick={()=>{if(update(()=>clearQuestionsPack()))setSource('practice')}}>清空个人题包</button>}</div>}
      </section>
      <section className="q50-card q50-saved"><h3>我的问答册</h3><p>问答册保留最近 100 组；四款游戏共用存档预算，空间不足时先自动整理最旧的已结束组，未完成的不会被整理掉。</p>{!state?.sessions.length&&<p>还没有信笺，开始一次独立问答吧。</p>}{state?.sessions.map(s=><article key={s.id}><button type="button" className="q50-session" disabled={!!busy} onClick={()=>{setSessionId(s.id);setReview(null);setAnswer('');setError('')}}><span>{names(s.players)} · {label(s.source)}{s.questionAuthor?' · '+name(s.questionAuthor):''}</span><small>{status(s)}　{new Date(s.startedAt).toLocaleDateString('zh-CN')}</small></button>{confirmDelete===s.id?<div className="q50-delete"><small>删除这一组及所有答案？</small><button type="button" onClick={()=>{if(update(()=>deleteQuestionsSession(s.id)))setConfirmDelete(null)}}>确认删除</button><button type="button" onClick={()=>setConfirmDelete(null)}>保留</button></div>:<button type="button" aria-label={`删除 ${names(s.players)} 的问答`} className="qj-icon q50-tiny" data-icon-action="" onClick={()=>setConfirmDelete(s.id)}><IconTrash size={15}/></button>}</article>)}</section>
    </>:<>
      <section className="q50-card"><div className="q50-line"><span>{names(session.players)} · {label(session.source)}{session.questionAuthor?' · '+name(session.questionAuthor):''}</span><strong>{session.index<session.questions.length?`第 ${session.index+1} / ${session.source==='assistant'?50:session.questions.length} 题`:'已完成'}</strong></div><progress aria-label="问答进度" value={session.rounds.filter(r=>r.revealed).length} max={session.source==='assistant'?50:session.questions.length}/>
      {review!==null?<><h3>第 {review+1} 题</h3><p className="q50-question">{session.questions[review]}</p>{renderRevealed(session,review)}<button type="button" onClick={()=>setReview(null)}>回到当前题</button></>:!round?<div className="q50-finish"><span>✧</span><h3>这一组答完啦</h3><p>你们真实交换的答案已收进本机问答册。</p></div>:<>
      <p className="q50-question">{session.questions[session.index]}</p>
      {!round.human?<><ExpandableTextarea aria-label="我的独立答案" value={answer} maxLength={12000} onChange={e=>setAnswer(e.target.value)} placeholder="先写下自己的答案，封存后才请助手作答。"/><div className="q50-choices"><button type="button" className="q50-primary" disabled={!answer.trim()||!canEdit} onClick={()=>submitHuman(false)}>封存我的答案</button><button type="button" disabled={!canEdit} onClick={()=>submitHuman(true)}>我跳过</button></div></>:!round.revealed?<><div className="q50-sealed"><span>✉</span><div><b>你的信已封存{round.human.skipped?' · 跳过':''}</b><small>所有人完成前不会显示答案，也不会互传。</small></div></div>{session.players.map(id=>{const sent=round.assistants.some(a=>a.assistantId===id);const available=assistants.some(a=>a.id===id);return <div key={id} className="q50-participant"><span>{name(id)}<small>{sent?'信已封存':busy===id?'正在独立作答…':available?'还未作答':'已移除，可以替他跳过本题'}</small></span>{!sent&&!available?<button type="button" disabled={!canEdit||!!busy} onClick={()=>update(()=>skipQuestionsAssistant(session.id,session.index,id))}>替他跳过本题</button>:<button type="button" disabled={sent||!available||!onReply||!canEdit} onClick={()=>void submitAssistant(id)}>{sent?'完成':busy===id?'请稍等':'请独立作答'}</button>}</div>})}{busy&&<button type="button" onClick={()=>{controller.current?.abort();controller.current=null;setBusy(null)}}>取消当前作答</button>}{!onReply&&<p>模型作答入口未连接，无法生成助手答案。</p>}<button type="button" className="q50-primary" disabled={!canEdit||!session.players.every(id=>round.assistants.some(a=>a.assistantId===id))} onClick={()=>update(()=>revealQuestions(session.id,session.index))}>交换答案 · 揭晓</button></>:<>{renderRevealed(session,session.index)}{session.source==='assistant'&&session.questions.length<50&&<><button type="button" className="q50-primary" disabled={!!busy||!onReply||!assistants.some(a=>a.id===session.questionAuthor)} onClick={()=>void generateNext()}>{busy==='question'?'助手正在出题…':'请助手出下一题 ›'}</button>{busy==='question'&&<button type="button" onClick={cancelQuestion}>取消出题</button>}</>}<button type="button" disabled={!!busy} className={session.source==='assistant'?'q50-subtle':'q50-primary'} onClick={()=>{if(update(()=>advanceQuestions(session.id,session.index)))setAnswer('')}}>{session.index+1===session.questions.length?'收好这一组信笺':'下一题 ›'}</button></>}
      </>}
      </section>
      {session.rounds.some(r=>r.revealed)&&<section className="q50-card"><h3>已交换的信笺</h3><div className="q50-question-grid">{session.rounds.map((r,i)=>r.revealed&&<button type="button" key={i} aria-pressed={review===i} onClick={()=>setReview(i)} disabled={!!busy}>{i+1}</button>)}</div></section>}
    </>}
  </section>
}
