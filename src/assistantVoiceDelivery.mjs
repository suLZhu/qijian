import { cleanupMessageText } from './messageCleanup.mjs'
import { missingVoiceContext } from './voiceRecognitionFallback.mjs'

const stageTag=/<(action|stage_direction)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi
const stagePrefix=/^(?:(?:\s*(?:[（(][^）)\r\n]+[）)]|\*(?!\*)[^*\r\n]+\*|【(?:动作|旁白|舞台提示)[^】]*】|\[(?:动作|旁白|舞台提示)[^\]]*\]))\s*)+/u
const stageLine=/^\s*(?:动作|旁白|舞台提示)\s*[：:]/u
const deliveryAnnouncement=/^\s*(?:语音(?:条)?(?:已发送|已发出|发送成功)|(?:我(?:已经|刚刚)?|已经|已)(?:给你)?发(?:了|送了)(?:一条|一段)?语音(?:条)?)(?:啦|了|哦)?\s*[。！!，,～~]*\s*$/u
const listeningBoilerplate=/^\s*(?:(?:如果|要是)\s*)?(?:你\s*)?(?:现在\s*)?不方便听\s*[，,]?\s*(?:就|可以|请)?\s*告诉我(?:一下)?(?:哦|呀|吧)?\s*[。！!，,～~]*\s*$/u

/** This protocol speaks dialogue, not explicitly marked action or delivery narration. */
export function cleanVoiceToolText(input,{filterDirections=true}={}){
  if(typeof input!=='string'||input.length>2000)return ''
  return cleanupMessageText(input).replace(stageTag,'').split(/\r?\n/u)
    .map(line=>(filterDirections?line.replace(stagePrefix,''):line).trim())
    .filter(line=>line&&(!filterDirections||!stageLine.test(line))&&!deliveryAnnouncement.test(line)&&!listeningBoilerplate.test(line))
    .map(line=>line.replace(/\*\*([^*\r\n]+)\*\*/gu,'$1'))
    .join('\n')
}

/** Legacy snapshots and message mirrors keep audio metadata, not a second bubble. */
export function readVoiceTranscript(attachment){
  const text=attachment?.voiceTranscript
  return typeof attachment?.type==='string'&&attachment.type.startsWith('audio/')&&typeof text==='string'&&
    text.length<=2000&&text.trim()?text:undefined
}

/** Voice-only assistant replies are still meaningful dialogue for the next turn. */
export function assistantConversationText(message){
  return message?.role==='assistant'?conversationTextWithVoice(message):String(message?.content||'')
}

export function conversationTextWithVoice(message){
  const content=String(message?.content||'')
  if(!['user','assistant'].includes(message?.role)||!Array.isArray(message.attachments))return content
  const fallback = message.role==='user' ? missingVoiceContext(message.attachments) : ''
  if(content.trim())return fallback?[content,fallback].join('\n'):content
  const transcripts = message.attachments.map(readVoiceTranscript).filter(Boolean)
  return [...transcripts,...(fallback?[fallback]:[])].join('\n')
}
