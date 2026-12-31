import {friendlyHttpError,readHttpErrorDetail} from './chatHttpError.mjs'
import {apiFetch} from './apiBase.mjs'
import {localHandle} from './localBackend.mjs'
import {directModelFetch} from './nativeSystem.mjs'
import {chatRequestUrl,modelListUrl,orderedKeys,providerProtocolOf,type Vendor} from './vendors.mjs'
import {specForModel} from './modelSpecs.mjs'
import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import {subscriptionToken} from './subscriptionAccountCatalog.mjs'
import {IMAGE_RATIOS,IMAGE_QUALITIES,imageOutputOptions} from './imageOutputOptions.mjs'
import type {RouteAggregate} from './routeState.mjs'
import {runWithPipelineTimeout} from './chatSendState.mjs'
import {centralSet,centralRemove} from './centralWriteGate.mjs'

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
  if(apiKey&&endpoint)centralSet(localStorage,key,JSON.stringify({endpoint,value:apiKey}))
  else centralRemove(localStorage,key)
  try{centralSet(localStorage,storageKey(assistantId),JSON.stringify(settings))}
  catch(error){
    if(oldSecret!==null)centralSet(localStorage,key,oldSecret,{bypass:'rollback'})
    else centralRemove(localStorage,key,{bypass:'rollback'})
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
    if(!normalizedImageApiBase(vendor.endpoint))return null
    const configuredPath=clean(vendor.apiPath).replace(/\/+$/,'')
    // 当供应商明确配置了版本/前缀聊天路径，复用其接口根；否则沿用模型列表
    // 的标准版本推导（避免在仅填写域名的供应商上丢 /v1）。
    const hasApiPrefix=/^(?:\/)?[^/]+\/(?:.*\/)?(?:chat\/completions|responses)$/i.test(configuredPath)
    const sharedRoot=hasApiPrefix?chatRequestUrl(vendor).replace(/(?:chat\/completions|responses)\/?$/i,''):modelListUrl({...vendor,modelsPath:''})
    const base=independent?new URL(vendor.endpoint.replace(/\/+$/,'')+'/'):new URL('./',sharedRoot)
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
// 供应商/聚合复用的是已勾选模型、Key 与 Base URL，不借用聊天模型映射或
// 聊天请求路径。独立配置才有手填路径。原生 Gemini/Claude 不是该图片协议。
function imageCompatibleVendor(vendor:Vendor){
  const protocol=providerProtocolOf(vendor)
  return vendor.enabled!==false&&vendor.hidden!==true&&!vendor.subscription&&!vendor.subscriptionChannel&&!vendor.subscriptionAccountId
    &&protocol!=='gemini'&&protocol!=='anthropic'
}
function imageModelAllowed(vendor:Vendor,model:string){
  const spec=specForModel(vendor,model)
  const override=vendor.modelOverrides?.[model]
  if(override&&Object.hasOwn(override,'output'))return spec.output.includes('image')
  if(override&&Object.hasOwn(override,'type'))return spec.type==='image'
  if(spec.type==='image'||spec.output.includes('image'))return true
  // 常见兼容网关的绘图名称；仅认明确绘图标识，不把能看图的模型当成能生图。
  return /(?:gemini[^/]*[-_.]image(?:$|[-_.])|grok-imagine-image|qwen-image|cogview|hunyuan-image|wanx|recraft|ideogram)/i.test(model)
}
function selectedImageModels(vendor:Vendor){
  return (vendor.models||[]).filter(model=>model.selected&&!model.hidden&&imageModelAllowed(vendor,model.id))
}
function imageVendorNodes(config:ChatImageConfig,sources:Sources){
  const group=sources.aggregates?.find(row=>row.id===config.aggregateId)
  const nodes=config.apiSource==='aggregate'?group?.nodes||[]:[{enabled:true,vendorId:config.vendor,keyId:''}]
  const found:Array<{vendor:Vendor;key:string;url:string}>=[]
  for(const node of nodes){
    if(node.enabled===false)continue
    const vendor=sources.vendors.find(v=>v.id===node.vendorId&&imageCompatibleVendor(v))
    if(!vendor)continue
    const url=imageEndpoint(vendor,DEFAULT_CONFIG.path)
    // 多 Key 统一顺序（并12）：节点选了哪把哪把先，其余备用→主号兜底。
    const ordered=orderedKeys(vendor.keys).filter(item=>item.value&&!/[\r\n]/.test(item.value))
    const picked=node.keyId?ordered.find(item=>item.id===node.keyId):undefined
    const queue=picked?[picked,...ordered.filter(item=>item.id!==picked.id)]:ordered
    for(const item of queue){if(url&&!found.some(row=>row.vendor.id===vendor.id&&row.key===item.value))found.push({vendor,key:item.value,url})}
  }
  return found
}
export function imageApiModelOptions(config:ChatImageConfig,sources:Sources){
  const byModel=new Map<string,{value:string;label:string;vendors:Set<string>}>()
  for(const {vendor} of imageVendorNodes(config,sources)){
    for(const model of selectedImageModels(vendor)){
      const hit=byModel.get(model.id)
      if(hit)hit.vendors.add(vendor.id)
      else byModel.set(model.id,{value:model.id,label:model.name&&model.name!==model.id?model.name+' · '+model.id:model.id,vendors:new Set([vendor.id])})
    }
  }
  return [...byModel.values()].map(({value,label,vendors})=>({
    value,label:config.apiSource==='aggregate'?label+'（'+vendors.size+' 家）':label,
  }))
}
export function imageCandidates(config:ChatImageConfig,sources:Sources):ImageCandidate[]{
  if(config.source!=='subscription'&&config.apiSource!=='custom'){
    const model=config.model?.trim()
    if(!model)return []
    return imageVendorNodes(config,sources).flatMap(({vendor,key,url})=>{
      const picked=selectedImageModels(vendor).some(row=>row.id===model)
      // 老版单独选择供应商允许手填模型，且没有供应商目录。这些现存配置
      // 继续可用；新聚合/已有模型目录严格要求勾选且具备绘图能力。
      const oldManual=config.apiSource!=='aggregate'&&!(vendor.models||[]).length
      return picked||oldManual?[{vendor,key,account:undefined,model,url}]:[]
    })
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
  return null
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
// P2-6c：生图总超时 race。此前只有 abort 定时器，请求/下载若
// 无视 abort 信号挂死，busy 仍停在输出中；现在到期 race 拒绝
// 调用方走失败收尾，迟到结果丢弃不落聊天。预算与内层 abort
// 定时器同口径（订阅 310s / 直连 150s，含多候选重试总时长）。
export async function generateConfiguredImage(text:string,sources:Sources,signal?:AbortSignal,config=loadImageConfig(),onAttempt?:(attempt:any)=>void){
  const candidates=imageCandidates(config,sources)
  const budget=candidates[0]?.account?310000:150000
  return runWithPipelineTimeout(
    pipelineSignal=>generateConfiguredImageInner(text,sources,pipelineSignal,config,onAttempt),
    {timeoutMs:budget,signal,label:'生图'})
}
async function generateConfiguredImageInner(text:string,sources:Sources,signal?:AbortSignal,config=loadImageConfig(),onAttempt?:(attempt:any)=>void){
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
  // 生图调用记录走 usageLedger（App 侧 recordMediaUsage），不在这里
  // 查余额差额；attempts 只供调用方知道试过哪家。
  const attempts:any[]=[]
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
        attempts.push({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:0,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'});try{onAttempt?.({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:0,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'})}catch{}
        if(controller.signal.aborted)throw controller.signal.reason
        lastError=error
        continue
      }
      if(!response.ok){
        attempts.push({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:response.status,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'});try{onAttempt?.({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:response.status,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'})}catch{}
        lastError=new Error(friendlyHttpError(response.status,await readHttpErrorDetail(response),{label:account?'订阅生图接口':'生图接口',includeHint:false}))
        continue
      }
      try{
        const output=(await response.json().catch(()=>null))?.data?.[0]
        const base64=typeof output?.b64_json==='string'?output.b64_json:await downloadImage(output?.url,controller.signal)
        controller.signal.throwIfAborted()
        const format=generatedImageType(base64)
        attempts.push({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:true,status:response.status,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'});try{onAttempt?.({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:true,status:response.status,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'})}catch{}
        return {...format,base64,model,vendor,account,attempts}
      }catch(error){
        attempts.push({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:response.status,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'});try{onAttempt?.({vendorId:vendor.id,vendorName:vendor.name,endpoint:vendor.endpoint,model,ok:false,status:response.status,latencyMs:Date.now()-startedAt,subscription:!!account,sourceType:account?'subscription':vendor.id==='independent-image-api'?'independent':'vendor'})}catch{}
        if(controller.signal.aborted)throw controller.signal.reason
        lastError=error
      }
    }
    throw lastError instanceof Error?lastError:new Error('生图请求失败')
  }catch(error){
    if(controller.signal.aborted)throw controller.signal.reason
    throw error
  }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',forwardAbort)
  }
}
export async function saveGeneratedImage(result:{mime:string;extension:string;base64:string},signal?:AbortSignal,{localOnly=false}={}){
  const name='生成图片.'+result.extension
  // P2-6c：附件保存（本机 IDB 写）挂死同样不能吊住 busy。
  // response.json() 进超时 race：正文挂死同样按时复位。
  const saved=await runWithPipelineTimeout(async pipelineSignal=>{
    const response=await (localOnly?localHandle:apiFetch)('/api/attachments',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mime:result.mime,data:result.base64}),signal:pipelineSignal})
    const data=await response.json().catch(()=>null)
    return {ok:response.ok,data}
  },{timeoutMs:30000,signal,label:'图片保存'})
  const data=saved.data
  if(!saved.ok||typeof data?.id!=='string'||typeof data?.url!=='string')throw Error('图片存储失败')
  return {name,type:result.mime,size:Math.floor(result.base64.length*3/4),preview:data.url,assetId:data.id}
}
