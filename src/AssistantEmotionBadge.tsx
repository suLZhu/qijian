import { useEffect, useState } from 'react'
import { EMOTION_UPDATED, readLatestEmotion } from './emotionStore.mjs'
import type { EmotionState } from './emotionState.mjs'

export function AssistantEmotionBadge({assistantId,fallback}: {assistantId:string;fallback?:string}) {
  const [state,setState] = useState<EmotionState|null>(null)
  useEffect(()=>{
    let active = true
    let sequence = 0
    function refresh() {
      const request = ++sequence
      void readLatestEmotion(assistantId).then(value=>{
        if (active && sequence === request) setState(value)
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
  const text = state.primaryEmotion + (state.innerPhrase ? ' · '+state.innerPhrase : '')
  return <span className="qj-emotion-status" data-emotion={state.primaryEmotion} role="status" title={text}>
    <span key={text}>{text}</span>
  </span>
}
