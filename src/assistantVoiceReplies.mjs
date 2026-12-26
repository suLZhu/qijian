export const assistantVoiceReplyKey=assistantId=>'ai-home.chat.voiceReplies.'+assistantId
export function assistantVoiceRepliesEnabled(assistantId,storage=globalThis.localStorage){
  try{return storage?.getItem(assistantVoiceReplyKey(assistantId))!=='false'}catch{return true}
}

export function assistantVoiceToolSchema(canTagSpeech=false){return {type:'function',function:{name:'chat_send_voice',description:'把本次真正要说的话合成一条语音，直接发进聊天。所有需要用户听到的内容都放进 text；只写自然口语台词，不写动作、括号舞台提示、旁白、语音说明或发送通知。调用前不写正文；成功后直接结束，不复述、不改写、不宣布已发送。失败时才用正常文字回答。'+(canTagSpeech?' 用户要求唱几句时，在要唱的原创台词前放 [singing]；它是随文本发送的声音标签，不是旁白。':'') ,parameters:{type:'object',properties:{text:{type:'string',description:canTagSpeech?'自然台词；用户要求唱几句时可用 [singing]。':'仅口语台词，无动作、旁白、发送状态。',maxLength:2000}},required:['text'],additionalProperties:false}}}}
