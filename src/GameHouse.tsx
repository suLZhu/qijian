import type {GameReply} from './gameModuleTypes'
import {useFailureNotice} from './useFailureNotice'
import {readPulseSurface,PULSE_SURFACE_EVENT} from './pulseSurfaces.mjs'
import {circleConversationId,isGroupConversationId} from './circleHistory.mjs'
import {ExpandableTextarea} from './ExpandableTextarea'
import {lazy,Suspense,useEffect,useRef,useState} from 'react'
import {FISH_EVENT,PONDS,cancelFishRound,clearFishPack,fishPendingSettlements,fishSaveError,fishStorageNotice,importFishPack,readFishState,retryFishSettlement,startFishRound,type FishState,type FishRecord} from './fishpond.mjs'
import {SelectField} from './ThemedFields'
import {pushBackHandler} from './backStack.mjs'
import gameArt from './assets/phone-objects/game-house.svg'
import pondArtImage from './assets/game-objects/pond.svg'
import './GameHouse.css'

// Keep the three minigame surfaces out of the ordinary chat startup path.
const TravelGame=lazy(()=>import('./TravelGame').then(m=>({default:m.TravelGame})))
const QuestionsGame=lazy(()=>import('./QuestionsGame').then(m=>({default:m.QuestionsGame})))
const SnacksGame=lazy(()=>import('./SnacksGame').then(m=>({default:m.SnacksGame})))

