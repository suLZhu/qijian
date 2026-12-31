import {pushBackHandler} from './backStack.mjs'
import {useFailureNotice,recordFailure} from './useFailureNotice'
import {useEffect,useRef,useState} from 'react'
import {ExpandableTextarea} from './ExpandableTextarea'
import {
  TRAVEL_EVENT,TRAVEL_THEMES,readTravelState,startTravel,addTravelTurn,
  travelReplyRequest,pendingTravelPlayers,saveTravelReply,skipTravelPending,
  collectTravelPostcard,finishTravel,importTravelThemes,clearTravelThemes,
  deleteTravelTrip,deleteTravelPostcard,clearFinishedTravelTrips,travelStorageNotice,
  type TravelState,type TravelTrip,type TravelTurn,
} from './travelGame.mjs'
import type {GameModuleProps} from './gameModuleTypes'
import {confirmDialog} from './uiDialog'
import {IconFlower,IconMail,IconSun} from './icons'
import './TravelGame.css'

const snapshot=()=>{try{return {value:readTravelState(),error:''}}catch(error){return {value:null,error:error instanceof Error?error.message:String(error)}}}
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error)
const art=['⌂','❀','≈','◇','✉']
const stamp=(at:number)=>new Date(at).toLocaleDateString('zh-CN')
function TravelArt(){return <div className="travel-art" aria-hidden="true"><IconSun size={30}/><IconFlower size={24}/><IconMail size={30}/></div>}
export function TravelGame({assistants,onReply,onBack}:GameModuleProps){
  const [data,setData]=useState(snapshot)
  const [owner,setOwner]=useState(assistants[0]?.id||'')
  const [group,setGroup]=useState(false)
  const [themeId,setThemeId]=useState(TRAVEL_THEMES[0].id)
  const [page,setPage]=useState<'trip'|'archive'|'postcards'>('trip')
  const [archiveId,setArchiveId]=useState('')
  const [draft,setDraft]=useState('')
  const [error,setError]=useFailureNotice('童话旅行')
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const [importing,setImporting]=useState(false)
  const [packText,setPackText]=useState('')
  const [packMode,setPackMode]=useState<'replace'|'merge'>('merge')
  const [archiveShown,setArchiveShown]=useState(20)
  const [cardsShown,setCardsShown]=useState(10)
  const running=useRef<AbortController|null>(null)
  const alive=useRef(true)
  const state=data.value
  const trip=state?.trips.find(t=>t.id===state.activeId)
  const latest=trip?.turns.at(-1)
  const waiting=pendingTravelPlayers(trip,latest)
  const allThemes=[...TRAVEL_THEMES,...(state?.themes||[])]
  const chosenTheme=allThemes.find(t=>t.id===themeId)||allThemes[0]
  const members=assistants.slice(0,2)
  const selectedOwner=members.some(a=>a.id===owner)?owner:members[0]?.id||''
  const assistantName=(id:string)=>assistants.find(a=>a.id===id)?.name||'已移除的助手'
  const nameList=(ids:string[])=>ids.map(assistantName).join('、')
  useEffect(()=>{
    alive.current=true
    const refresh=()=>setData(snapshot())
    window.addEventListener(TRAVEL_EVENT,refresh);window.addEventListener('storage',refresh)
    return()=>{alive.current=false;running.current?.abort();running.current=null;window.removeEventListener(TRAVEL_EVENT,refresh);window.removeEventListener('storage',refresh)}
  },[])
  function commit(action:()=>TravelState,message=''){
    try{
      const value=action()
      if(alive.current){setData({value,error:''});setError('');setNotice(message)}
      return value
    }catch(error){if(alive.current){setError(errorText(error));setNotice('')}return null}
  }
  function stop(){
    running.current?.abort();running.current=null;setBusy(false)
    setNotice(recordFailure('未完成的回复已暂停，回来后可以重试。','童话旅行'))
  }
  function back(){if(running.current)stop();onBack()}
  useEffect(()=>pushBackHandler(()=>{
    if(importing){setImporting(false);return true}
    if(page!=='trip'){selectPage('trip');return true}
    back();return true
  }),[page,importing,onBack])
  function selectPage(next:typeof page){if(running.current)stop();setPage(next);setError('');setNotice('')}
  async function requestReplies(tripId:string,turnId:string){
    if(!onReply||running.current||!alive.current)return
    const controller=new AbortController()
    running.current=controller;setBusy(true);setError('');setNotice('')
    const failures:string[]=[]
    const current=()=>alive.current&&running.current===controller&&!controller.signal.aborted
    try{
      const saved=readTravelState(),active=saved.trips.find(t=>t.id===tripId&&saved.activeId===tripId)
      const turn=active?.turns.at(-1)
      if(!active||turn?.id!==turnId)throw Error('这轮旅行已经失效')
      for(const assistantId of pendingTravelPlayers(active,turn)){
        if(!current())return
        try{
          const request=travelReplyRequest(tripId,turnId,assistantId)
          const reply=await onReply(assistantId,request,controller.signal)
          if(!current())return
          // Save each real successful result immediately; on failure retry only
          // the unfinished participant instead of requesting everyone twice.
          const value=saveTravelReply(tripId,turnId,assistantId,reply)
          if(current())setData({value,error:''})
        }catch(error){
          if(!current())return
          failures.push(assistantName(assistantId)+'：'+errorText(error))
        }
      }
      if(current()){
        setData(snapshot())
        if(failures.length)setError(failures.join('；')+'。未完成的回复可重试。')
        else setNotice('这轮旅行见闻已保存，可以收藏明信片。')
      }
    }catch(error){if(current())setError(errorText(error))}
    finally{if(current()){running.current=null;setBusy(false)}}
  }
  function depart(){
    const players=group?members.map(a=>a.id):[selectedOwner]
    if(players.some(id=>!members.some(m=>m.id===id))||(group&&players.length!==2)){setError('请选择可用的同行助手');return}
    const value=commit(()=>startTravel({themeId:chosenTheme.id,players}),'旅程已出发，写下第一段见闻吧。')
    if(value)setDraft('')
  }
  function sendObservation(){
    if(!trip||!onReply||running.current)return
    const next=commit(()=>addTravelTurn(trip.id,draft))
    const turn=next?.trips.find(t=>t.id===trip.id)?.turns.at(-1)
    if(turn){setDraft('');void requestReplies(trip.id,turn.id)}
  }
  function importThemes(raw:string){
    if(raw.length>100000){setError('主题包太大');return}
    const next=commit(()=>importTravelThemes(raw,undefined,packMode),'私人旅行主题已导入，仅保存在本机。')
    if(next){setImporting(false);setPackText('');setThemeId(next.themes[0]?.id||TRAVEL_THEMES[0].id)}
  }
  async function removeTrip(tripId:string,title:string){
    if(!await confirmDialog({title:'删除这趟旅行？',message:'「'+title+'」的见闻和它的明信片会一起删掉，不能恢复。',confirmLabel:'删除',danger:true}))return
    if(commit(()=>deleteTravelTrip(tripId),'已删除这趟旅行。'))setArchiveId('')
  }
  async function removeCard(cardId:string){
    if(!await confirmDialog({title:'删除这张明信片？',message:'只删明信片，旅途见闻还在旅行册里。',confirmLabel:'删除',danger:true}))return
    commit(()=>deleteTravelPostcard(cardId),'已删除明信片。')
  }
  async function clearArchive(){
    if(!await confirmDialog({title:'清空旅行册？',message:'删掉全部已结束的旅程和它们的明信片，不能恢复。正在进行的旅程不受影响。',confirmLabel:'清空',danger:true}))return
    if(commit(()=>clearFinishedTravelTrips(),'旅行册已清空。'))setArchiveId('')
  }
  function turnView(t:TravelTrip,turn:TravelTurn,index:number){
    const missing=pendingTravelPlayers(t,turn)
    const collected=state?.postcards.some(c=>c.tripId===t.id&&c.turnId===turn.id)
    return <article key={turn.id} className="travel-turn">
      <small>第 {index+1} 站 · {stamp(turn.at)}</small>
      <div className="travel-observation"><span>我的见闻</span><p>{turn.observation}</p></div>
      {t.players.map(id=>{
        const reply=turn.replies.find(r=>r.assistantId===id)
        return reply?<div className="travel-reply" key={id}><strong>{assistantName(id)}</strong><p>{reply.text}</p></div>:<div className="travel-reply travel-reply-empty" key={id}><strong>{assistantName(id)}</strong><p>{turn.skipped.includes(id)?'本轮未回复（已跳过）':busy&&latest?.id===turn.id?'等待回复…':'尚未回复'}</p></div>
      })}
      {!!turn.replies.length&&!missing.length&&<button type="button" className="travel-collect" disabled={!!collected} onClick={()=>commit(()=>collectTravelPostcard(t.id,turn.id),'已收藏这一站的真实见闻。')}>{collected?'✓ 已收藏':'✉ 收藏这一站'}</button>}
    </article>
  }
  const archived=state?.trips.filter(t=>t.finishedAt!==null)||[]
  const openedArchive=archived.find(t=>t.id===archiveId)
  return <section className="travel-game" aria-label="童话旅行">
    <button type="button" className="travel-back" onClick={back}>‹ 游戏屋</button>
    <header className="travel-header"><TravelArt/><div><small>旅途手札 · 一起看世界</small><h2>童话旅行</h2><p>选一个想象中的小世界，让每一站都留下真实的对话。</p></div></header>
    <nav className="travel-nav" aria-label="童话旅行栏目">
      <button type="button" aria-pressed={page==='trip'} onClick={()=>selectPage('trip')}>旅途</button>
      <button type="button" aria-pressed={page==='archive'} onClick={()=>{setArchiveId('');selectPage('archive')}}>旅行册 {archived.length}</button>
      <button type="button" aria-pressed={page==='postcards'} onClick={()=>selectPage('postcards')}>明信片 {state?.postcards.length||0}</button>
    </nav>
    {assistants.length>2&&<p className="travel-privacy">童话旅行一次带两位同行者：{members.map(a=>a.name).join('、')}。{assistants.slice(2).map(a=>a.name).join('、')}暂未加入。</p>}
    {(error||data.error)&&<p role="alert" className="travel-error">{error||data.error}</p>}
    {notice&&<p role="status" className="travel-notice">{notice}</p>}
    {!!travelStorageNotice()&&<p role="status" className="travel-notice">{travelStorageNotice()}</p>}
    {!state?null:page==='postcards'?<div className="travel-list">
      {!state.postcards.length&&<p className="travel-empty">还没有明信片。聊完一站后，点一下收藏。</p>}
      {state.postcards.slice(0,cardsShown).map(card=>{
        const t=state.trips.find(trip=>trip.id===card.tripId)
        const turn=t?.turns.find(turn=>turn.id===card.turnId)
        if(!t||!turn)return null
        return <article key={card.id} className="travel-postcard"><header><div><small>{stamp(card.at)} · {nameList(t.players)}</small><h3>{t.theme.title}</h3></div><span aria-hidden="true">✉</span></header><p className="travel-card-observation"><small>我的见闻</small>{turn.observation}</p>{turn.replies.map(reply=><div key={reply.assistantId} className="travel-card-reply"><strong>{assistantName(reply.assistantId)}</strong><p>{reply.text}</p></div>)}{!!turn.skipped.length&&<small>未回复：{nameList(turn.skipped)}</small>}<footer>来自你们真实的旅途对话</footer><button type="button" className="travel-collect" onClick={()=>void removeCard(card.id)}>删除这张明信片</button></article>
      })}
      {state.postcards.length>cardsShown&&<button type="button" onClick={()=>setCardsShown(n=>n+10)}>加载更多明信片（还有 {state.postcards.length-cardsShown} 张）</button>}
    </div>:page==='archive'?<div className="travel-list">
      {openedArchive?<><button type="button" onClick={()=>setArchiveId('')}>‹ 返回旅行册</button><h3>{openedArchive.theme.title}</h3><p>{nameList(openedArchive.players)} · {stamp(openedArchive.startedAt)}</p><button type="button" onClick={()=>void removeTrip(openedArchive.id,openedArchive.theme.title)}>删除这趟旅行</button>{!openedArchive.turns.length&&<p className="travel-empty">这趟旅程还没有对话。</p>}{openedArchive.turns.map((turn,index)=>turnView(openedArchive,turn,index))}</>:<><p className="travel-privacy">旅行册 {state.trips.length} / 120 趟，保留最近的旅程与明信片（最多 3000 张）。满了可以删除旧旅程整理，再开启新旅程；四款游戏共用存档预算，空间不足时先自动整理最旧的已结束旅程。</p>{!archived.length&&<p className="travel-empty">结束的旅程会在这里保存。</p>}{archived.slice(0,archiveShown).map(t=><div key={t.id} className="travel-archive-row"><button type="button" className="travel-archive-item" onClick={()=>setArchiveId(t.id)}><strong>{t.theme.title}</strong><small>{stamp(t.startedAt)} · {nameList(t.players)} · {t.turns.length} 站</small><span aria-hidden="true">›</span></button><button type="button" aria-label={'删除旅行 '+t.theme.title} onClick={()=>void removeTrip(t.id,t.theme.title)}>删除</button></div>)}{archived.length>archiveShown&&<button type="button" onClick={()=>setArchiveShown(n=>n+20)}>加载更多（还有 {archived.length-archiveShown} 趟）</button>}{!!archived.length&&<button type="button" onClick={()=>void clearArchive()}>清空已结束的旅程</button>}</>}
    </div>:trip?<div className="travel-list">
      <div className="travel-ticket"><small>正在旅行 · {trip.players.length===2?'三人同行':'双人同行'}</small><h3>{trip.theme.title}</h3><p>{nameList(trip.players)}</p><p>{trip.theme.scene}</p></div>
      {!trip.turns.length&&<p className="travel-invitation">{trip.theme.invitation}</p>}
      {trip.turns.map((turn,index)=>turnView(trip,turn,index))}
      {waiting.length&&latest?<div className="travel-actions"><p>待回信：{nameList(waiting)}</p>{busy?<button type="button" onClick={stop}>暂停等待</button>:<><button type="button" className="travel-primary" disabled={!onReply} onClick={()=>void requestReplies(trip.id,latest.id)}>重试未完成的回复</button><button type="button" onClick={()=>commit(()=>skipTravelPending(trip.id,latest.id),'已跳过未完成回复，可继续记录。')}>跳过未完成回复</button></>}</div>:<div className="travel-actions">
        <ExpandableTextarea fieldLabel="写下一段见闻" rows={3} value={draft} maxLength={1500} placeholder="把你想到的画面、问题或感受写下来…" onChange={event=>setDraft(event.target.value)}/>
        <button type="button" className="travel-primary" disabled={!onReply||!draft.trim()||busy} onClick={sendObservation}>发送见闻，请同行者回信</button>
        <button type="button" onClick={()=>{const result=commit(()=>finishTravel(trip.id),'旅程已保存到旅行册。');if(result)setDraft('')}}>结束旅程</button>
      </div>}
      {!onReply&&<p className="travel-error">当前版本未连接游戏回复服务，暂不能请求助手。</p>}
      <p className="travel-privacy">只有此处主动发送才会请求所选助手；旅途对话单独保存在本机，不会自动写入日常聊天或记忆。</p>
    </div>:<div className="travel-list">
      <h3>1 · 选择同行者</h3>
      <div className="travel-select">{members.map(a=><button type="button" key={a.id} aria-pressed={!group&&selectedOwner===a.id} onClick={()=>{setOwner(a.id);setGroup(false)}}>{a.name}</button>)}<button type="button" aria-pressed={group} disabled={members.length!==2} onClick={()=>setGroup(true)}>三人一起</button></div>
      <h3>2 · 挑选一个世界</h3>
      <div className="travel-theme-grid">{allThemes.map((t,index)=><button type="button" data-world={index%5} key={t.id} aria-pressed={chosenTheme.id===t.id} className="travel-world" onClick={()=>setThemeId(t.id)}><span aria-hidden="true">{art[index%art.length]}</span><strong>{t.title}</strong><small>{t.scene}</small></button>)}</div>
      <div className="travel-invitation"><strong>小引</strong><p>{chosenTheme.invitation}</p></div>
      <button type="button" className="travel-primary" disabled={!members.length||(!group&&!selectedOwner)} onClick={depart}>领取车票，出发</button>
      <button type="button" onClick={()=>setImporting(v=>!v)}>导入私人主题</button>
      {importing&&<div className="travel-actions"><p>支持 JSON 数组，每项包含 title（名称）、scene（描述）、invitation（邀请）。导入只动私人主题列表，不影响既有旅程。</p><div className="travel-select"><button type="button" aria-pressed={packMode==='merge'} onClick={()=>setPackMode('merge')}>合并导入</button><button type="button" aria-pressed={packMode==='replace'} onClick={()=>setPackMode('replace')}>替换导入</button></div><input type="file" accept=".json,application/json" aria-label="选择私人旅行主题包" onChange={async event=>{const file=event.target.files?.[0];if(!file)return;if(file.size>100000){setError('主题包太大');return}try{const text=await file.text();if(alive.current)importThemes(text)}catch{if(alive.current)setError('主题包文件读取失败，请重新选择')}}}/><ExpandableTextarea aria-label="私人旅行主题 JSON" value={packText} maxLength={100000} onChange={e=>setPackText(e.target.value)} rows={4} placeholder='[{"title":"小岛","scene":"月下的沙滩","invitation":"想去哪里？"}]'/><button type="button" onClick={()=>importThemes(packText)}>保存主题</button>{!!state.themes.length&&<button type="button" onClick={()=>{if(commit(()=>clearTravelThemes(),'私人主题已清空。'))setThemeId(TRAVEL_THEMES[0].id)}}>清空私人主题</button>}</div>}
    </div>}
  </section>
}
