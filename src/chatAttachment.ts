import { apiFetch } from './apiBase.mjs'
import { localHandle } from './localBackend.mjs'
import { extractDocumentText, MAX_DOCUMENT_BYTES } from './documentText'
import { dataUrlFromBlob } from './visionAttachments.mjs'
import { runWithPipelineTimeout } from './chatSendState.mjs'

type ChatBinary = {name:string;type:string;size:number;dataUrl:string}
const imageType=/^image\/(?:jpeg|png|webp|gif|avif)$/i

async function sniffChatMedia(file:File,signal?:AbortSignal){
  signal?.throwIfAborted()
  if(file.size>MAX_DOCUMENT_BYTES)throw Error('单个文件不能超过 12 MB')
  const bytes=new Uint8Array(await file.slice(0,64).arrayBuffer())
  signal?.throwIfAborted()
  const header=String.fromCharCode(...bytes)
  const gif=/^GIF8[79]a/.test(header)
  const webp=header.startsWith('RIFF')&&header.slice(8,12)==='WEBP'
  const browserType=file.type.split(';')[0].toLowerCase()
  // Android document providers can return a generic/incorrect type. Trust the
  // bytes for these formats, without letting an extension disguise a non-image.
  // File pickers occasionally report application/octet-stream for a song.
  // Recognize only unambiguous audio headers; never trust filename extensions.
  const audioHeader=header.startsWith('RIFF')&&header.slice(8,12)==='WAVE'?'audio/wav':
    header.startsWith('ID3')?'audio/mpeg':header.startsWith('fLaC')?'audio/flac':
    header.startsWith('OggS')&&(/OpusHead|vorbis/.test(header))?'audio/ogg':
    header.slice(4,12)==='ftypM4A '?'audio/mp4':''
  const type=gif?'image/gif':webp?'image/webp':audioHeader||browserType||'application/octet-stream'
  if(!gif&&(type==='image/gif'||(!browserType||browserType==='application/octet-stream')&&/\.gif$/i.test(file.name)))throw Error('GIF 文件无效')
  const animated=gif||(webp&&header.slice(12,16)==='VP8X'&&(bytes[20]&2)!==0)
  return {name:file.name,type,size:file.size,animated}
}

async function encodedMedia(file:File,metadata:{type:string},signal?:AbortSignal){
  return dataUrlFromBlob(file.type===metadata.type?file:file.slice(0,file.size,metadata.type),signal)
}

export async function readChatImage(file:File,signal?:AbortSignal){
  const {name,type,size,animated}=await sniffChatMedia(file,signal)
  if(!size||!imageType.test(type))throw Error('请选择 12 MB 以内的 JPEG、PNG、GIF、WebP 或 AVIF')
  return {name,type,size,animated,dataUrl:await encodedMedia(file,{type},signal)}
}

export async function persistChatMedia({name,type,size,dataUrl}:ChatBinary,{localOnly=false,signal}:{
  localOnly?:boolean;signal?:AbortSignal
}={}){
  signal?.throwIfAborted()
  // P2-6c：附件保存挂死（IDB/服务器无响应）不能吊住发送回合。
  // response.json() 必须在超时 race 之内：响应头到了、正文
  // 挂死时同样按时超时复位，不吊住发送回合（P2-6 残留）。
  const saved=await runWithPipelineTimeout(async pipelineSignal=>{
    const init={method:'POST',credentials:'include' as const,signal:pipelineSignal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name,mime:type,data:dataUrl.slice(dataUrl.indexOf(',')+1)})}
    const response=localOnly?await localHandle('/api/attachments',init):await apiFetch('/api/attachments',init)
    return response?.ok?await response.json():null
  },{timeoutMs:30000,signal,label:'附件保存'})
  if(!saved||typeof saved.id!=='string'||typeof saved.url!=='string')throw Error('附件保存失败，请重试')
  return {name,type,size,dataUrl,preview:saved.url,assetId:saved.id}
}

export async function readChatAttachment(file:File,signal?:AbortSignal,{localOnly=false}:{localOnly?:boolean}={}){
  const {name,type,size,animated}=await sniffChatMedia(file,signal)
  const metadata={name,type,size}
  if(!type.startsWith('image/')&&!type.startsWith('audio/')){
    return {...metadata,textContent:(await extractDocumentText(file)).text}
  }
  const dataUrl=await encodedMedia(file,metadata,signal)
  try{return await persistChatMedia({...metadata,dataUrl},{signal,localOnly})}
  catch{
    signal?.throwIfAborted()
    if(type.startsWith('audio/'))throw Error('语音保存失败，请重试')
    // A temporary blob URL would play now but lose the animation on reopening.
    if(animated)throw Error('动图未保存，请重试')
    return {...metadata,dataUrl,preview:URL.createObjectURL(file)}
  }
}
