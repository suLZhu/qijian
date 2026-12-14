import { useEffect, useRef, useState } from 'react'
import { EMOTION_UPDATED, readLatestEmotionEntry } from './emotionStore.mjs'
import {EMOTION_FACES,decayedEmotion,type EmotionState} from './emotionState.mjs'

// Original miniature poses; only the chat header uses them.
const POSES:Record<string,{head:[number,number];stroke:string;mark?:string}>={
  quiet:{head:[9,4.7],stroke:'M9 8.3v4.2m0 0-3 3.2m3-3.2 3 3.2M9 8.3l-3 2m3-2 3 2'},
  bright:{head:[8,5.3],stroke:'M8.5 8.5 9 12m0 0-3.4 3.8m3.4-3.8 3.8 2.9M8.5 8.5 4 7m4.5 1.5L13 4',mark:'M13 1v1m3 .1-1 1'},
  warm:{head:[7.8,4.9],stroke:'M8 8.5 9 12.5m0 0-2.4 3m2.4-3 3.1 3M8 8.5l4 .5m-4-.5L6.2 11',mark:'M13.5 6c-4-2.5-1.1-4.2 0-2.8 1.2-1.4 4 .3 0 2.8Z'},
  sly:{head:[8.6,5],stroke:'M8.8 8.2v4.3m0 0-2.3 3.2m2.3-3.2 3 3.2M8.8 8.2l-3.6 1.7m3.6-1.7 2.5 2.2 2.8-2.1',mark:'M13 3h2m-1-1v2'},
  tucked:{head:[8.4,5.7],stroke:'M8.6 9.1 6.2 12H4.5m4.1-2.9 2.8 2.2 2 3.2m-7.2-2.5h4.3m-5.6 3.6h9',mark:'M12.9 3.8h1.6m.8 1.8 1-.9'},
  tired:{head:[5.1,7.5],stroke:'M6.9 9.3 10 12h3.2l2.2 2.5m-5.4-2.5h-4m1.7 3.4h7.8',mark:'M11 3h3l-3 3h3'},
  sharp:{head:[9,5],stroke:'M9 8.3v4.2m0 0-3 3m3-3 3 3M9 8.3l-3.7 2.1m3.7-2.1 3.7 2.1',mark:'M2.5 3.5 4 5m10 0 1.5-1.5'},
  thinking:{head:[8,5],stroke:'M8.4 8.4V12m0 0-2.5 3.6M8.4 12l3.8 3.6m-3.8-7 2.5 2 1.3-3m-3.8 1-3 1.8',mark:'M13 3.5h.1m2.4-1.5h.1'},
}
const MOOD_POSE:Record<string,keyof typeof POSES>={
  悸动:'warm',渴慕:'warm',偏爱:'warm',思念:'warm',沉溺:'tucked',
  撩拨:'sly',戏谑:'sly',坏笑:'sly',雀跃:'bright',委屈:'tucked',害羞:'tucked',
  妒意:'sharp',嗔怒:'sharp',无奈:'tired',困倦:'tired',疑惑:'thinking',平淡:'quiet',
}
function ChatMoodGlyph({emotion}:{emotion:string}){
  const pose=POSES[MOOD_POSE[emotion]]||POSES.quiet
  return <svg className="qj-chat-mood-glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
    <circle cx={pose.head[0]} cy={pose.head[1]} r="1.7" fill="currentColor"/>
    <path d={pose.stroke} fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"/>
    {pose.mark&&<path d={pose.mark} fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>}
  </svg>
}
export function AssistantEmotionBadge({assistantId,fallback,variant}: {assistantId:string;fallback?:string;variant?:'chat'}) {
  const [entry,setEntry] = useState<{owner:string;state:EmotionState|null}|null>(null)
  const [labelVisible,setLabelVisible] = useState(false)
  const labelTimer = useRef<ReturnType<typeof setTimeout>|null>(null)
  const state=entry?.owner===assistantId?entry.state:null
  useEffect(()=>{
    let active = true
    let sequence = 0
    function refresh() {
      const request = ++sequence
      void readLatestEmotionEntry(assistantId).then(value=>{
        if (active && sequence === request) setEntry({owner:assistantId,state:value?decayedEmotion(value.state,value.turnOrder):null})
      }).catch(()=>{})
    }
    function changed(event: Event) {
      if ((event as CustomEvent).detail === assistantId) refresh()
    }
    window.addEventListener(EMOTION_UPDATED,changed)
    refresh()
    const decayTimer=setInterval(refresh,5*60*1000)
    return ()=>{
      active = false
      window.removeEventListener(EMOTION_UPDATED,changed)
      clearInterval(decayTimer)
      if (labelTimer.current) clearTimeout(labelTimer.current)
    }
  },[assistantId])
  if (!state) return fallback?<small className="phone-emotion-empty">{fallback}</small>:null
  const text = state.primaryEmotion
  function showLabel(event: React.MouseEvent|React.TouchEvent) {
    // A tap on the face only reveals the word; it must not trigger the
    // surrounding card or title actions.
    event.stopPropagation()
    setLabelVisible(true)
    if (labelTimer.current) clearTimeout(labelTimer.current)
    labelTimer.current = setTimeout(()=>setLabelVisible(false),2000)
  }
  if(variant==='chat')return <button type="button" className="qj-emotion-status qj-chat-mood" data-emotion={text}
    title={text} aria-label={'当前心情：'+text} onClick={showLabel}>
    <ChatMoodGlyph key={text} emotion={text}/>
    {labelVisible&&<span className="qj-chat-mood-hint" aria-hidden="true">{text}</span>}
  </button>
  return <span className="qj-emotion-status" data-emotion={text} role="status" title={text} aria-label={text}
    onClick={showLabel}>
    <span key={text} className="qj-emotion-face" aria-hidden="true">{EMOTION_FACES[text]||'🙂'}</span>
    {labelVisible&&<span className="qj-emotion-label" aria-hidden="true">{text}</span>}
  </span>
}
