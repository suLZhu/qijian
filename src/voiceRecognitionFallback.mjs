// Degraded voice messages stay playable. The model receives only a description of
// the missing transcript; the placeholder is never stored as the user's own words.
const reasons = {
  unconfigured:'当前未配置可用的听觉识别能力',
  empty:'听觉模型没有返回有效转写',
  failed:'听觉识别失败',
}
const notices = {
  unconfigured:'未配置听觉，助手无法识别内容',
  empty:'未得到有效转写，助手无法识别内容',
  failed:'听觉识别失败，助手无法识别内容',
}
export function readVoiceRecognitionFailure(attachment) {
  const state = attachment?.voiceRecognitionFailure
  return typeof attachment?.type === 'string' && attachment.type.startsWith('audio/') &&
    typeof state === 'string' && Object.hasOwn(reasons,state) ? state : undefined
}
export function voiceRecognitionNotice(state) {
  return Object.hasOwn(notices,state) ? notices[state] : ''
}
export function missingVoiceContext(attachments) {
  const audio=Array.isArray(attachments)?attachments.filter(item=>typeof item?.type==='string'&&item.type.startsWith('audio/')):[]
  if(!audio.length)return ''
  const missing=audio.find(item=>typeof item.voiceTranscript!=='string'||item.voiceTranscript.length>2000||!item.voiceTranscript.trim())
  if(!missing)return ''
  const reason=readVoiceRecognitionFailure(missing)
  return '[用户发送了一条语音消息，但'+(reason?reasons[reason]:'没有可用的语音转写')+'，无法获取语音内容。请说明没有听清，不要猜测内容。]'
}
export async function resolveUserVoiceTranscript({supplied='',canRecognize,recognize}) {
  const manual=typeof supplied==='string'?supplied.trim().slice(0,2000):''
  if(manual)return {transcript:manual}
  if(!canRecognize)return {transcript:'',failure:'unconfigured'}
  try {
    const value=await recognize()
    const transcript=typeof value==='string'?value.trim().slice(0,2000):''
    return transcript ? {transcript} : {transcript:'',failure:'empty'}
  } catch(error) {
    return {transcript:'',failure:error?.code==='HEARING_EMPTY_TRANSCRIPT'?'empty':'failed'}
  }
}
