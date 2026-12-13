import { useEffect, useRef, useState } from 'react'
import { EMOTION_UPDATED, readLatestEmotion } from './emotionStore.mjs'
import {EMOTION_FACES,type EmotionState} from './emotionState.mjs'

// Beside the assistant's name the emotion shows as a yellow face, no underline
// and no phrase. Desktop hover (title) and aria-label carry the word; on touch
// devices a light tap shows the word beside the face for two seconds.
export function AssistantEmotionBadge({assistantId,fallback}: {assistantId:string;fallback?:string}) {
  const [entry,setEntry] = useState<{owner:string;state:EmotionState|null}|null>(null)
  const [labelVisible,setLabelVisible] = useState(false)
  const labelTimer = useRef<ReturnType<typeof setTimeout>|null>(null)
  const state=entry?.owner===assistantId?entry.state:null
  useEffect(()=>{
    let active = true
    let sequence = 0
    function refresh() {
      const request = ++sequence
      void readLatestEmotion(assistantId).then(value=>{
        if (active && sequence === request) setEntry({owner:assistantId,state:value})
      }).catch(()=>{})
    }
    function changed(event: Event) {
      if ((event as CustomEvent).detail === assistantId) refresh()
    }
    window.addEventListener(EMOTION_UPDATED,changed)
    refresh()
    return ()=>{
      active = false
      window.removeEventListener(EMOTION_UPDATED,changed)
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
  return <span className="qj-emotion-status" data-emotion={text} role="status" title={text} aria-label={text}
    onClick={showLabel}>
    <span key={text} className="qj-emotion-face" aria-hidden="true">{EMOTION_FACES[text]||'🙂'}</span>
    {labelVisible&&<span className="qj-emotion-label" aria-hidden="true">{text}</span>}
  </span>
}
