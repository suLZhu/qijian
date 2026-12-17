import {friendlyHttpError,readHttpErrorDetail} from './chatHttpError.mjs'
import {apiFetch} from './apiBase.mjs'
import {directModelFetch} from './nativeSystem.mjs'
import {modelListUrl,orderedKeys,type Vendor} from './vendors.mjs'
import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import {subscriptionToken} from './subscriptionAccountCatalog.mjs'
import {IMAGE_RATIOS,IMAGE_QUALITIES,imageOutputOptions} from './imageOutputOptions.mjs'
import type {RouteAggregate} from './routeState.mjs'
import {snapshotBalances,buildRelayRecords,recordRelayCalls,vendorBalanceConfig} from './relayMonitor.mjs'

export type ChatImageConfig={
  vendor:string;model:string;path:string;source?:'api'|'subscription';subscriptionId?:string;subscriptionModel?:string;
  apiSource?:'vendor'|'custom'|'aggregate';aggregateId?:string;baseUrl?:string;apiKey?:string;ratio?:string;quality?:string;
}
type Sources={vendors:Vendor[];subscriptions:SubscriptionAccount[];aggregates?:RouteAggregate[]}
const MAX_BYTES=12*1024*1024
const LEGACY_KEY='ai-home.media.image'
const SECRET_KEY='ai-home.image.local-key'
const DEFAULT_CONFIG:ChatImageConfig={vendor:'',model:'',path:'images/generations'}
const storageKey=(assistantId?:string,key=LEGACY_KEY)=>assistantId?key+'.'+encodeURIComponent(assistantId):key
const clean=(value:unknown)=>typeof value==='string'?value.trim():''
function normalizeImageConfig(input:Partial<ChatImageConfig>|null):ChatImageConfig{
  const x=input||{}
  return {vendor:clean(x.vendor),model:clean(x.model),path:clean(x.path)||DEFAULT_CONFIG.path,
    source:x.source==='subscription'?'subscription':'api',subscriptionId:clean(x.subscriptionId),subscriptionModel:clean(x.subscriptionModel),
    apiSource:x.apiSource==='aggregate'?'aggregate':x.apiSource==='custom'||(!x.apiSource&&!x.vendor)?'custom':'vendor',
    aggregateId:clean(x.aggregateId),baseUrl:clean(x.baseUrl),apiKey:clean(x.apiKey),
    ratio:IMAGE_RATIOS.find(value=>value===x.ratio)||'',quality:IMAGE_QUALITIES.find(value=>value===x.quality)||''}
}
export function loadImageConfig(assistantId?:string):ChatImageConfig {
  try{
    const scoped=localStorage.getItem(storageKey(assistantId))
    const raw=scoped??(assistantId?localStorage.getItem(LEGACY_KEY):null)
    const config=normalizeImageConfig(raw?JSON.parse(raw):null)
    // The old global record supported vendor references only; never inherit
    // independent settings or credentials from another assistant scope.
    if(assistantId&&scoped===null&&config.apiSource==='custom')return {...config,baseUrl:'',apiKey:''}
    const endpoint=normalizedImageApiBase(config.baseUrl||'')
    if(!endpoint)return {...config,apiKey:''}
    let secret:{endpoint?:unknown;value?:unknown}|null=null
    try{secret=JSON.parse(localStorage.getItem(storageKey(assistantId,SECRET_KEY))||'null')}catch{/* malformed credential, leave configuration intact */}
    return {...config,apiKey:secret?.endpoint===endpoint?clean(secret.value):''}
  }catch{return normalizeImageConfig(null)}
}
export function saveImageConfig(assistantId:string|undefined,config:ChatImageConfig){
  const {apiKey,...settings}=normalizeImageConfig(config)
  const key=storageKey(assistantId,SECRET_KEY)
  const oldSecret=localStorage.getItem(key)
  const endpoint=normalizedImageApiBase(settings.baseUrl||'')
  if(apiKey&&endpoint)localStorage.setItem(key,JSON.stringify({endpoint,value:apiKey}))
  else localStorage.removeItem(key)
  try{localStorage.setItem(storageKey(assistantId),JSON.stringify(settings))}
  catch(error){
    if(oldSecret!==null)localStorage.setItem(key,oldSecret)
    else localStorage.removeItem(key)
    throw error
  }
}