type Assistant={id:string;name:string}
export type FishChat={owner:string;conversationId:string;messageId?:string}
export type FishConversation={id:string;title:string;archived?:boolean}
const pondArt=['✿','☾','✦','◇']
const getState=()=>{try{return {state:readFishState(),error:fishSaveError()}}catch(e){return {state:null,error:String((e as Error).message)}}}
function useFishState(){
  const [data,setData]=useState(getState)
  useEffect(()=>{const update=(e:Event)=>{const result=getState();const detail=(e as CustomEvent).detail;setData({...result,error:detail?.type==='error'?detail.error:result.error})};window.addEventListener(FISH_EVENT,update);window.addEventListener('storage',update);return()=>{window.removeEventListener(FISH_EVENT,update);window.removeEventListener('storage',update)}},[])
  return data
}
function FishArt({house}:{house:boolean}){return <img className="fish-house-art" src={house?gameArt:pondArtImage} alt="" aria-hidden="true"/>}
export function FishRoundStatus({conversationId}:{conversationId:string}){
  const {state,error}=useFishState()
  const [notice,setNotice]=useState<{scope:string;text:string}|null>(null),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  useEffect(()=>{const onEvent=(e:Event)=>{const d=(e as CustomEvent).detail;if(d?.conversationId!==conversationId)return;if(d.type==='caught'||d.type==='escaped'){setNotice({scope:conversationId,text:d.type==='caught'?'🐟 钓到啦！去游戏屋看鱼册':'鱼溜走了，下次再钓～'});clearTimeout(timer.current);timer.current=setTimeout(()=>setNotice(null),6000)}};window.addEventListener(FISH_EVENT,onEvent);return()=>{window.removeEventListener(FISH_EVENT,onEvent);clearTimeout(timer.current)}},[conversationId])
  if(error&&state?.round?.conversationId===conversationId)return <div className="fish-chat-notice" role="status">鱼塘保存失败，请到游戏屋检查</div>
  if(notice?.scope===conversationId)return <div className="fish-chat-notice is-result" role="status">{notice.text}</div>
  return state?.round?.conversationId===conversationId?<div className="fish-chat-notice" role="status">🐟 电子鱼塘 · 垂钓中</div>:null
}
export function GameHouse({assistants,conversations,activeIds,onOpenChat,messageExists,onReply}:{assistants:Assistant[];conversations:Record<string,FishConversation[]>;activeIds:Record<string,string>;onOpenChat:(chat:FishChat)=>void;messageExists?:(chat:FishChat)=>boolean;onReply?:GameReply}){
  const {state,error:readError}=useFishState()
  // 重启后待结算从落盘恢复：打开游戏屋先自动重试一次，仍失败才留按钮。
  useEffect(()=>{if(fishPendingSettlements().length){try{retryFishSettlement()}catch{}}},[])
  const [page,setPage]=useState<'house'|'pond'|'book'|'travel'|'questions'|'snacks'>('house')
  const [owner,setOwner]=useState(assistants[0]?.id||'')
  const [group,setGroup]=useState(false)
  const [pond,setPond]=useState(PONDS[0])
  const [word,setWord]=useState('')
  const [selectedConv,setSelectedConv]=useState('')
  const [error,setError]=useFailureNotice('游戏屋')
  const [importing,setImporting]=useState(false)
  const [packText,setPackText]=useState('')
  const [packMode,setPackMode]=useState<'replace'|'merge'>('merge')
  const [bookShown,setBookShown]=useState(20)
  const backRef=useRef<()=>boolean>(()=>false)
  backRef.current=()=>{
    if(importing){setImporting(false);return true}
    if(page==='house')return false
    setPage(page==='book'?'pond':'house');return true
  }
  useEffect(()=>pushBackHandler(()=>backRef.current()),[])
  const members=assistants.slice(0,2)
  const [,refreshInvites]=useState(0)
  useEffect(()=>{const update=()=>refreshInvites(v=>v+1);window.addEventListener(PULSE_SURFACE_EVENT,update);return()=>window.removeEventListener(PULSE_SURFACE_EVENT,update)},[])
  const invites=members.flatMap(member=>{const invite=readPulseSurface(member.id).game;return invite?[{member,invite}]:[]})
  const selectedOwner=members.some(a=>a.id===owner)?owner:members[0]?.id||''
  const live=(conversations[selectedOwner]||[]).filter(c=>!c.archived)
  const conv=live.find(c=>c.id===selectedConv)||live.find(c=>c.id===activeIds[selectedOwner])||live[0]
  const groupId=circleConversationId(members)
  const names=(ids:string[])=>ids.map(id=>assistants.find(a=>a.id===id)?.name||'已移除的助手').join('、')
  const go=(r:FishRecord|NonNullable<FishState['round']>)=>onOpenChat({owner:r.players[0],conversationId:r.conversationId,...('messageId'in r&&r.messageId?{messageId:r.messageId}:{})})
  const available=(r:NonNullable<FishState['round']>)=>isGroupConversationId(r.conversationId)?members.length===2:r.players.length===1&&(conversations[r.players[0]]||[]).some(c=>!c.archived&&c.id===r.conversationId)
  function start(){try{const scope=group?groupId:conv?.id||'';const players=group?members.map(a=>a.id):[selectedOwner];if(group&&players.length!==2)throw Error('三人模式需要两位助手');if(!scope)throw Error('请先为这位助手打开或建立一个聊天窗口');startFishRound({pond,target:word,conversationId:scope,players});setWord('');setError('');onOpenChat({owner:players[0],conversationId:scope})}catch(e){setError((e as Error).message)}}
  function savePack(raw:string){try{importFishPack(raw,undefined,packMode);setImporting(false);setPackText('');setWord('');setError('')}catch(e){setError((e as Error).message)}}
  function clearPack(){try{clearFishPack();setWord('');setError('')}catch(e){setError((e as Error).message)}}
  const catches=state?.records.filter(r=>r.result==='caught')||[]
  const moduleProps={assistants,onReply,onBack:()=>setPage('house' as const)}
  const Module=page==='travel'?TravelGame:page==='questions'?QuestionsGame:page==='snacks'?SnacksGame:null
  if(Module)return <div key={page} className="game-house-scroll game-house-module"><Suspense fallback={<p className="game-house-loading" role="status">正在打开小游戏…</p>}><Module {...moduleProps}/></Suspense></div>
  return <div key={page} className="game-house-scroll"><section className="fish-house" aria-label="游戏屋">
    <header className="fish-house-head"><FishArt house={page==='house'}/><div><span>小手机 · 三人游乐角</span><h2>{page==='house'?'游戏屋':page==='pond'?'电子鱼塘':'我的鱼册'}</h2><p>{page==='house'?'一起散步、猜默契、吃糖、钓鱼。':'藏好秘密，等一条鱼自己游过来。'}</p></div></header>
    {(error||readError)&&<p role="alert" className="fish-error">{error||readError}</p>}
    {!!fishStorageNotice()&&<p role="status" className="fish-note">{fishStorageNotice()}</p>}
    {!!fishPendingSettlements().length&&<button className="fish-secondary" onClick={()=>{try{retryFishSettlement();setError('')}catch(e){setError((e as Error).message)}}}>重试保存鱼塘结算（{fishPendingSettlements().length} 条待结算）</button>}
    {assistants.length>2&&<p className="fish-note">游戏屋一次带两位助手一起玩：{members.map(a=>a.name).join('、')}。{assistants.slice(2).map(a=>a.name).join('、')}暂未加入游戏。</p>}
    {page==='house'?<>{invites.length>0&&<section className="fish-panel" aria-label="游戏邀约"><h3>游戏邀约</h3>{invites.map(({member,invite})=><p key={member.id}><strong>{member.name}：</strong>{invite.text}<small>（邀约留言，未开局）</small></p>)}</section>}<button className="fish-game-card" onClick={()=>setPage('pond')}><span className="fish-game-symbol">🐟</span><span><strong>电子鱼塘</strong><small>藏词钓鱼 · 双人 / 三人 · {state?.round?'进行中':catches.length+' 条鱼'}</small></span><span>›</span></button><button className="fish-game-card game-house-travel" onClick={()=>setPage('travel')}><span className="fish-game-symbol" aria-hidden="true">✉</span><span><strong>童话旅行</strong><small>挑一张车票，留一张共同明信片</small></span><span>›</span></button><button className="fish-game-card game-house-questions" onClick={()=>setPage('questions')}><span className="fish-game-symbol" aria-hidden="true">✎</span><span><strong>默契五十问</strong><small>各自作答，等大家写完再揭晓</small></span><span>›</span></button><button className="fish-game-card game-house-snacks" onClick={()=>setPage('snacks')}><span className="fish-game-symbol" aria-hidden="true">🍬</span><span><strong>零食铺</strong><small>选一种创意口味，轻松玩一局</small></span><span>›</span></button></>:<>
    <nav className="fish-nav"><button onClick={()=>setPage('house')}>‹ 游戏屋</button><button aria-pressed={page==='pond'} onClick={()=>setPage('pond')}>鱼塘</button><button aria-pressed={page==='book'} onClick={()=>setPage('book')}>鱼册 {catches.length}</button></nav>
    {page==='book'?<section className="fish-book"><p>仅记录真实钓到的词、时间和获胜助手；不复制私人聊天原文。</p>{!catches.length&&<p className="fish-empty">还没有鱼，去聊天里钓一条吧。</p>}{catches.slice(0,bookShown).map(r=><article key={r.id}><span className="fish-book-icon">🐠</span><div><strong>{r.target}</strong><small>{r.pond} · {names([r.winner||''])} · {new Date(r.finishedAt).toLocaleString('zh-CN')}</small></div>{available(r)&&(!messageExists||messageExists({owner:r.winner||r.players[0],conversationId:r.conversationId,messageId:r.messageId}))?<button onClick={()=>go(r)}>原话 ›</button>:<small>原话不在当前记录</small>}</article>)}{catches.length>bookShown&&<button className="fish-secondary" onClick={()=>setBookShown(n=>n+20)}>加载更多（还有 {catches.length-bookShown} 条）</button>}
    <p className="fish-note">鱼册保留最近 300 条记录，更早的会自动整理掉。四款游戏共用存档预算，空间不足时保留最近记录、先整理最旧的。</p>
    {state?.records[0]?.result==='escaped'&&<p className="fish-empty">上一轮：鱼溜走了（你先说出了秘密词）。</p>}</section>:state?.round?<section className="fish-panel"><h3>正在垂钓</h3><p>{state.round.pond} · {names(state.round.players)}{state.round.players.length===2?' · 三人':' · 双人'}</p><div className="fish-secret"><small>只有你看得见的秘密词</small><strong>{state.round.target}</strong></div><p>回到指定聊天，自然引导助手说出秘密词。记得自己不要说出来。</p><button className="fish-primary" disabled={!available(state.round)} onClick={()=>go(state.round!)}>回到聊天</button><button className="fish-secondary" onClick={()=>{try{cancelFishRound();setError('')}catch(e){setError((e as Error).message)}}}>结束本轮</button></section>:<section className="fish-panel"><h3>1 · 选一起玩的朋友</h3><div className="fish-choices">{members.map(a=><button key={a.id} aria-pressed={!group&&selectedOwner===a.id} onClick={()=>{setOwner(a.id);setGroup(false);setSelectedConv('')}}>{a.name}</button>)}<button disabled={members.length!==2} aria-pressed={group} onClick={()=>setGroup(true)}>三人一起</button></div>
    {!group&&<div className="fish-label"><span>聊天窗口</span>{live.length?<SelectField ariaLabel="聊天窗口" value={conv?.id||''} options={live.map(c=>({value:c.id,label:c.title||'聊天'}))} onChange={setSelectedConv}/>:<p className="fish-note">请先为这位助手打开或建立一个聊天窗口</p>}</div>}
    <h3>2 · 记下助手选的鱼塘</h3><p>先让助手从下面四个鱼塘里选一个，再回来记下它的选择。无需向助手透露你的秘密词。</p><div className="fish-ponds">{PONDS.map((p,i)=><button data-pond={i} key={p} aria-pressed={pond===p} onClick={()=>{setPond(p);setWord('')}}><span>{pondArt[i]}</span>{p}</button>)}</div>
    <button className="fish-secondary" disabled={!group&&!conv} onClick={()=>onOpenChat({owner:group?members[0]?.id||'':selectedOwner,conversationId:group?groupId:conv?.id||''})}>去聊天请助手选鱼塘 ›</button>
    <h3>3 · 悄悄选一条鱼</h3><p>你先说出秘密词就失败；助手在这轮自然聊天中先说出，就钓到。工具、旧消息和未完成回复不算。</p>
    {!!state?.pack?.[pond]?.length&&<div className="fish-word-grid">{state.pack[pond].map(token=><button key={token} aria-pressed={word===token} onClick={()=>setWord(token)}>{token}</button>)}</div>}
    <label className="fish-label">秘密词<input type="text" autoComplete="off" maxLength={80} value={word} onChange={e=>setWord(e.target.value)} placeholder="比如：月光"/></label>
    {word.trim().length===1?<p className="fish-note">只有一个字的秘密词很容易被自然说出来，建议至少两个字。</p>:<p className="fish-note">建议选至少两个字的秘密词；代码块、引用和链接里贴词不算说出。</p>}
    <button className="fish-primary" disabled={!state||!word.trim()||(!group&&!conv)} onClick={start}>藏好秘密，去钓鱼</button><button className="fish-secondary" onClick={()=>setImporting(v=>!v)}>导入私人鱼词包</button>
    {importing&&<div className="fish-import"><p>从本机选择 JSON 词包，或粘贴内容。格式：{"{\"浪漫\":[\"月光\"]}"}。只在本地存储，绝不放进聊天提示词。</p><div className="fish-choices"><button aria-pressed={packMode==='merge'} onClick={()=>setPackMode('merge')}>合并导入</button><button aria-pressed={packMode==='replace'} onClick={()=>setPackMode('replace')}>替换导入</button></div><input type="file" accept="application/json,.json" onChange={async e=>{const f=e.target.files?.[0];if(f){if(f.size>100000){setError('词包太大');return}try{savePack(await f.text())}catch{setError('词包文件读取失败，请重新选择')}}}}/><ExpandableTextarea aria-label="词包 JSON" maxLength={100000} value={packText} onChange={e=>setPackText(e.target.value)}/><button className="fish-secondary" onClick={()=>savePack(packText)}>保存词包</button>{!!state?.pack&&Object.keys(state.pack).length>0&&<button className="fish-secondary" onClick={clearPack}>清空私人词包</button>}</div>}
    </section>}</>}
  </section></div>
}
