import type {GameReply} from './gameModuleTypes'
import {useFailureNotice} from './useFailureNotice'
import {GameHouse,type FishChat,type FishConversation} from './GameHouse'
import {QjChevron,IconArchive,IconBook,IconCalendar,IconChat,IconClock,IconFolder,IconGamepad,IconHeart,IconMail,IconMoon,IconMusic,IconPhone,IconPhoto,IconSun} from './icons'
import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {importPhoneLayout,serializePhoneLayoutForStorage,phoneLayoutKey,type WidgetItem} from './phoneGrid.mjs'
import {changePhoneWidget,type PhoneWidgetRequest} from './phoneWidgetIdentity.mjs'
import {phoneWidgets} from './phoneWidgets/registry'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import {confirmDialog} from './uiDialog'
import {pushBackHandler} from './backStack.mjs'
import {clearDesktopGrant,desktopItemKey,desktopPlayers,saveDesktopPlayers} from './phoneDesktopSharing.mjs'
import {sharedWidgetStorageId,widgetStorageKey} from './widgetContext.mjs'
import {centralRemove} from './centralWriteGate.mjs'
import {albumAsset,listAlbum} from './albumStore.mjs'
import {idbStateWarmed,readHeavyLocal,warmupIdbState,writeHeavyLocal,removeHeavyLocal} from './idbStateStore.mjs'
import {appRefOf,applyMiniPhoneOperation,ensureAppItems,enterSpace,MINI_PHONE_KEY,MINI_PHONE_UPDATED,normalizeMiniPhone,removeAppEntrances,resolveImageRefsInArgs,SPACE_IDS,type MiniPhoneItem,type MiniPhoneState,type SpaceId} from './miniPhone.mjs'
import {openInAppBrowser} from './openWebPage.mjs'
import './PhoneSpace.css'
import {SugarJar} from './SugarJar'
import {CoreadRoom,StudyRoom} from './StudyRoom'
import {CandyCabinet,CandyCabinetWidget,type CandyChatTarget} from './CandyCabinet'
import {RelayBalanceWidget} from './RelayBalanceWidget'
import {PhoneObjectIcon} from './PhoneObjectIcon'
import {CollectionCabinet,FridgeWall,PostOffice,PublicHomeTop} from './HomeLife'
import {HOME_LIFE_KEY,HOME_LIFE_UPDATED,normalizeHomeLifeState,postDotCount} from './homeLife.mjs'