export function resolveImageSubscription(config:ChatImageConfig,sources:Sources){
  const accounts=subscriptionImageAccounts(sources)
  const account=config.subscriptionId?accounts.find(a=>a.id===config.subscriptionId):accounts.find(a=>subscriptionImageChoices(a).length>0)
  const models=subscriptionImageChoices(account)
  return {account,models,model:models.find(id=>id===config.subscriptionModel)||models[0]}
}

function imageEndpoint(vendor:Vendor,path:string,independent=false){
  try{
    const base=independent?new URL(vendor.endpoint.replace(/\/+$/,'')+'/'):new URL('./',modelListUrl({...vendor,modelsPath:''}))
    const url=new URL(path||DEFAULT_CONFIG.path,base)
    if(!['http:','https:'].includes(base.protocol)||base.username||base.password||url.origin!==base.origin||url.username||url.password||url.hash)return null
    return url.href
  }catch{return null}
}

export function normalizedImageApiBase(value:string){
  try{
    const parsed=new URL(value.trim())
    if(!['https:','http:'].includes(parsed.protocol)||parsed.username||parsed.password||parsed.search||parsed.hash)return ''
    return parsed.href.replace(/\/+$/,'')
  }catch{return ''}
}

type ImageCandidate={vendor:Vendor;key:string;account:any;model:string;url:string|undefined}
// 生图候选：聚合线路按节点顺序挂多家中转站（同一生图模型名），失败切下一家；
// 其余来源只有一个候选，行为与以前一致。
export function imageCandidates(config:ChatImageConfig,sources:Sources):ImageCandidate[]{
  if(config.source!=='subscription'&&config.apiSource==='aggregate'){
    const model=config.model?.trim()
    const group=(sources.aggregates||[]).find(g=>g.id===config.aggregateId)
    if(!group||!model)return []
    const out:ImageCandidate[]=[]
    for(const node of group.nodes){
      if(node.enabled===false)continue
      const vendor=sources.vendors.find(v=>v.id===node.vendorId&&v.enabled!==false&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId)
      if(!vendor)continue
      const key=(node.keyId?vendor.keys.find(k=>k.id===node.keyId&&k.value):undefined)?.value
        ||orderedKeys(vendor.keys).find(k=>k.value)?.value
      const url=imageEndpoint(vendor,config.path)
      if(key&&url)out.push({vendor,key,account:undefined,model,url})
    }
    return out
  }
  const single=scope(config,sources)
  return single?[single]:[]
}
function scope(config:ChatImageConfig,sources:Sources){
  const {vendors}=sources
  if(config.source==='subscription'){
    const {account,model}=resolveImageSubscription(config,sources)
    const vendor=account&&vendors.find(v=>v.id===account.vendorId&&v.enabled!==false)
    const key=account&&subscriptionToken(account,vendors)
    return key&&account&&vendor&&model?{vendor,key,account,model,url:undefined}:null
  }
  const model=config.model?.trim()
  if(config.apiSource==='custom'){
    const endpoint=config.baseUrl?.trim()||'',key=config.apiKey?.trim()||''
    if(!normalizedImageApiBase(endpoint)||!key||!model||/[\r\n]/.test(key))return null
    const hostname=new URL(endpoint).hostname
    const vendor:Vendor={id:'independent-image-api',name:hostname||'独立生图 API',endpoint,builtin:false,keys:[],models:[]}
    const url=imageEndpoint(vendor,config.path,true)
    return url?{vendor,key,account:undefined,model,url}:null
  }
  const vendor=vendors.find(v=>v.id===config.vendor&&v.enabled!==false&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId)
  const key=vendor&&orderedKeys(vendor.keys).find(k=>k.value)?.value
  const url=vendor&&imageEndpoint(vendor,config.path)
  return key&&vendor&&model&&url?{vendor,key,account:undefined,model,url}:null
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
export function hasConfiguredImage(sources:Sources,assistantId?:string){return imageCandidates(loadImageConfig(assistantId),sources).length>0}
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
  const candidates=imageCandidates(config,sources)
  if(!candidates.length)throw Error(config.source==='subscription'?'没有可用的订阅生图账号或模型，请检查登录和模型启用状态'
    :config.apiSource==='aggregate'?'聚合线路没有可用的生图节点，请检查线路节点、供应商 Key 与生图模型':'请检查生图接口地址、密钥与模型')
  const controller=new AbortController()
  const forwardAbort=()=>controller.abort(signal?.reason)
  signal?.throwIfAborted()
  signal?.addEventListener('abort',forwardAbort,{once:true})
  const timer=setTimeout(()=>controller.abort(new DOMException('生图请求超时','TimeoutError')),candidates[0].account?310000:150000)
  // 中转监控：调用前查各家余额，结束后差额记真实扣费；查不到按估算标注，不阻塞生图。
  const monitorEntries=candidates.filter(c=>!c.account&&vendorBalanceConfig(c.vendor).enabled)
    .map(c=>({vendor:c.vendor,key:c.key}))
  const before=monitorEntries.length?await snapshotBalances(monitorEntries,directModelFetch as any,2000).catch(()=>new Map()):new Map()
  const attempts:any[]=[]
  const finishMonitor=()=>{
    if(!monitorEntries.length||!attempts.length)return
    void (async()=>{
      try{
        const after=await snapshotBalances(monitorEntries,directModelFetch as any,2000)
        recordRelayCalls(localStorage,buildRelayRecords({attempts,before,after,vendors:sources.vendors,kind:'image'}))
      }catch{/* 监控失败不影响生图 */}
    })()
  }
  let lastError:unknown=null
  try{
    for(const chosen of candidates){
      const {vendor,key,account,model,url}=chosen
      const requestBody={model,prompt,...imageOutputOptions(model,config.ratio,config.quality)}
      const startedAt=Date.now()
      let response
      try{
        if(account)response=await apiFetch('/api/subscription/codex-image',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({...requestBody,token:key,accountId:account.accountId||''}),signal:controller.signal})
        else {
          const options={method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(requestBody),credentials:'omit' as const,redirect:'error' as const,timeoutMs:150000,signal:controller.signal}
          response=await directModelFetch(url!,options)
        }
      }catch(error){
        attempts.push({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:0,latencyMs:Date.now()-startedAt})
        if(controller.signal.aborted)throw controller.signal.reason
        lastError=error
        continue
      }
      if(!response.ok){
        attempts.push({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:response.status,latencyMs:Date.now()-startedAt})
        lastError=new Error(friendlyHttpError(response.status,await readHttpErrorDetail(response),{label:account?'订阅生图接口':'生图接口',includeHint:false}))
        continue
      }
      attempts.push({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:true,status:response.status,latencyMs:Date.now()-startedAt})
      const output=(await response.json().catch(()=>null))?.data?.[0]
      const base64=typeof output?.b64_json==='string'?output.b64_json:await downloadImage(output?.url,controller.signal)
      controller.signal.throwIfAborted()
      finishMonitor()
      return {...generatedImageType(base64),base64,model,vendor,account,attempts}
    }
    finishMonitor()
    throw lastError instanceof Error?lastError:new Error('生图请求失败')
  }catch(error){
    if(controller.signal.aborted)throw controller.signal.reason
    throw error
  }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',forwardAbort)
  }
}
export async function saveGeneratedImage(result:{mime:string;extension:string;base64:string},signal?:AbortSignal){
  const name='生成图片.'+result.extension
  const response=await apiFetch('/api/attachments',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mime:result.mime,data:result.base64}),signal})
  const data=await response.json().catch(()=>null)
  if(!response.ok||typeof data?.id!=='string'||typeof data?.url!=='string')throw Error('图片存储失败')
  return {name,type:result.mime,size:Math.floor(result.base64.length*3/4),preview:data.url,assetId:data.id}
}
