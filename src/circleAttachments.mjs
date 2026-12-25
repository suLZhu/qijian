// 群聊附件与私聊同一形态：attachments 数组，字节只留 assetId
// （/api/attachments/<assetId>），不把 dataUrl 塞进群聊记录。
// 旧群聊只有单图 imageId / 表情 stickerId 两个字段：读时归一成
// attachments，新写只写 attachments，旧记录不迁移、不丢图。

const validAssetId=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value)

export function normalizeCircleAttachment(raw){
  if(!raw||typeof raw!=='object')return null
  const type=typeof raw.type==='string'&&raw.type?raw.type:'application/octet-stream'
  const attachment={
    name:typeof raw.name==='string'&&raw.name?raw.name:'附件',
    type,
    size:Number.isFinite(raw.size)&&raw.size>0?raw.size:0,
  }
  if(validAssetId(raw.assetId))attachment.assetId=raw.assetId
  if(raw.sticker===true)attachment.sticker=true
  if(typeof raw.textContent==='string'&&raw.textContent)attachment.textContent=raw.textContent
  if(typeof raw.voiceTranscript==='string'&&raw.voiceTranscript.trim())
    attachment.voiceTranscript=raw.voiceTranscript.slice(0,2000)
  if(typeof raw.voiceRecognitionFailure==='string'&&raw.voiceRecognitionFailure)
    attachment.voiceRecognitionFailure=raw.voiceRecognitionFailure
  // 图片/语音没有 assetId 就没有字节，留着只会渲染破图/假语音条。
  if((type.startsWith('image/')||type.startsWith('audio/'))&&!attachment.assetId)return null
  return attachment
}

export function circleAttachments(row){
  if(Array.isArray(row?.attachments))
    return row.attachments.map(normalizeCircleAttachment).filter(Boolean)
  const legacy=[]
  if(validAssetId(row?.imageId))
    legacy.push({name:'聊天图片',type:'image/jpeg',size:0,assetId:row.imageId})
  if(validAssetId(row?.stickerId))
    legacy.push({name:'图片表情',type:'image/png',size:0,assetId:row.stickerId,sticker:true})
  return legacy
}

// 进模型上下文的附件文字：文件带提取正文，语音带转写，图片只留
// 占位（真图走 image_url 部件，不靠占位猜画面）。
export function circleAttachmentContext(row){
  const parts=[]
  for(const attachment of circleAttachments(row)){
    if(attachment.type.startsWith('image/'))
      parts.push(attachment.sticker?'［图片表情］':'［聊天图片］')
    else if(attachment.type.startsWith('audio/'))
      parts.push(attachment.voiceTranscript
        ?'［语音条转写］'+attachment.voiceTranscript
        :'［语音条，未能转写，不要猜测内容］')
    else if(attachment.textContent)
      parts.push('【文件 '+attachment.name+' 内容】\n'+attachment.textContent)
    else
      parts.push('[附带文件：'+attachment.name+'；当前未提取该文件内容]')
  }
  return parts.join('\n')
}

export function circleRowContextText(row){
  return [typeof row?.text==='string'?row.text:'',circleAttachmentContext(row)]
    .filter(Boolean).join('\n')
}
