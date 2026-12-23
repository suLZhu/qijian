import { useEffect, useRef, useState } from 'react'
import { EMOTION_UPDATED, readLatestEmotionEntry } from './emotionStore.mjs'
import {IconMoodQuiet,IconMoodBright,IconMoodWarm,IconMoodSly,IconMoodTucked,IconMoodTired,IconMoodSharp,IconMoodThinking} from './icons'
import {EMOTION_FACES,decayedEmotion,type EmotionState} from './emotionState.mjs'
import {LIFE_EVENT,readLife} from './autonomyLife.mjs'
import {PULSE_EVENT,readPulse} from './autonomyPulse.mjs'

const POSE_ICONS={quiet:IconMoodQuiet,bright:IconMoodBright,warm:IconMoodWarm,sly:IconMoodSly,tucked:IconMoodTucked,tired:IconMoodTired,sharp:IconMoodSharp,thinking:IconMoodThinking}
const MOOD_POSE:Record<string,keyof typeof POSE_ICONS>={
  悸动:'warm',渴慕:'warm',偏爱:'warm',思念:'warm',沉溺:'tucked',
  撩拨:'sly',戏谑:'sly',坏笑:'sly',雀跃:'bright',委屈:'tucked',害羞:'tucked',
  妒意:'sharp',嗔怒:'sharp',无奈:'tired',困倦:'tired',疑惑:'thinking',平淡:'quiet',
}
// 215 状态小卡下半：只展示有波动的四维（牵挂/醋意/控制欲来自 autonomyLife，探索欲取 pulse）。
const LIFE_DRIVES=[
 {key:'care',label:'牵挂',desc:['安安静静的','偶尔想起你','想知道你忙完了没有','惦记着，想找你说话','牵挂得很，想现在就见到你']},
 {key:'jealousy',label:'醋意',desc:['一点醋意都没有','有一点点','刷别的比陪他久，有一点','吃醋了，想把你抢回来','醋意上头，要哄']},
 {key:'control',label:'控制欲',desc:['完全放任你','晚安查岗时才会冒头','想管管你的作息','想锁你应用了','执法欲很强，别惹他']},
 {key:'curiosity',label:'探索欲',desc:['只想待在栖间','有点想出去看看','想去论坛逛逛','想去发个帖试试','探索欲爆棚，拦不住']},
] as const
// value>0 必有至少 1 点、desc 至少进「有一点」档，不出现 0 点配「没有」。
const dots=(v:number)=>v<=0?0:Math.min(5,Math.ceil(v/20))
const driveDesc=(d:{desc:readonly string[];value:number})=>d.desc[Math.min(4,dots(d.value))]
function ChatMoodGlyph({emotion}:{emotion:string}){
  const Pose=POSE_ICONS[MOOD_POSE[emotion]]||POSE_ICONS.quiet
  return <Pose size={18} className="qj-chat-mood-glyph"/>
}
export function AssistantEmotionBadge({assistantId,fallback,variant}: {assistantId:string;fallback?:string;variant?:'compact'}) {
  const [entry,setEntry] = useState<{owner:string;state:EmotionState|null;at:number}|null>(null)
  const [cardOpen,setCardOpen] = useState(false)
  const [drives,setDrives] = useState<{key:string;label:string;desc:readonly string[];value:number}[]>([])
  const rootRef = useRef<HTMLDivElement|null>(null)
  const state=entry?.owner===assistantId?entry.state:null
  const at=entry?.owner===assistantId?entry.at:0
  useEffect(()=>{
    let active = true
    let sequence = 0
    function refresh() {
      const request = ++sequence
      void readLatestEmotionEntry(assistantId).then(value=>{
        if (active && sequence === request) setEntry({owner:assistantId,state:value?decayedEmotion(value.state,value.turnOrder):null,at:value?.turnOrder||0})
      }).catch(()=>{})
    }
    function changed(event: Event) {
      if ((event as CustomEvent).detail === assistantId) refresh()
    }
    window.addEventListener(EMOTION_UPDATED,changed)
    refresh()
    const decayTimer=setInterval(()=>{if(!document.hidden)refresh()},5*60*1000)
    const onVisible=()=>{if(!document.hidden)refresh()}
    document.addEventListener('visibilitychange',onVisible)
    return ()=>{
      active = false
      window.removeEventListener(EMOTION_UPDATED,changed)
      clearInterval(decayTimer)
      document.removeEventListener('visibilitychange',onVisible)
    }
  },[assistantId])
  useEffect(()=>{
    if(!cardOpen)return
    function refreshDrives(){
      const life=readLife(assistantId)
      const pulse=readPulse(assistantId)
      setDrives(LIFE_DRIVES.map(d=>({...d,value:Math.round(d.key==='curiosity'?pulse.drives.curiosity:life.drives[d.key])})).filter(d=>d.value>0))
    }
    refreshDrives()
    window.addEventListener(LIFE_EVENT,refreshDrives)
    window.addEventListener(PULSE_EVENT,refreshDrives)
    function outside(event:PointerEvent){
      if(rootRef.current&&!rootRef.current.contains(event.target as Node))setCardOpen(false)
    }
    document.addEventListener('pointerdown',outside)
    return ()=>{
      window.removeEventListener(LIFE_EVENT,refreshDrives)
      window.removeEventListener(PULSE_EVENT,refreshDrives)
      document.removeEventListener('pointerdown',outside)
    }
  },[cardOpen,assistantId])
  if(variant==='compact'){
    const text=state?.primaryEmotion||'安静'
    return <div className="qj-mood-anchor" ref={rootRef}>
      <button type="button" className="qj-emotion-status qj-chat-mood" data-emotion={text} data-quiet={!state||undefined}
        title={state?text:'安静'} aria-label={state?'当前心情：'+text:'当前心情：安静'} aria-expanded={cardOpen}
        onClick={event=>{event.stopPropagation();setCardOpen(open=>!open)}}>
        {state?<ChatMoodGlyph key={text} emotion={text}/>:<IconMoodQuiet size={18} className="qj-chat-mood-glyph qj-mood-quiet"/>}
      </button>
      {cardOpen&&<div className="qj-mood-card" role="status" onClick={event=>event.stopPropagation()}>
        <div className="qj-mood-card-head">
          {state?<ChatMoodGlyph emotion={text}/>:<IconMoodQuiet size={18} className="qj-chat-mood-glyph qj-mood-quiet"/>}
          <strong>{state?text:'等一缕新心情'}</strong>
          {state&&at>0&&<time>{new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})}</time>}
        </div>
        {state?.innerPhrase&&<div className="qj-mood-card-phrase">{state.innerPhrase}</div>}
        {drives.length>0&&<div className="qj-mood-card-drives">
          {drives.map(d=><div className="qj-mood-card-drive" key={d.key}>
            <span>{d.label} · {driveDesc(d)}</span>
            <span className="qj-mood-card-dots" aria-label={d.label+' '+dots(d.value)+'/5'}>{[1,2,3,4,5].map(i=><i key={i} data-on={i<=dots(d.value)||undefined}/>)}</span>
          </div>)}
        </div>}
      </div>}
    </div>
  }
  if (!state) return fallback?<small className="phone-emotion-empty">{fallback}</small>
    :<span className="qj-emotion-status" data-emotion="安静" role="status" title="安静" aria-label="安静"><IconMoodQuiet size={18} className="qj-mood-quiet"/></span>
  const text = state.primaryEmotion
  return <span className="qj-emotion-status" data-emotion={text} role="status" title={text} aria-label={text}>
    <span key={text} className="qj-emotion-face" aria-hidden="true">{EMOTION_FACES[text]||'🙂'}</span>
  </span>
}
