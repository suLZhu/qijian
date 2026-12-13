import { useEffect, useState } from 'react'
import { EMOTION_UPDATED, readLatestEmotion } from './emotionStore.mjs'
import {EMOTION_FACES,type EmotionState} from './emotionState.mjs'

// Beside the assistant's name the emotion shows as a yellow face; the word
// stays in title/aria-label, and the inner phrase in the mood dashboard.
export function AssistantEmotionBadge({assistantId,fallback}: {assistantId:string;fallback?:string}) {
  const [entry,setEntry] = useState<{owner:string;state:EmotionState|null}|null>(null)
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
    }
  },[assistantId])
  if (!state) return fallback?<small className="phone-emotion-empty">{fallback}</small>:null
  const text = state.primaryEmotion
  return <span className="qj-emotion-status" data-emotion={text} role="status" title={text} aria-label={text}>
    <span key={text} aria-hidden="true">{EMOTION_FACES[text]||'🙂'}</span>
  </span>
}
