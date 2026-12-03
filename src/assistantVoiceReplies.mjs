export const assistantVoiceReplyKey=assistantId=>'ai-home.chat.voiceReplies.'+assistantId
export function assistantVoiceRepliesEnabled(assistantId,storage=globalThis.localStorage){
  try{return storage?.getItem(assistantVoiceReplyKey(assistantId))!=='false'}catch{return true}
}