export const PHONE_LAYOUT_UPDATED='qijian:phone-layout-updated'
export function readPhoneLayout(person:string){
  // 小手机自定义桌面超阈值时 spill 进 IndexedDB，预热缓存同步可读。
  const raw=readHeavyLocal(phoneLayoutKey(person));return raw?importPhoneLayout(raw,[],phoneWidgets):[]
}
export async function mountPhoneWidget(person:string,request:PhoneWidgetRequest,config?:unknown,game?:'gomoku',publish=true){
  // P0-3：预热未完成时布局可能只在 IndexedDB 里、同步读为空，禁止在
  // 默认布局上改写覆盖真布局；明确报错让助手稍后重试，不假装成功。
  if(!idbStateWarmed()){void warmupIdbState().catch(()=>{});throw Error('小手机数据正在加载，稍后再试，以免覆盖已有桌面')}
  // 桌面布局读坏时禁止在默认布局上继续写、覆盖原文。
  const rawLayout=readHeavyLocal(phoneLayoutKey(person))
  if(rawLayout){
    try{importPhoneLayout(rawLayout,[],phoneWidgets)}catch{
      const backupKey=phoneLayoutKey(person)+'.corrupt-backup'
      if(!readHeavyLocal(backupKey))void writeHeavyLocal(backupKey,rawLayout).catch(()=>{})
      throw Error('小手机桌面数据损坏，原文已保留，暂停改动以免覆盖')
    }
  }
  const items=readPhoneLayout(person)
  const result=changePhoneWidget(items,request,config,game,phoneWidgets)
  await writeHeavyLocal(phoneLayoutKey(person),serializePhoneLayoutForStorage(result.items))
  if(publish)window.dispatchEvent(new CustomEvent(PHONE_LAYOUT_UPDATED,{detail:person}))
  return result.id
}
export function usePhoneLayout(person:string){
  const read=()=>{try{return readPhoneLayout(person)}catch{return []}}
  const [snapshot,setSnapshot]=useState(()=>({person,items:read()}))
  useEffect(()=>{
    const update=()=>setSnapshot({person,items:read()})
    const refresh=(e:Event)=>{if((e as CustomEvent).detail===person)update()}
    window.addEventListener(PHONE_LAYOUT_UPDATED,refresh)
    update()
    return()=>window.removeEventListener(PHONE_LAYOUT_UPDATED,refresh)
  },[person])
  // During a scope switch, never expose an old assistant's item with the new scope.
  return snapshot.person===person?snapshot.items:read()
}
const titleOf=(item:WidgetItem)=>String(item.state.title||phoneWidgets[item.type].label)
export function usePhoneWidgetTitle(person:string,id:string|undefined){
  const item=usePhoneLayout(person).find(row=>row.id===id&&row.type==='custom')
  return item?titleOf(item):''
}
function widget(person:string,item:WidgetItem,onEvent?:WidgetBridge,shared=false,actor=person){
  return phoneWidgets.custom.render?.({person,id:item.id,state:item.state,onEvent,shared,actor})
}
export function ChatWidget({person,id,expanded=false,onEvent}:{person:string;id:string;expanded?:boolean;onEvent?:WidgetBridge}){
  const item=usePhoneLayout(person).find(row=>row.id===id&&row.type==='custom')
  const details=useRef<HTMLDetailsElement>(null)
  const [open,setOpen]=useState(expanded)
  useEffect(()=>{if(expanded&&details.current){details.current.open=true;setOpen(true);details.current.scrollIntoView({block:'nearest'})}},[expanded])
  return item?<details ref={details} className="chat-widget" open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary><span className="qj-disclosure-label">{titleOf(item)}</span><QjChevron/></summary>{open&&<div className="chat-widget-body">{widget(person,item,onEvent)}</div>}</details>:<span>互动组件不可用</span>
}
// 2026-12-23 顾惟修正：进小手机默认公共页；公共页做成助手页那样，
// 聊天/电话/记忆回廊/中转账本四项放公共页最下面纯图标底栏；
// 书房是助手的，放回助手页，底栏相册+糖果柜+书房三项纯图标。
const publicAppsList=[
  ['messages','聊天',IconChat],['phone-call','通话',IconPhone],
  ['memory','记忆回廊',IconBook],['dream','夜梦回响',IconMoon],
] as const
const publicRowApps=publicAppsList.slice(0,3)
const publicDreamApp=publicAppsList[3]
const dockApps=[['album','相册',IconPhoto]] as const
export type PhoneBuiltin=(typeof publicAppsList)[number][0]|(typeof dockApps)[number][0]
export type PhoneSwitchInfo={owner:string;mode:'space'|'actor';inRoom:boolean}
export type OpenPhoneApp={owner:string;id:string;title:string;noteId?:string;builtin?:'sugar-jar'|'study'|'coread'|'candy'|'game-house'|'fridge'|'post'|'cabinet'}
type DesktopAssistant={id:string;name:string}
type DesktopApp=OpenPhoneApp&{key:string;ownerName:string;item:WidgetItem}
function listDesktopApps(assistants:DesktopAssistant[]){
  return assistants.flatMap(({id:owner,name:ownerName})=>{
    try{
      return readPhoneLayout(owner).filter(row=>!row.hidden&&row.type==='custom').map(item=>({
        key:desktopItemKey(owner,item.id),owner,id:item.id,ownerName,item,title:titleOf(item)
      }))
    }catch{return []}
  })
}
export function resolveDesktopSlot(assistants:DesktopAssistant[],owner:string,slot:unknown){
  if(typeof slot!=='number'||!Number.isSafeInteger(slot)||slot<1)throw Error('桌面位置需为从 1 开始的编号')
  // 槽位按自己房间 items 顺序数 widget/app 积木，不可误改另一位。
  const state=readMiniPhoneState(assistants)
  const space=Object.values(state.spaces).find(row=>row.assistantId===owner)
  const app=(space?.items||[]).map(appRefOf).filter((ref):ref is string=>!!ref)[slot-1]
  if(!app)throw Error('自己桌面上没有这个位置的应用')
  return app
}
// ── 小手机多空间状态（IndexedDB 大镜像层，强制 indexed） ──────────────
let migratingMiniPhone=false
export function readMiniPhoneState(assistants:DesktopAssistant[]):MiniPhoneState{
  const raw=readHeavyLocal(MINI_PHONE_KEY)
  const state=normalizeMiniPhone(raw,assistants)
  // P0-3：预热未完成只读不写。此时 raw 为空不代表房间真空——真状态
  // 还在 IndexedDB 里没进缓存；若照常做 appsMigrated 迁移写回，空房间
  // 会整包覆盖两位助手的壁纸/积木/未读。触发预热，完成后组件与
  // MINI_PHONE_UPDATED 监听会重读真状态再迁移。
  if(!idbStateWarmed()){void warmupIdbState().catch(()=>{});return state}
  if(state.broken){
    // 读坏保留原文备份键，不迁移、不自动写回空房间覆盖。
    const backupKey=MINI_PHONE_KEY+'.corrupt-backup'
    if(raw&&!readHeavyLocal(backupKey))void writeHeavyLocal(backupKey,raw).catch(()=>{})
    return state
  }
  // 现有桌面数据迁移不丢：已有自定义应用一次性迁进自己房间 items。
  if(!migratingMiniPhone){
    let changed=false
    for(const {id} of assistants){
      const space=Object.values(state.spaces).find(row=>row.assistantId===id)
      if(space&&!space.appsMigrated){
        const widgets=readPhoneLayout(id).filter(row=>!row.hidden&&row.type==='custom')
          .map(row=>({id:row.id,title:titleOf(row),emoji:typeof row.state.emoji==='string'?row.state.emoji:undefined,image:typeof row.state.image==='string'?row.state.image:undefined}))
        try{changed=ensureAppItems(state,id,widgets)||changed}catch{/* 房间容量不足：不丢原桌面，显式挂载时会报错。 */}
      }
    }
    if(changed){
      migratingMiniPhone=true
      void saveMiniPhoneState(state).catch(error=>window.dispatchEvent(new CustomEvent('qijian:mini-phone-error',{detail:String(error?.message||error)}))).finally(()=>{migratingMiniPhone=false})
    }
  }
  return state
}
// 新挂组件后把应用积木补进自己房间（已存在不重复），并点亮微光。
export async function ensureMiniPhoneAppItem(assistants:DesktopAssistant[],person:string,id:string,title:string,emoji?:string,image?:string,iconExplicit=false,createMissing=true){
  const state=readMiniPhoneState(assistants)
  if(state.broken)throw Error('小手机房间数据损坏，原文已保留')
  const space=Object.values(state.spaces).find(row=>row.assistantId===person)
  if(!space)throw Error('当前助手没有可挂载的私人房间')
  // update 只同步已有入口（P1-9）：他摘掉的入口不因更新应用长回来；
  // create/move_item(refId) 才新建入口。
  const changed=ensureAppItems(state,person,[{id,title,emoji,image,iconExplicit}],{createMissing})
  if(!changed)return
  space.hasUnreadUpdate=true;space.lastUpdatedAt=new Date().toISOString()
  await saveMiniPhoneState(state)
}
export async function saveMiniPhoneState(state:MiniPhoneState){
  if(state.broken)throw Error('小手机数据损坏，原文已保留') // 损坏状态禁止自动写回，原文保留待恢复
  // P0-3：未预热时手里的 state 可能是基于空读派生的，禁止写回覆盖
  // IndexedDB 里的真房间；等预热完成广播重读，界面回到真状态。
  // （idbStateStore 冷写闸是第二道防线，覆盖绕过这里的直写。）
  if(!idbStateWarmed()){
    void warmupIdbState().then(()=>window.dispatchEvent(new CustomEvent(MINI_PHONE_UPDATED))).catch(()=>{})
    throw Error('小手机数据正在加载，稍后再试')
  }
  await writeHeavyLocal(MINI_PHONE_KEY,JSON.stringify(state))
  window.dispatchEvent(new CustomEvent(MINI_PHONE_UPDATED))
}
let phoneWriteTail:Promise<unknown>=Promise.resolve()
function serializePhoneWrite<T>(job:()=>Promise<T>){
  const next=phoneWriteTail.then(job,job)
  phoneWriteTail=next.catch(()=>{})
  return next
}
export function mountPhoneWidgetToDesktop(assistants:DesktopAssistant[],person:string,request:PhoneWidgetRequest,config?:unknown,game?:'gomoku'){
  return serializePhoneWrite(async()=>{
    const room=readMiniPhoneState(assistants)
    if(room.broken||!Object.values(room.spaces).some(space=>space.assistantId===person))throw Error('当前私人房间不可写，未挂载组件')
    const key=phoneLayoutKey(person),before=readHeavyLocal(key)
    const id=await mountPhoneWidget(person,request,config,game,false)
    const row=readPhoneLayout(person).find(item=>item.id===id)
    const title=String(row?.state.title||request.title||request.name||'互动组件')
    const iconExplicit=request.emoji!==undefined||request.icon!==undefined||request.image!==undefined
    try{await ensureMiniPhoneAppItem(assistants,person,id,title,typeof row?.state.emoji==='string'?row.state.emoji:undefined,typeof row?.state.image==='string'?row.state.image:undefined,iconExplicit,request.operation==='create')}
    catch(error){
      try{if(before===null)await removeHeavyLocal(key);else await writeHeavyLocal(key,before);window.dispatchEvent(new CustomEvent(PHONE_LAYOUT_UPDATED,{detail:person}))}
      catch{throw Error('组件配置已写入但桌面挂载失败，恢复旧配置也失败；请核对组件 '+id+'，不要重复新建')}
      throw error
    }
    window.dispatchEvent(new CustomEvent(PHONE_LAYOUT_UPDATED,{detail:person}))
    return {id,title}
  })
}
// 真删自定义应用：本体（自己布局）+ 自己房间全部入口 + 存档
// （私人桶、共享桶、互动授权/回传缓存、共享授权）一并删，删完
// 入口不会长回来（ensureAppItems 只按现存本体挂入口）。只动自己
// 名下：布局/房间/存档键全按 person 隔离，另一位同 id 应用不受
// 影响；聊天里嵌的同应用卡片之后显示不可用。任一步失败尽量回滚
// 布局与房间，存档最后清，清不掉如实回报不假装全删干净。
export function deletePhoneWidgetFromDesktop(assistants:DesktopAssistant[],person:string,request:PhoneWidgetRequest){
  return serializePhoneWrite(async()=>{
    if(!idbStateWarmed()){void warmupIdbState().catch(()=>{});throw Error('小手机数据正在加载，稍后再试，以免覆盖已有桌面')}
    const room=readMiniPhoneState(assistants)
    if(room.broken||!Object.values(room.spaces).some(space=>space.assistantId===person))throw Error('当前私人房间不可写，未删除组件')
    const key=phoneLayoutKey(person),before=readHeavyLocal(key)
    const items=readPhoneLayout(person)
    const result=changePhoneWidget(items,{...request,operation:'delete'},undefined,undefined,phoneWidgets)
    await writeHeavyLocal(key,serializePhoneLayoutForStorage(result.items))
    let entrancesRemoved=0
    try{
      const state=readMiniPhoneState(assistants)
      entrancesRemoved=removeAppEntrances(state,person,result.id)
      await saveMiniPhoneState(state)
    }catch(error){
      try{if(before===null)await removeHeavyLocal(key);else await writeHeavyLocal(key,before)}
      catch{throw Error('应用本体已删但入口清理与回滚都失败；请核对组件 '+result.id+'，不要重复删除')}
      throw error
    }
    window.dispatchEvent(new CustomEvent(PHONE_LAYOUT_UPDATED,{detail:person}))
    let archiveNote=''
    try{
      for(const storeId of [result.id,sharedWidgetStorageId(result.id)]){
        const bucket=widgetStorageKey(person,storeId)
        centralRemove(localStorage,bucket)
        centralRemove(localStorage,bucket+'.interactive.grant')
        centralRemove(localStorage,bucket+'.interactive-state')
      }
      clearDesktopGrant(localStorage,person,result.id)
    }catch(error){archiveNote='；存档清理未完全成功（'+String((error as Error)?.message||error)+'），本体与入口已删'}
    return {id:result.id,title:result.title||'',entrancesRemoved,archiveNote}
  })
}
// 相册/聊天图 -> data URL。桌面配置里图片上限约 200 万字符，
// 大图先缩到长边 1280 的 JPEG 再存；缩完仍超限如实报错不硬塞。
export async function imageBlobToDataUrl(blob:Blob):Promise<string>{
  const read=(value:Blob)=>new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(String(reader.result||''))
    reader.onerror=()=>reject(Error('图片读取失败'))
    reader.readAsDataURL(value)
  })
  const direct=await read(blob)
  if(direct.length<=2_000_000)return direct
  const url=URL.createObjectURL(blob)
  try{
    const img=await new Promise<HTMLImageElement>((resolve,reject)=>{
      const image=new Image()
      image.onload=()=>resolve(image)
      image.onerror=()=>reject(Error('图片太大且无法缩小，未改动桌面'))
      image.src=url
    })
    const scale=Math.min(1,1280/Math.max(img.naturalWidth,img.naturalHeight,1))
    const canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale))
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale))
    const ctx=canvas.getContext('2d')
    if(!ctx)throw Error('图片太大且无法缩小，未改动桌面')
    ctx.drawImage(img,0,0,canvas.width,canvas.height)
    const shrunk=canvas.toDataURL('image/jpeg',0.85)
    if(shrunk.length>2_000_000)throw Error('图片太大（缩小后仍超过桌面图片上限），请换一张小一点的或用 https 链接，未改动桌面')
    return shrunk
  }finally{URL.revokeObjectURL(url)}
}
export type DesktopImageRef={albumId?:string;messageId?:string;conversationId?:string;attachmentIndex?:number;assetId?:string;latest?:boolean}
// imageRef 解析：albumId 只查自己相册（隔离）；聊天图（messageId/
// assetId/latest）由 App 注入 chatResolve（只在自己私聊+群聊里找，
// 另一位私聊图拿不到）。拿不到返回 null，上层如实报错。
export async function resolveMiniPhoneImageRef(person:string,ref:DesktopImageRef,
  chatResolve?:(ref:DesktopImageRef)=>Promise<Blob|null>):Promise<string|null>{
  if(ref.albumId){
    const row=(await listAlbum(person)).find(item=>item.id===ref.albumId&&!item.deletedAt)
    if(!row)return null
    const blob=await albumAsset(row)
    return blob?imageBlobToDataUrl(blob):null
  }
  if(!chatResolve)return null
  const blob=await chatResolve(ref)
  return blob?imageBlobToDataUrl(blob):null
}
export function runMiniPhoneDesktopTool(assistants:DesktopAssistant[],person:string,args:Record<string,unknown>,
  chatResolve?:(ref:DesktopImageRef)=>Promise<Blob|null>){
  // P0-3：重启后头几秒助手用桌面工具同理——未预热读到的是空房间，
  // 在空房间上操作再写回会覆盖真房间；明确报错稍后重试。
  if(!idbStateWarmed()){void warmupIdbState().catch(()=>{});throw Error('小手机数据正在加载，稍后再试，以免覆盖已有房间')}
  return serializePhoneWrite(async()=>{
  const resolved=JSON.parse(JSON.stringify(args)) as Record<string,unknown>
  await resolveImageRefsInArgs(resolved,ref=>resolveMiniPhoneImageRef(person,ref as DesktopImageRef,chatResolve))
  const widgets=readPhoneLayout(person).filter(row=>!row.hidden&&row.type==='custom')
    .map(row=>({id:row.id,title:titleOf(row),emoji:typeof row.state.emoji==='string'?row.state.emoji:undefined,image:typeof row.state.image==='string'?row.state.image:undefined}))
  const {state,result,changed}=applyMiniPhoneOperation(readMiniPhoneState(assistants),person,resolved,{widgets})
  if(changed)await saveMiniPhoneState(state)
  return result
  })
}
function themedWidgetIcon(title:string){
  if(/日历|日期|节日/.test(title))return IconCalendar
  if(/天气|温度/.test(title))return IconSun
  if(/闹钟|计时|提醒/.test(title))return IconClock
  if(/相册|照片/.test(title))return IconPhoto
  if(/电台|音乐|歌单/.test(title))return IconMusic
  if(/笔记|便签|日记|阅读/.test(title))return IconBook
  if(/收藏|心情/.test(title))return IconHeart
  if(/文件|清单/.test(title))return IconFolder
  return IconGamepad
}
export function PhoneDesktop({assistants,selected,open,onSelect,onEvent,detailIcons=false,sugarOwner,onSwitchInfo,onOpenCandyChat,candyMessageExists,userName,fishConversations={},fishActiveIds={},onOpenFishChat,fishMessageExists,onGameReply}:{
  assistants:DesktopAssistant[];selected:OpenPhoneApp|null;open:(app:PhoneBuiltin,owner?:string)=>void;onSelect:(app:OpenPhoneApp|null)=>void;onEvent?:WidgetBridge;detailIcons?:boolean;sugarOwner?:string;onSwitchInfo?:(info:PhoneSwitchInfo|null)=>void;onOpenCandyChat?:(target:CandyChatTarget)=>void;candyMessageExists?:(target:CandyChatTarget)=>boolean;userName?:string;fishConversations?:Record<string,FishConversation[]>;fishActiveIds?:Record<string,string>;onOpenFishChat?:(chat:FishChat)=>void;fishMessageExists?:(chat:FishChat)=>boolean;onGameReply?:GameReply
}){
  const [,refresh]=useState(0)
  const [error,setError]=useFailureNotice('小手机')
  const [choice,setChoice]=useState<{key:string;actor:string}|null>(null)
  const [mini,setMini]=useState<MiniPhoneState>(()=>readMiniPhoneState(assistants))
  // 默认进公共页：每次挂载（进小手机）落公共页，不停在上次的私人房间；
  // 预热完成前读到的可能是空状态，等预热成功再校正；用户已手动切过
  // 空间则不抢。打开着应用（selected）时不打断。
  const manualSpaceRef=useRef(false)
  const defaultResetRef=useRef(false)
  const selectedRef=useRef(selected);selectedRef.current=selected
  function resetToPublic(){
    if(defaultResetRef.current||manualSpaceRef.current||selectedRef.current)return
    if(!idbStateWarmed())return
    defaultResetRef.current=true
    const state=readMiniPhoneState(assistants)
    // 只改本次显示不写盘：持久化的上次空间保留，下次进仍默认公共页，
    // 也避免与预热/迁移写竞态覆盖房间。
    if(state.activeSpaceId!=='public'&&!state.broken)setMini(enterSpace(state,'public'))
  }
  const assistantsKey=assistants.map(row=>row.id).join('|')
  useEffect(()=>{
    const update=()=>{refresh(n=>n+1);const state=readMiniPhoneState(assistants)
      // 预热完成回调的 update 可能晚于 resetToPublic，读到的持久化空间
      // 会把默认公共页盖回上次房间；未手动切过且没开应用时保持公共页。
      setMini(defaultResetRef.current&&!manualSpaceRef.current&&!selectedRef.current&&state.activeSpaceId!=='public'&&!state.broken?enterSpace(state,'public'):state)}
    window.addEventListener(PHONE_LAYOUT_UPDATED,update)
    window.addEventListener(MINI_PHONE_UPDATED,update)
    window.addEventListener(HOME_LIFE_UPDATED,update)
    window.addEventListener('storage',update)
    const writeError=(event:Event)=>{setError(String((event as CustomEvent).detail||'桌面保存失败'));update()}
    window.addEventListener('qijian:mini-phone-error',writeError)
    // IndexedDB 预热完成后状态才同步可读，补一次刷新避免首屏停在默认空间。
    // R1/R10：预热失败不永久静默只读——明示原因并定时重试，恢复后
    // 自动重读真房间、清掉提示。
    let retryTimer:ReturnType<typeof setTimeout>|undefined
    let disposed=false
    const attemptWarmup=()=>{
      void warmupIdbState().then(status=>{
        if(disposed)return
        update()
        if(status.ok){resetToPublic();setError(prev=>prev.startsWith('小手机数据加载失败')?'':prev);return}
        setError('小手机数据加载失败，房间暂时只读以免覆盖已有内容，正在自动重试：'+(status.error||'原因不明'))
        retryTimer=setTimeout(attemptWarmup,5000)
      }).catch(()=>{if(!disposed)retryTimer=setTimeout(attemptWarmup,5000)})
    }
    attemptWarmup();resetToPublic()
    return()=>{disposed=true;if(retryTimer)clearTimeout(retryTimer)
      window.removeEventListener(PHONE_LAYOUT_UPDATED,update)
      window.removeEventListener(MINI_PHONE_UPDATED,update);window.removeEventListener(HOME_LIFE_UPDATED,update);window.removeEventListener('storage',update);window.removeEventListener('qijian:mini-phone-error',writeError)}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[assistantsKey])
  const apps=listDesktopApps(assistants)
  const [sugarSection,setSugarSection]=useState<'mine'|'assistant'>('mine')
  useEffect(()=>{if(selected?.builtin!=='sugar-jar')setSugarSection('mine')},[selected?.builtin])
  const available=assistants.map(row=>row.id)
  const names=new Map(assistants.map(row=>[row.id,row.name]))
  const active=selected&&apps.find(row=>row.owner===selected.owner&&row.id===selected.id)
  const players=active?desktopPlayers(localStorage,active.owner,active.id,available):[]
  const actor=active&&(choice?.key===active.key&&players.includes(choice.actor)?choice.actor:active.owner)
  const space=mini.spaces[mini.activeSpaceId]
  // 顶栏切换信息上报：主页（公共/房间）报当前助手，共享组件报当前
  // 玩家；内置应用由 AppLayout 按 phoneApp.owner 处理，这里报 null。
  const switchInfo:PhoneSwitchInfo|null=selected
    ?(!selected.builtin&&active&&players.length>1&&actor?{owner:actor,mode:'actor',inRoom:true}:null)
    :{owner:space.id==='public'?(sugarOwner||assistants[0]?.id||''):space.assistantId,mode:'space',inRoom:space.id!=='public'}
  const switchInfoKey=switchInfo?switchInfo.mode+':'+switchInfo.owner+':'+switchInfo.inRoom:''
  useEffect(()=>{onSwitchInfo?.(switchInfoKey?switchInfo:null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[switchInfoKey])
  useEffect(()=>{
    const onSpace=(event:Event)=>{
      const target=(event as CustomEvent).detail as string
      const row=Object.values(readMiniPhoneState(assistants).spaces).find(item=>item.assistantId===target)
      if(row)switchSpace(row.id as SpaceId)
    }
    const onActor=(event:Event)=>{
      const target=(event as CustomEvent).detail as string
      if(active&&players.includes(target))setChoice({key:active.key,actor:target})
    }
    window.addEventListener('qijian:phone-switch-space',onSpace)
    window.addEventListener('qijian:phone-switch-actor',onActor)
    return()=>{window.removeEventListener('qijian:phone-switch-space',onSpace);window.removeEventListener('qijian:phone-switch-actor',onActor)}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[active?.key,players.join('|'),assistantsKey])
  const owner=space.id==='public'?'':space.assistantId
  const ownApps=owner?apps.filter(app=>app.owner===owner):[]
  const findItem=(list:MiniPhoneItem[],id:string):MiniPhoneItem|undefined=>{
    for(const item of list){
      if(item.id===id)return item
      if(item.type==='folder'){const found=findItem(item.props.children||[],id);if(found)return found}
    }
    return undefined
  }
  const openFolder=mini.openFolderId?findItem(space.items,mini.openFolderId):undefined
  const scrollTops=useRef<Record<string,number>>({})
  const launcherScroll=useRef<HTMLDivElement>(null)
  // 索引签 portal 到外壳 .qj-preview：top 按整屏计且压过快捷栏把手可点；
  // 助手主题变量不在外壳层，挂载/切空间时把计算值抄到签上保持吸色一致。
  const rootRef=useRef<HTMLDivElement>(null)
  const [tabHost,setTabHost]=useState<{host:HTMLElement;vars:CSSProperties}|null>(null)
  useLayoutEffect(()=>{
    const root=rootRef.current,host=root?.closest<HTMLElement>('.qj-preview')
    if(!root||!host)return
    const cs=getComputedStyle(root),vars:Record<string,string>={}
    for(const name of ['--bg-page','--bg-surface','--text-primary','--text-secondary','--accent-color','--border-width']){
      const value=cs.getPropertyValue(name).trim()
      if(value)vars[name]=value
    }
    setTabHost({host,vars:vars as CSSProperties})
  },[mini.activeSpaceId])
  useLayoutEffect(()=>{
    if(launcherScroll.current)launcherScroll.current.scrollTop=scrollTops.current[mini.activeSpaceId]||0
  },[mini.activeSpaceId,selected])
  function persistMini(next:MiniPhoneState){
    setMini(next);void saveMiniPhoneState(next).catch(error=>{setError(String(error?.message||error));setMini(readMiniPhoneState(assistants))})
  }
  function switchSpace(spaceId:SpaceId){
    manualSpaceRef.current=true
    if(launcherScroll.current)scrollTops.current[mini.activeSpaceId]=launcherScroll.current.scrollTop
    onSelect(null);setChoice(null)
    const next=enterSpace(readMiniPhoneState(assistants),spaceId)
    persistMini(next)
  }
  function setOpenFolder(id:string|null){
    const next={...readMiniPhoneState(assistants),openFolderId:id}
    persistMini(next)
  }
  const containingFolder=(list:MiniPhoneItem[],id:string,parent:string|null=null):string|null|undefined=>{
    for(const item of list){
      if(item.id===id)return parent
      if(item.type==='folder'){
        const found=containingFolder(item.props.children||[],id,item.id)
        if(found!==undefined)return found
      }
    }
  }
  const closeFolder=()=>setOpenFolder(openFolder?containingFolder(space.items,openFolder.id)??null:null)
  useEffect(()=>{
    if(!openFolder||selected)return
    return pushBackHandler(()=>{closeFolder();return true})
  },[openFolder?.id,selected,space,assistantsKey])
  async function toggleAudience(app:DesktopApp,shared:boolean){
    if(shared&&!await confirmDialog({title:'让两位助手一起玩？',message:'五子棋继续共用棋局；自定义应用使用独立的共享进度，不读取或复制私人存档、聊天、记忆或相册。取消共享可回到原私人进度。',confirmLabel:'允许一起玩'}))return
    try{
      saveDesktopPlayers(localStorage,app.owner,app.id,available,shared)
      refresh(n=>n+1);setError('')
    }catch{setError('没有保存应用的共享设置')}
  }
  const bridge:WidgetBridge|undefined=onEvent&&active&&actor?(async(event,signal)=>{
    if(event.person!==active.owner||event.widgetId!==active.id)return null
    const allowed=()=>desktopPlayers(localStorage,active.owner,active.id,available).includes(actor)
    if(!allowed())return null
    const result=await onEvent({...event,actor},signal)
    return allowed()?result:null
  }):undefined
  // ── 私人空间画布渲染器（209）：只按 IDB 配置 JSON 渲染积木，
  // 图标/组件/文案/排版全部来自 items[].props，前端不写死内容。
  const openAppItem=(refId:string,title:string)=>{
    const app=ownApps.find(row=>row.id===refId)
    if(!app){setError('这个应用已不可用');return}
    setChoice(null);setOpenFolder(null)
    onSelect({owner:app.owner,id:app.id,title:app.title||title})
  }
  const runIconAction=(item:MiniPhoneItem)=>{
    const action=item.props.action||{kind:'none',target:''}
    if(action.kind==='builtin'){
      if(action.target==='sugar-jar'){onSelect({owner,id:'sugar-jar',title:item.props.label||'糖罐',builtin:'sugar-jar'});return}
      if(action.target==='study'){onSelect({owner,id:'study',title:item.props.label||'书房',builtin:'study'});return}
      if(action.target==='coread'){onSelect({owner,id:'coread',title:item.props.label||'共读小屋',builtin:'coread'});return}
      if(action.target==='candy'){onSelect({owner,id:'candy',title:item.props.label||'糖果柜',builtin:'candy'});return}
      if(action.target==='fridge'){onSelect({owner:'',id:'fridge',title:item.props.label||'冰箱贴',builtin:'fridge'});return}
      if(action.target==='post'){onSelect({owner:'',id:'post',title:item.props.label||'栖间邮局',builtin:'post'});return}
      if(action.target==='cabinet'){onSelect({owner:'',id:'cabinet',title:item.props.label||'收藏柜',builtin:'cabinet'});return}
      open(action.target as PhoneBuiltin,owner);return
    }
    if(action.kind==='app'){openAppItem(action.target,item.props.label);return}
    if(action.kind==='url'){openInAppBrowser(action.target,item.props.label||undefined)}
  }
  const renderItem=(item:MiniPhoneItem):ReactNode=>{
    const p=item.props
    const span='mini-item mini-item-'+item.size
    if(item.type==='icon'){
      return <button type="button" key={item.id} className={span+' mini-item-icon'} data-mini-item={item.id}
        aria-label={p.label||'图标'} title={p.label||undefined} onClick={()=>runIconAction(item)}>
        {p.image?<img src={p.image} alt=""/>:<span aria-hidden="true">{p.emoji||[...(p.label||'✦')][0]}</span>}
        {p.label&&<small>{p.label}</small>}
      </button>
    }
    if(item.type==='folder'){
      return <button type="button" key={item.id} className={span+' mini-item-folder'} data-mini-item={item.id}
        aria-label={'文件夹 '+p.label} title={p.label||undefined} onClick={()=>setOpenFolder(item.id)}>
        {p.image?<img src={p.image} alt=""/>:<span aria-hidden="true">{p.emoji||'🗂'}</span>}
        <small>{p.label}</small>
      </button>
    }
    if(item.type==='note'){
      return <article key={item.id} className={span+' mini-item-note mini-note-'+(p.paper||'plain')} data-mini-item={item.id}
        style={p.bg?{background:p.bg}:undefined}>
        {p.emoji&&<span aria-hidden="true">{p.emoji}</span>}
        {p.title&&<strong>{p.title}</strong>}{p.text&&<p>{p.text}</p>}
      </article>
    }
    if(item.type==='photo'){
      return <figure key={item.id} className={span+' mini-item-photo'} data-mini-item={item.id}>
        <img src={p.image} alt={p.caption||''}/>
        {p.caption&&<figcaption>{p.caption}</figcaption>}
      </figure>
    }
    // widget
    if(p.variant==='app'){
      const app=ownApps.find(row=>row.id===p.refId)
      const title=app?.title||p.title||'应用'
      const AppIcon=detailIcons?themedWidgetIcon(title):IconGamepad
      const shared=app?desktopPlayers(localStorage,app.owner,app.id,available).length>1:false
      return <button type="button" key={item.id} className={span+' mini-item-icon'} data-mini-item={item.id}
        aria-label={title} title={title} onClick={()=>openAppItem(p.refId,p.title)}>
        {p.image?<img src={p.image} alt=""/>
          :p.emoji?<span aria-hidden="true">{p.emoji}</span>
          :detailIcons?<span className="phone-enamel-icon" aria-hidden="true"><AppIcon size={24}/></span>:<AppIcon size={24}/>}
        <small>{title}</small>
        {shared&&<small className="phone-app-owner">一起玩</small>}
      </button>
    }
    if(p.variant==='candy'){
      // 糖果柜桌面组件：同步显示自己柜/罐/糖数，默认不露背面感想与原文。
      return <div key={item.id} className={span} data-mini-item={item.id}>
        <CandyCabinetWidget owner={owner} ownerName={names.get(owner)||''}
          onOpen={()=>onSelect({owner,id:'candy',title:p.title||'糖果柜',builtin:'candy'})}/>
      </div>
    }
    if(p.variant==='countdown'){
      const days=p.targetDate?Math.ceil((Date.parse(p.targetDate)-Date.now())/86400000):NaN
      return <article key={item.id} className={span+' mini-item-widget'} data-mini-item={item.id}
        style={p.bg?{background:p.bg}:undefined}>
        {p.emoji&&<span aria-hidden="true">{p.emoji}</span>}
        {p.title&&<strong>{p.title}</strong>}
        <p className="mini-countdown">{Number.isFinite(days)?(days>0?days+' 天':days===0?'就是今天':Math.abs(days)+' 天前'):(p.text||'')}</p>
        {p.text&&Number.isFinite(days)&&<p>{p.text}</p>}
      </article>
    }
    if(p.variant==='code'){
      return <article key={item.id} className={span+' mini-item-widget mini-item-code'} data-mini-item={item.id}
        style={p.bg?{background:p.bg}:undefined}>
        {p.title&&<strong>{p.title}</strong>}
        <pre>{p.code||p.text}</pre>
      </article>
    }
    return <article key={item.id} className={span+' mini-item-widget'} data-mini-item={item.id}
      style={p.bg?{background:p.bg}:undefined}>
      {p.emoji&&<span aria-hidden="true">{p.emoji}</span>}
      {p.title&&<strong>{p.title}</strong>}{p.text&&<p>{p.text}</p>}
    </article>
  }
  const folderChildren=openFolder?.props.children||[]
  // 图片壁纸提取主色供索引签吸色（同源/data URL 可读像素；跨域失败保留已存色）。
  const extractedFor=useRef('')
  useEffect(()=>{
    if(space.id==='public'||space.wallpaper.mode!=='image'||!space.wallpaper.image)return
    const key=space.id+':'+space.wallpaper.image.slice(0,120)
    if(extractedFor.current===key)return
    extractedFor.current=key
    const img=new Image()
    img.crossOrigin='anonymous'
    img.onload=()=>{
      try{
        const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16
        const ctx=canvas.getContext('2d');if(!ctx)return
        ctx.drawImage(img,0,0,16,16)
        const data=ctx.getImageData(0,0,16,16).data
        let r=0,g=0,b=0,n=0
        for(let i=0;i<data.length;i+=4){r+=data[i];g+=data[i+1];b+=data[i+2];n++}
        const hex='#'+[r/n,g/n,b/n].map(v=>Math.round(v).toString(16).padStart(2,'0')).join('')
        if(hex!==space.themeBgColor){
          const next=JSON.parse(JSON.stringify(readMiniPhoneState(assistants))) as MiniPhoneState
          if(next.spaces[space.id].assistantId!==space.assistantId||next.spaces[space.id].wallpaper.image!==space.wallpaper.image)return
          next.spaces[space.id].themeBgColor=hex
          next.spaces[space.id].wallpaper={...next.spaces[space.id].wallpaper}
          persistMini(next)
        }
      }catch{/* 跨域图片读不到像素，保留配置里的 themeBgColor */}
    }
    img.src=space.wallpaper.image
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[space.id,space.wallpaper.mode,space.wallpaper.image])
  const wallpaperBackground=space.wallpaper.mode==='gradient'
    ?`linear-gradient(${space.wallpaper.gradient.angle}deg, ${space.wallpaper.gradient.from}, ${space.wallpaper.gradient.to})`
    :space.wallpaper.mode==='image'?`center / cover no-repeat url("${space.wallpaper.image.replace(/"/g,'%22')}")`
    :space.wallpaper.color
  // 打开内置应用（书房/共读/糖罐）时不用房间壁纸字色：夜白下房间浅色字
  // 压在黑底上几乎看不见，应用页跟主题走；房间画布本身仍吸色。
  const builtinOpen=!!selected?.builtin
  const canvasStyle:CSSProperties=space.id==='public'?{}:{
    background:wallpaperBackground,
    color:builtinOpen?undefined:space.themeTextColor||undefined,
    ['--mini-space-bg' as string]:space.themeBgColor,
    ['--text-primary' as string]:builtinOpen?undefined:space.themeTextColor||undefined,
    ['--text-secondary' as string]:builtinOpen?undefined:space.themeTextColor||undefined,
    ['--muted' as string]:builtinOpen?undefined:space.themeTextColor||undefined,
  }
  // 公共页糖罐入口：注入 PhoneCalendar 的 .mini-public-apps 网格，与小游戏同排 1x1。
  const publicSugar=sugarOwner?<button type="button" className="mini-public-sugar mini-public-app" aria-label="糖罐"
    onClick={()=>onSelect({owner:sugarOwner,id:'sugar-jar',title:'糖罐',builtin:'sugar-jar'})}>
    <span className="mini-public-app-icon" aria-hidden="true"><PhoneObjectIcon kind="sugar">{detailIcons?<span className="phone-enamel-icon"><IconArchive size={22}/></span>:<IconArchive size={22}/>}</PhoneObjectIcon></span>
    <span className="mini-public-app-name">糖罐</span>
  </button>:undefined
  // 中转账本在公共页底栏末位，点开才查，两位助手共用。
  // 共读小屋是三人共同空间，入口放公共客厅与糖罐/余额同排 1×1。
  const publicCoread=<button type="button" className="mini-public-coread mini-public-app" aria-label="共读小屋"
    onClick={()=>onSelect({owner:'',id:'coread',title:'共读小屋',builtin:'coread'})}>
    <span className="mini-public-app-icon" aria-hidden="true"><PhoneObjectIcon kind="coread">{detailIcons?<span className="phone-enamel-icon"><IconBook size={22}/></span>:<IconBook size={22}/>}</PhoneObjectIcon></span>
    <span className="mini-public-app-name">共读小屋</span>
  </button>
  // 公共页入口按顶栏当前助手（sugarOwner=person）打开，切换在标题后
  // 顶栏，页内不摆两个名字。网格：糖罐/共读/夜梦；底栏四项见 publicDock。
  const publicAppButton=([id,label,Icon]:typeof publicAppsList[number])=><button type="button" key={id} className="mini-public-app" aria-label={label}
    onClick={()=>open(id,sugarOwner)}>
    <span className="mini-public-app-icon" aria-hidden="true"><PhoneObjectIcon kind="dream">{detailIcons?<span className="phone-enamel-icon"><Icon size={22}/></span>:<Icon size={22}/>}</PhoneObjectIcon></span>
    <span className="mini-public-app-name">{label}</span>
  </button>
  const publicGames=<button type="button" className="mini-public-app" aria-label="游戏屋" onClick={()=>onSelect({owner:'',id:'game-house',title:'游戏屋',builtin:'game-house'})}>
    <span className="mini-public-app-icon" aria-hidden="true"><PhoneObjectIcon kind="game-house"><IconGamepad size={22}/></PhoneObjectIcon></span><span className="mini-public-app-name">游戏屋</span></button>
  const sharedApps=apps.filter(app=>desktopPlayers(localStorage,app.owner,app.id,available).length>1)
  // 公共页第二行：栖间邮局、收藏柜，第三位空着不摆占位（共享应用
  // 在其后）。邮局有信到日子图标亮小圆点，不弹窗不催已读。
  const postDot=(()=>{try{const {state,broken}=normalizeHomeLifeState(readHeavyLocal(HOME_LIFE_KEY))
    return broken?0:postDotCount(state,'user')}catch{return 0}})()
  const publicPost=<button type="button" className="mini-public-app" aria-label="栖间邮局"
    onClick={()=>onSelect({owner:'',id:'post',title:'栖间邮局',builtin:'post'})}>
    <span className="mini-public-app-icon" aria-hidden="true"><PhoneObjectIcon kind="post"><IconMail size={22}/></PhoneObjectIcon></span>
    {postDot>0&&<i className="qj-post-dot" aria-label="有信到了"/>}
    <span className="mini-public-app-name">栖间邮局</span></button>
  const publicCabinet=<button type="button" className="mini-public-app" aria-label="收藏柜"
    onClick={()=>onSelect({owner:'',id:'cabinet',title:'收藏柜',builtin:'cabinet'})}>
    <span className="mini-public-app-icon" aria-hidden="true"><PhoneObjectIcon kind="cabinet"><IconArchive size={22}/></PhoneObjectIcon></span>
    <span className="mini-public-app-name">收藏柜</span></button>
  const publicApps=<>{publicSugar}{publicCoread}{publicAppButton(publicDreamApp)}{publicGames}{publicPost}{publicCabinet}{sharedApps.length>0&&<span aria-hidden="true"/>}{sharedApps.map(app=><button type="button" key={app.key} className="mini-public-app" aria-label={app.title+'（'+app.ownerName+'共享）'}
    onClick={()=>{setChoice(null);onSelect({owner:app.owner,id:app.id,title:app.title})}}>
    <span className="mini-public-app-icon" aria-hidden="true"><IconGamepad size={22}/></span><span className="mini-public-app-name">{app.title}</span><small className="phone-app-owner">{app.ownerName}共享</small>
  </button>)}</>
  // 公共页最下面纯图标底栏（同助手页底栏样式）：聊天/电话/记忆回廊/中转账本。
  const publicDock=<nav className="phone-launcher-dock" aria-label="公共页固定应用" style={{gridTemplateColumns:'repeat(4,minmax(0,1fr))'} }>
    {publicRowApps.map(([id,label,Icon])=><button type="button" key={id} className="phone-app-icon" aria-label={label} title={label} onClick={()=>open(id,sugarOwner)}><PhoneObjectIcon kind={id}><Icon size={24}/></PhoneObjectIcon></button>)}
    <RelayBalanceWidget dock assistants={assistants} conversationsByAssistant={fishConversations||{}}/>
  </nav>
  const spaceTabs=<nav className="mini-space-tabs" aria-label="小手机空间"
    data-folder-open={openFolder&&!selected||undefined}
    data-app-open={selected?true:undefined} style={tabHost?.vars}>
    {SPACE_IDS.map(id=>{
      const row=mini.spaces[id as SpaceId]
      const isActive=mini.activeSpaceId===id
      return <button type="button" key={id} className={'mini-space-tab'+(isActive?' is-active':'')}
        data-space-tab={id} aria-pressed={isActive}
        aria-label={id==='public'?'公共客厅':'私人房间 '+row.tabLabel}
        style={{...(row.themeBgColor?{['--mini-tab-bg' as string]:row.themeBgColor}:{}),
          ...(row.themeTextColor?{color:row.themeTextColor}:{})} as CSSProperties}
        onClick={()=>switchSpace(id as SpaceId)}>
        <i className="mini-space-tab-dot" data-dot={id} aria-hidden="true"/>
        {row.hasUnreadUpdate&&!isActive&&<i className="mini-space-dot" aria-label="桌面有更新"/>}
      </button>
    })}
  </nav>
  return <div ref={rootRef} className="phone-space phone-launcher mini-phone">
    {mini.broken&&<p role="alert">小手机数据损坏：原文已保留在备份键，暂停改动桌面，不会用空房间覆盖。</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="mini-phone-stage">
      <div key={mini.activeSpaceId} className={'mini-space-canvas'+(selected?'':' phone-launcher-home')}
        data-space={mini.activeSpaceId}
        data-wallpaper-mode={space.id==='public'?undefined
          :space.wallpaper.mode==='color'&&space.wallpaper.color.toLowerCase()!==
            (space.id==='space_1'?'#f4ecdd':'#e6e9e2')?'color-custom':space.wallpaper.mode}
        style={canvasStyle}>
        {selected?.builtin==='sugar-jar'?<SugarJar key={selected.owner} section={sugarSection} onSectionChange={setSugarSection} owner={selected.owner} assistants={assistants} onOpenChat={onOpenCandyChat} messageExists={candyMessageExists} userName={userName}/>
        : selected?.builtin==='study'?<StudyRoom key={selected.owner} owner={selected.owner} assistants={assistants} userName={userName}/>
        : selected?.builtin==='coread'?<CoreadRoom assistants={assistants} userName={userName}/>
        : selected?.builtin==='game-house'?<GameHouse assistants={assistants} conversations={fishConversations} activeIds={fishActiveIds} onOpenChat={onOpenFishChat||(()=>{})} messageExists={fishMessageExists} onReply={onGameReply}/>
        : selected?.builtin==='candy'?<CandyCabinet key={selected.owner} owner={selected.owner} assistants={assistants} onOpenChat={onOpenCandyChat} messageExists={candyMessageExists} userName={userName}/>
        : selected?.builtin==='fridge'?<FridgeWall assistants={assistants} userName={userName||''} initialNoteId={selected.noteId}/>
        : selected?.builtin==='post'?<PostOffice assistants={assistants} userName={userName||''}/>
        : selected?.builtin==='cabinet'?<CollectionCabinet assistants={assistants} userName={userName||''}/>
        : selected ? active?<div className="phone-open-widget" key={active.key}>
          <div className="phone-widget-audience">
            <small>{players.length>1?names.get(actor||'')+'在玩（顶栏切换）':active.ownerName+'的应用'}</small>
            {(players.length>1||available.length===2)&&<button type="button" className="qj-action" onClick={()=>void toggleAudience(active,players.length===1)}>
              {players.length>1?'取消共享':'允许一起玩'}
            </button>}
          </div>
          {widget(active.owner,active.item,bridge,players.length>1,actor||active.owner)}
        </div>:<p role="status">这个互动组件已不可用。</p>
        : space.id==='public' ? <>
          <div ref={launcherScroll} className="phone-launcher-scroll mini-space-scroll"
            onScroll={event=>{scrollTops.current[mini.activeSpaceId]=event.currentTarget.scrollTop}}>
            <PublicHomeTop assistants={assistants} userName={userName||''} publicApps={publicApps}
              onOpenFridge={noteId=>onSelect({owner:'',id:'fridge',title:'冰箱贴',builtin:'fridge',noteId})}/>
          </div>
          {publicDock}
        </> : <>
          <div ref={launcherScroll} className="phone-launcher-scroll mini-space-scroll"
            onScroll={event=>{scrollTops.current[mini.activeSpaceId]=event.currentTarget.scrollTop}}>
            {(space.wallpaper.text||space.wallpaper.note)&&<div className="mini-space-wallpaper" aria-hidden="true">
              {space.wallpaper.text&&<span>{space.wallpaper.text}</span>}
              {space.wallpaper.note&&<small>{space.wallpaper.note}</small>}
            </div>}
            <div className="mini-canvas-grid" aria-label="私人桌面">{space.items.map(renderItem)}</div>
            {!space.items.length&&<p className="mini-space-empty">这间房还空着，等他自己布置。</p>}
          </div>
          <nav className="phone-launcher-dock" aria-label="小手机固定应用">
            {dockApps.map(([id,label,Icon])=><button type="button" key={id} className="phone-app-icon" aria-label={label} title={label} onClick={()=>open(id,owner)}><PhoneObjectIcon kind={id}><Icon size={24}/></PhoneObjectIcon></button>)}
            <button type="button" className="phone-app-icon" data-icon-action aria-label="糖果柜" title="糖果柜"
              onClick={()=>onSelect({owner,id:'candy',title:'糖果柜',builtin:'candy'})}><PhoneObjectIcon kind="candy"><IconHeart size={24}/></PhoneObjectIcon></button>
            <button type="button" className="phone-app-icon" data-icon-action aria-label="书房" title="书房"
              onClick={()=>onSelect({owner,id:'study',title:'书房',builtin:'study'})}><PhoneObjectIcon kind="study"><IconBook size={24}/></PhoneObjectIcon></button>
          </nav>
        </>}
        {openFolder&&!selected&&<div className="mini-folder-overlay" role="dialog" aria-label={'文件夹 '+openFolder.props.label}
          onClick={event=>{if(event.target===event.currentTarget)closeFolder()}}>
          <div className="mini-folder-panel">
            <header><strong>{openFolder.props.emoji?openFolder.props.emoji+' ':''}{openFolder.props.label}</strong>
              <button type="button" className="qj-action" aria-label="关闭文件夹" onClick={closeFolder}>关闭</button></header>
            {folderChildren.length?<div className="mini-canvas-grid mini-folder-grid">
              {folderChildren.map(renderItem)}
            </div>:<p>文件夹是空的。</p>}
          </div>
        </div>}
      </div>
    </div>
    {tabHost?createPortal(spaceTabs,tabHost.host):spaceTabs}
  </div>
}
