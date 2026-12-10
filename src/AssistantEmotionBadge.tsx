import { useEffect, useState } from 'react'
import { EMOTION_UPDATED, readLatestEmotion } from './emotionStore.mjs'
import {cleanInnerPhrase,type EmotionState} from './emotionState.mjs'

// UI-only captions for old emotion entries that stored only the tag.
const shortCaptions:Record<string,string>={
  '悸动':'心跳快了一拍','渴慕':'想再靠近一点','撩拨':'逗你一下','沉溺':'还想多待一会儿',
  '偏爱':'一直在这','妒意':'有点在意','委屈':'让我缓一缓','嗔怒':'先别惹我呀',
  '戏谑':'跟你闹着玩','雀跃':'来局解解暑','思念':'刚好想起你','平淡':'慢慢聊',
}
export function AssistantEmotionBadge({assistantId,fallback,fillMissingPhrase=false}: {assistantId:string;fallback?:string;fillMissingPhrase?:boolean}) {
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
  const phrase=cleanInnerPhrase(state.innerPhrase)||(fillMissingPhrase?shortCaptions[state.primaryEmotion]:undefined)
  const text = state.primaryEmotion + (phrase ? ' · '+phrase : '')
  return <span className="qj-emotion-status" data-emotion={state.primaryEmotion} role="status" title={text}>
    <span key={text}>{text}</span>
  </span>
}
