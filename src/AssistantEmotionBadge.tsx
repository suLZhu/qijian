import { useEffect, useRef, useState } from 'react'
import { EMOTION_UPDATED, readLatestEmotionEntry } from './emotionStore.mjs'
import {IconMoodQuiet,IconMoodBright,IconMoodWarm,IconMoodSly,IconMoodTucked,IconMoodTired,IconMoodSharp,IconMoodThinking} from './icons'
import {EMOTION_FACES,decayedEmotion,type EmotionState} from './emotionState.mjs'

const POSE_ICONS={quiet:IconMoodQuiet,bright:IconMoodBright,warm:IconMoodWarm,sly:IconMoodSly,tucked:IconMoodTucked,tired:IconMoodTired,sharp:IconMoodSharp,thinking:IconMoodThinking}
const MOOD_POSE:Record<string,keyof typeof POSE_ICONS>={
  悸动:'warm',渴慕:'warm',偏爱:'warm',思念:'warm',沉溺:'tucked',
  撩拨:'sly',戏谑:'sly',坏笑:'sly',雀跃:'bright',委屈:'tucked',害羞:'tucked',
  妒意:'sharp',嗔怒:'sharp',无奈:'tired',困倦:'tired',疑惑:'thinking',平淡:'quiet',
}
function ChatMoodGlyph({emotion}:{emotion:string}){
  const Pose=POSE_ICONS[MOOD_POSE[emotion]]||POSE_ICONS.quiet
  return <Pose size={18} className="qj-chat-mood-glyph"/>
}
export function AssistantEmotionBadge({assistantId,fallback,variant}: {assistantId:string;fallback?:string;variant?:'compact'}) {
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
  if(variant==='compact')return <button type="button" className="qj-emotion-status qj-chat-mood" data-emotion={text}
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
