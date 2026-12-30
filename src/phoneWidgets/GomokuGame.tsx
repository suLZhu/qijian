import {useEffect,useMemo,useRef,useState} from 'react'
import {useFailureNotice} from '../useFailureNotice'
import {widgetStorageKey} from '../widgetContext.mjs'
import {normalizeWidgetCommand,runWidgetJob,type WidgetBridge,type WidgetEvent} from '../phoneWidgetBridge.mjs'
import {GOMOKU_SIZE,gomokuBridgeState,gomokuMove,gomokuMovesFromStore,gomokuPosition,gomokuWhiteCell} from './gomoku.mjs'
import {centralSet,centralAssertNoLeftover} from '../centralWriteGate.mjs'

const changed='qijian:gomoku-updated'
const colorName={black:'黑棋',white:'白棋'}
type Game={sessionId:string;moves:number[];comment?:string;whiteSource?:'assistant'|'offline';finishReported?:boolean;whiteFailed?:boolean}
const emptyGame:Game={sessionId:'',moves:[]}
const whiteRequests=new Map<string,{sessionId:string;controller:AbortController}>()
const openViews=new Map<string,number>()
const lastOpened=new Map<string,number>()

function readGame(key:string):{raw:Record<string,unknown>;game:Game}{
  const raw:unknown=JSON.parse(localStorage.getItem(key)||'{}')
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('棋局数据格式无效')
  const record=raw as Record<string,unknown>
  const meta=record.gomokuV1 as Partial<Game>|undefined
  const sessionId=typeof meta?.sessionId==='string'&&/^[\w-]{1,64}$/.test(meta.sessionId)?meta.sessionId:''
  const comment=typeof meta?.comment==='string'?meta.comment.slice(0,120):undefined
  const whiteSource=meta?.whiteSource==='assistant'||meta?.whiteSource==='offline'?meta.whiteSource:undefined
  return {raw:record,game:{sessionId,moves:gomokuMovesFromStore(record),comment,whiteSource,finishReported:meta?.finishReported===true,whiteFailed:meta?.whiteFailed===true}}
}
function announce(key:string){window.dispatchEvent(new CustomEvent(changed,{detail:key}))}
function writeGame(key:string,raw:Record<string,unknown>,game:Game){
  // journal 禁写（rescan 82c0 P1-2 同类）：棋局存档与 widgetContext
  // 同口径，恢复未完成不落盘拼代，抛错由界面明示保存失败。
  centralAssertNoLeftover(localStorage,'五子棋存档保存')
  centralSet(localStorage,key,JSON.stringify({...raw,gomokuV1:game}))
  announce(key)
}
function getOrStart(key:string){
  const {raw,game}=readGame(key)
  if(game.sessionId)return game
  const next={...game,sessionId:crypto.randomUUID()}
  writeGame(key,raw,next)
  return next
}
function samePosition(a:Game,b:Game){
  return a.sessionId===b.sessionId&&a.moves.length===b.moves.length&&a.moves.every((move,index)=>move===b.moves[index])
}
function updateCurrent(key:string,snapshot:Game,patch:Partial<Game>){
  const {raw,game}=readGame(key)
  if(!samePosition(snapshot,game))return false
  writeGame(key,raw,{...game,...patch})
  return true
}
function eventFor(person:string,id:string,game:Game,kind:WidgetEvent['kind'],suffix:string):WidgetEvent{
  return {person,widgetId:id,game:'gomoku',kind,sessionId:game.sessionId,eventId:game.sessionId+':'+suffix,
    ...(kind==='user_action'?{action:'place'}:{}),state:gomokuBridgeState(game.moves)}
}
function request(onEvent:WidgetBridge,event:WidgetEvent,controller=new AbortController(),timeoutMs=45000){
  return new Promise<Awaited<ReturnType<WidgetBridge>>>((resolve,reject)=>{
    const cancel=()=>{clearTimeout(timer);reject(controller.signal.reason)}
    const timer=setTimeout(()=>controller.abort(Error('互动等待超时')),timeoutMs)
    controller.signal.addEventListener('abort',cancel,{once:true})
    Promise.resolve().then(()=>onEvent(event,controller.signal)).then(resolve,reject)
      .finally(()=>{clearTimeout(timer);controller.signal.removeEventListener('abort',cancel)})
  })
}
function mountSession(key:string,person:string,id:string,game:Game,onEvent:WidgetBridge){
  const jobKey=key+':'+game.sessionId+':open'
  const now=Date.now(),count=openViews.get(jobKey)??0
  openViews.set(jobKey,count+1)
  if(!count&&now-(lastOpened.get(jobKey)??0)>650){
    lastOpened.set(jobKey,now)
    if(lastOpened.size>128)lastOpened.delete(lastOpened.keys().next().value!)
    void runWidgetJob(jobKey,async()=>{
      const command=normalizeWidgetCommand(await request(onEvent,eventFor(person,id,game,'app_opened','open:'+crypto.randomUUID())),'gomoku')
      // A request made by opening a board can at most leave a comment.
      if(command?.type==='gomoku_comment'&&!game.moves.length)updateCurrent(key,game,{comment:command.comment})
    }).catch(()=>{})
  }
  return ()=>{
    const views=openViews.get(jobKey)??0
    if(views<=1)openViews.delete(jobKey)
    else openViews.set(jobKey,views-1)
  }
}
function askForWhite(key:string,person:string,id:string,game:Game,onEvent:WidgetBridge){
  return runWidgetJob(key+':'+game.sessionId+':turn:'+game.moves.length,async()=>{
    const current=readGame(key).game
    if(!samePosition(current,game)||current.whiteFailed)return
    const controller=new AbortController()
    whiteRequests.set(key,{sessionId:game.sessionId,controller})
    try{
      let command=null
      try{command=normalizeWidgetCommand(await request(onEvent,eventFor(person,id,game,'user_action','turn:'+game.moves.length),controller),'gomoku')}catch{/* A failed assistant leaves the native board playable. */}
      if(!samePosition(readGame(key).game,game))return
      const assistantCell=gomokuWhiteCell(game.moves,command)
      // 36：连着助手时绝不本地 AI 代下冒充助手回招；没回招就
      // 明说并给重试，棋盘停在白棋回合等助手。
      if(assistantCell===null){updateCurrent(key,game,{whiteFailed:true});return}
      const cell=assistantCell
      const next=gomokuMove(game.moves,cell)
      if(next===game.moves)return
      const applied=updateCurrent(key,game,{moves:next,whiteSource:'assistant',whiteFailed:false,
        comment:command?.type==='gomoku_move'?command.comment:undefined})
      // This is not tied to the view that started the request: continuing
      // the turn or closing an overlay cannot lose an authoritative result.
      if(applied){
        const position=gomokuPosition(next)
        if(position.winner||position.draw)void reportFinish(key,person,id,{...game,moves:next},onEvent)
      }
    }finally{
      if(whiteRequests.get(key)?.controller===controller)whiteRequests.delete(key)
    }
  })
}
function reportFinish(key:string,person:string,id:string,game:Game,onEvent:WidgetBridge){
  return runWidgetJob(key+':'+game.sessionId+':finish',async()=>{
    const current=readGame(key).game
    if(game.finishReported||(samePosition(current,game)&&current.finishReported))return
    const event=eventFor(person,id,game,'game_finished','finish')
    for(const delay of [0,1200,4500]){
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay))
      try{
        const command=normalizeWidgetCommand(await request(onEvent,event),'gomoku')
        if(command?.type!=='gomoku_comment')throw Error('助手未返回赛后点评')
        // Keep the finish ID stable across retries even if the user starts a
        // new game before memory I/O completes.
        updateCurrent(key,game,{finishReported:true,...(command?.type==='gomoku_comment'?{comment:command.comment}:{})})
        return
      }catch{/* Retry with the same idempotency identity. */}
    }
  }).catch(()=>{})
}

