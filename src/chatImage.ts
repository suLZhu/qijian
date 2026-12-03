import {apiFetch} from './apiBase.mjs'
import {directModelFetch} from './nativeSystem.mjs'
import {modelListUrl,orderedKeys,type Vendor} from './vendors.mjs'
import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import {subscriptionToken} from './subscriptionAccountCatalog.mjs'

export type ChatImageConfig={vendor:string;model:string;path:string;source?:'api'|'subscription';subscriptionId?:string;subscriptionModel?:string}
type Sources={vendors:Vendor[];subscriptions:SubscriptionAccount[]}
const MAX_BYTES=12*1024*1024
export function loadImageConfig():ChatImageConfig {
  try{return {vendor:'',model:'',path:'images/generations',...JSON.parse(localStorage.getItem('ai-home.media.image')||'{}')}}catch{return {vendor:'',model:'',path:'images/generations'}}
}
function scope(config:ChatImageConfig,{vendors,subscriptions}:Sources){
  if(config.source==='subscription'){
    const accounts=subscriptionImageAccounts({vendors,subscriptions})
    const account=config.subscriptionId?accounts.find(a=>a.id===config.subscriptionId):accounts[0]
    const vendor=account&&vendors.find(v=>v.id===account.vendorId&&v.enabled!==false)
    const key=account&&subscriptionToken(account,vendors)
    const models=subscriptionImageChoices(account)
    const model=models.find(id=>id===config.subscriptionModel)||models[0]
    return key&&account&&vendor&&model?{vendor,key,account,model}:null
  }
  const vendor=vendors.find(v=>v.id===config.vendor&&v.enabled!==false&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId)
  const key=vendor&&orderedKeys(vendor.keys).find(k=>k.value)?.value
  const model=config.model?.trim()
  return key&&vendor&&model?{vendor,key,account:undefined,model}:null
}
export function subscriptionImageAccounts({vendors,subscriptions}:Sources){
  return subscriptions.filter(a=>a.channelId==='gpt'&&a.loggedIn&&vendors.some(v=>v.id===a.vendorId&&v.enabled!==false)&&subscriptionToken(a,vendors))
}
export function subscriptionImageChoices(account?:SubscriptionAccount){
  if(!account)return []
  // The existing Codex image adapter supports this exact model; a chat-only
  // catalog may omit it. Explicit opt-out in a catalog that lists it wins.
  const id='gpt-image-2'
  return account.availableModels?.includes(id)&&!account.pickedModels?.includes(id)?[]:[id]
}
export function hasConfiguredImage(sources:Sources){return !!scope(loadImageConfig(),sources)}
async function downloadImage(value:unknown,signal?:AbortSignal){
  if(typeof value!=='string')throw Error('供应商没有返回可保存的图片')
  let url:URL
  try{url=new URL(value)}catch{throw Error('图片链接无效')}
  if(url.protocol!=='https:'||url.username||url.password)throw Error('供应商图片链接需要使用 HTTPS')
  const response=await fetch(url,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal})
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))>MAX_BYTES)throw Error('图片下载失败或超过 12 MB')
  const reader=response.body.getReader(),chunks:Uint8Array<ArrayBuffer>[]= [];let total=0
  try{for(;;){const {value,done}=await reader.read();if(done)break;total+=value.length;if(total>MAX_BYTES){void reader.cancel();throw Error('图片超过 12 MB')};chunks.push(new Uint8Array(value))}}finally{reader.releaseLock()}
  const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer())
  let raw=''
  for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(raw)
}
export function generatedImageType(base64:string){
  if(typeof base64!=='string'||!base64||base64.length>Math.ceil(MAX_BYTES/3)*4||!/^[\w+/]+={0,2}$/.test(base64))throw Error('图片数据无效或超过 12 MB')
  const header=atob(base64.slice(0,16))
  if(header.startsWith('\x89PNG\r\n\x1a\n'))return {mime:'image/png',extension:'png'}
  if(header.startsWith('\xff\xd8\xff'))return {mime:'image/jpeg',extension:'jpg'}
  if(header.startsWith('RIFF')&&header.slice(8,12)==='WEBP')return {mime:'image/webp',extension:'webp'}
  throw Error('图片格式不受支持')
}
export async function generateConfiguredImage(text:string,sources:Sources,signal?:AbortSignal,config=loadImageConfig()){
  const prompt=text.trim()
  if(!prompt||prompt.length>3000)throw Error('请提供 1–3000 字的生图描述')
  const chosen=scope(config,sources)
  if(!chosen)throw Error('请先在「模型功能 → 生图」配置模型和供应商')
  const {vendor,key,account,model}=chosen
  const requestBody={model,prompt}
  let response
  if(account)response=await apiFetch('/api/subscription/codex-image',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({...requestBody,token:key,accountId:account.accountId||''}),signal})
  else{
    const base=new URL('./',modelListUrl({...vendor,modelsPath:''})),url=new URL(config.path||'images/generations',base)
    if(!['http:','https:'].includes(base.protocol)||url.origin!==base.origin||url.username||url.password)throw Error('接口路径必须属于所选供应商')
    const options={method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(requestBody),redirect:'error' as const,timeoutMs:150000,signal}
    response=await directModelFetch(url.href,options)
  }
  if(!response.ok)throw Error('生图接口返回 HTTP '+response.status)
  const output=(await response.json().catch(()=>null))?.data?.[0]
  const base64=typeof output?.b64_json==='string'?output.b64_json:await downloadImage(output?.url,signal)
  signal?.throwIfAborted()
  return {...generatedImageType(base64),base64,model,vendor,account}
}
export async function saveGeneratedImage(result:{mime:string;extension:string;base64:string},signal?:AbortSignal){
  const name='生成图片.'+result.extension
  const response=await apiFetch('/api/attachments',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mime:result.mime,data:result.base64}),signal})
  const data=await response.json().catch(()=>null)
  if(!response.ok||typeof data?.id!=='string'||typeof data?.url!=='string')throw Error('图片存储失败')
  return {name,type:result.mime,size:Math.floor(result.base64.length*3/4),preview:data.url,assetId:data.id}
}