export function GomokuGame({person,id,onEvent}:{person:string;id:string;onEvent?:WidgetBridge}){
  const key=widgetStorageKey(person,id)
  const [saved,setSaved]=useState<Game>(()=>{try{return readGame(key).game}catch{return emptyGame}})
  const [error,setError]=useFailureNotice('五子棋')
  const callback=useRef(onEvent)
  callback.current=onEvent
  const connected=!!onEvent
  useEffect(()=>{
    const refresh=(event?:Event)=>{
      if(event&&(event instanceof StorageEvent?event.key:(event as CustomEvent<string>).detail)!==key)return
      try{setSaved(getOrStart(key))}catch{setError('棋局读取失败，已保留原有存档。')}
    }
    window.addEventListener(changed,refresh)
    window.addEventListener('storage',refresh)
    refresh()
    return()=>{window.removeEventListener(changed,refresh);window.removeEventListener('storage',refresh)}
  },[key])
  useEffect(()=>{
    const bridge=callback.current
    if(!connected||!bridge||!saved.sessionId)return
    return mountSession(key,person,id,saved,bridge)
  // An ordinary turn updates the position, not the open session.
  },[key,person,id,saved.sessionId,connected])
  const game=useMemo(()=>gomokuPosition(saved.moves),[saved.moves])
  const whiteFailed=connected&&game.turn==='white'&&!game.winner&&!game.draw&&saved.whiteFailed===true
  const waiting=connected&&game.turn==='white'&&!game.winner&&!game.draw&&!whiteFailed
  useEffect(()=>{
    const bridge=callback.current
    if(!bridge||!saved.sessionId)return
    if((game.winner||game.draw)&&!saved.finishReported)void reportFinish(key,person,id,saved,bridge)
    else if(waiting&&!whiteFailed)void askForWhite(key,person,id,saved,bridge).catch(()=>setError('白棋未能保存，请检查本机存储。'))
  },[key,person,id,saved,game.winner,game.draw,waiting,whiteFailed])
  function play(cell:number|null){
    try{
      const {raw,game}=readGame(key)
      if(cell!==null&&connected&&gomokuPosition(game.moves).turn!=='black')return
      const next=cell===null?[]:gomokuMove(game.moves,cell)
      if(cell!==null&&next===game.moves)return
      const snapshot:Game=cell===null?{sessionId:crypto.randomUUID(),moves:[]}:{
        ...game,sessionId:game.sessionId||crypto.randomUUID(),moves:next,comment:undefined,whiteSource:undefined,whiteFailed:false,
      }
      writeGame(key,raw,snapshot)
      if(cell===null&&whiteRequests.get(key)?.sessionId===game.sessionId)whiteRequests.get(key)?.controller.abort()
      setSaved(snapshot)
      setError('')
      const result=gomokuPosition(next),bridge=callback.current
      if(cell!==null&&bridge){
        if(result.winner||result.draw){
          void request(bridge,eventFor(person,id,snapshot,'user_action','turn:'+next.length)).catch(()=>{})
          void reportFinish(key,person,id,snapshot,bridge)
        }else{
          void askForWhite(key,person,id,snapshot,bridge).catch(()=>setError('白棋未能保存，请检查本机存储。'))
        }
      }
    }catch{setError('棋局保存失败，未覆盖原有存档。')}
  }
  function retryWhite(){
    const bridge=callback.current
    if(!bridge)return
    try{
      // A stale view must never restart a turn already retried or completed
      // elsewhere. Clearing the shared failure also releases the wait UI.
      const {game:current}=readGame(key)
      if(!current.whiteFailed||gomokuPosition(current.moves).turn!=='white')return
      if(!updateCurrent(key,current,{whiteFailed:false}))return
      setError('')
      void askForWhite(key,person,id,current,bridge).catch(()=>setError('白棋未能保存，请检查本机存储。'))
    }catch{setError('白棋未能保存，请检查本机存储。')}
  }
  return <section className="qj-gomoku" aria-label="五子棋">
    <div className="qj-gomoku-bar">
      <span role="status">{game.winner?colorName[game.winner]+'获胜':game.draw?'平局':whiteFailed?'助手还没回招':waiting?'等助手落白棋…':connected?colorName[game.turn]+'落子':'本地双人 · '+colorName[game.turn]+'落子'}</span>
      {whiteFailed&&<button type="button" onClick={retryWhite}>请助手落子</button>}
      <button type="button" onClick={()=>play(null)}>新开局</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    {(saved.comment||saved.whiteSource==='offline')&&<p className="qj-gomoku-comment" aria-live="polite">
      {saved.comment||'上一手是旧版的本地走法。'}
    </p>}
    <div className="qj-gomoku-board" role="group" aria-label="15×15 五子棋棋盘">
      {game.cells.map((stone,cell)=>{
        const row=Math.floor(cell/GOMOKU_SIZE)+1,column=cell%GOMOKU_SIZE+1
        return <button type="button" className="qj-gomoku-cell" key={cell} data-stone={stone||undefined}
          data-last={saved.moves.at(-1)===cell?'true':undefined}
          data-star={(row===8&&column===8)||([4,12].includes(row)&&[4,12].includes(column))?'true':undefined}
          aria-label={`第${row}行第${column}列${stone?'，'+colorName[stone]:''}`}
          disabled={!!stone||!!game.winner||game.draw||waiting||whiteFailed} onClick={()=>play(cell)}>
          {stone&&<span className="qj-gomoku-stone" aria-hidden="true"/>}
        </button>
      })}
    </div>
  </section>
}
