import {recordMediaUsage,usageSite} from './usageLedger.mjs'
import {useFailureNotice} from './useFailureNotice'
import {MaskedInput} from './MaskedInput'
import {createPortal} from 'react-dom'
import './ProviderManagement.css'
import { lazy, useEffect,useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { IconActivity, IconCheckCheck, IconChat, IconClock, IconMemory, IconSparkles, IconPlus, IconChevronRight, QjChevron, IconClose, IconTrash, IconEye, IconEyeOff, IconArrowUp, IconArrowDown, IconSearch, IconCheck, IconRefresh, IconGrid, IconMore, IconStar, type IconComponent } from './icons'
import { apiFetch } from './apiBase.mjs'
import { chooseDialog, confirmDialog } from './uiDialog'
import { ProviderDialog } from './ProviderDialog'
import { useDialogLayer } from './useDialogLayer'
import { pushBackHandler } from './backStack.mjs'
import { SoftSelect } from './SoftSelect'
import { ModelChips } from './ModelChips'
import { specForModel, withModelSpec, clearModelSpec, inferModelSpec } from './modelSpecs.mjs'
import { syncVendorProfiles, chatRequestUrl, modelListUrl, orderedKeys, DEFAULT_API_PATH, ANTIGRAVITY_GATEWAY_URL_HINT, normalizeAntigravityBaseUrl, normalizeAntigravityToken, validateVendorDraft, KEY_ORDER_NOTE, vendorAllowsFunction, isRetryableKeyStatus, type Vendor, type VendorUsage } from './vendors.mjs'
import { readAuxiliarySlot, writeAuxiliarySlot, resolveAuxiliarySlot, auxiliaryVendorBlockReason } from './auxiliaryModel.mjs'
import { subscriptionLoginState } from './subscriptionChannels.mjs'
import { applyVendorModelSelection, changeModelSelection, summarizeModelSelection, visibleVendorModelIds } from './vendorModelSelection.mjs'
import { BALANCE_PRESETS, balancePreset, vendorBalanceConfig, type BalanceConfig } from './relayMonitor.mjs'
import type { ModelProfile } from './resourceBindings.mjs'
const ModelSpecPage = lazy(() => import('./ModelSpecPage').then(module => ({ default: module.ModelSpecPage })))


// 225：模型组分页 60，几百个模型不一次全渲染。
function SheetModelList({models,renderModel}:{models:string[];renderModel:(id:string)=>ReactNode}){
  const [limit,setLimit]=useState(60)
  return <>{models.slice(0,limit).map(renderModel)}
    {models.length>limit&&<button type="button" className="qj-action" onClick={()=>setLimit(n=>n+60)}>查看更多（还有 {models.length-limit} 个）</button>}</>
}
function groupModelsByName(ids: string[]): { id: string; label: string; models: string[] }[] {
  const FAMILY_ORDER = ['claude','gpt','grok','gemini','deepseek','qwen','kimi','glm','llama','mistral','doubao','yi','cohere','other'] as const
  const FAMILY_LABEL: Record<string,string> = {
    claude:'Claude', gpt:'GPT / OpenAI', grok:'Grok', gemini:'Gemini', deepseek:'DeepSeek',
    qwen:'Qwen', kimi:'Kimi', glm:'GLM', llama:'Llama / Meta', mistral:'Mistral',
    doubao:'Doubao', yi:'Yi', cohere:'Cohere', other:'其他',
  }
  const familyOf=(value:string)=>{
    const s=String(value||'').trim().toLowerCase()
    if(/claude|sonnet|opus|haiku|anthropic/.test(s)) return 'claude'
    if(/(?:^|[/._-])(gpt|chatgpt|o[1-9]|openai)(?:$|[/._-])|gpt-|chatgpt-|openai/.test(s)) return 'gpt'
    if(/grok|xai|x-ai/.test(s)) return 'grok'
    if(/gemini|gemma/.test(s)) return 'gemini'
    if(/deepseek/.test(s)) return 'deepseek'
    if(/qwen|qwq/.test(s)) return 'qwen'
    if(/kimi|moonshot/.test(s)) return 'kimi'
    if(/glm|zhipu|chatglm/.test(s)) return 'glm'
    if(/llama|meta-llama/.test(s)) return 'llama'
    if(/mistral|mixtral/.test(s)) return 'mistral'
    if(/doubao|豆包/.test(s)) return 'doubao'
    if(/(?:^|[/._-])yi(?:$|[/._-])|01-ai/.test(s)) return 'yi'
    if(/command-r|cohere/.test(s)) return 'cohere'
    return 'other'
  }
  const map = new Map<string,string[]>()
  for(const id of ids){
    const key=familyOf(id)
    const list=map.get(key)||[]
    list.push(id)
    map.set(key,list)
  }
  return FAMILY_ORDER
    .filter(key=>map.has(key))
    .map(key=>({id:'family-'+key,label:FAMILY_LABEL[key],models:(map.get(key)||[]).sort((x,y)=>x.localeCompare(y))}))
}

function brandOf(modelId:string):{icon:IconComponent;cls:string}{
  const s=modelId.toLowerCase()
  if(/gpt|openai|(?:^|[^a-z0-9])o[1-9]/.test(s)) return {icon:IconChat,cls:'brand-gpt'}
  if(/claude|sonnet|opus|haiku/.test(s)) return {icon:IconSparkles,cls:'brand-claude'}
  if(/gemini|gemma/.test(s)) return {icon:IconStar,cls:'brand-gemini'}
  if(/glm|zhipu/.test(s)) return {icon:IconGrid,cls:'brand-glm'}
  if(/deepseek/.test(s)) return {icon:IconMemory,cls:'brand-ds'}
  if(/qwen|qwq/.test(s)) return {icon:IconSparkles,cls:'brand-qwen'}
  if(/kimi|moonshot/.test(s)) return {icon:IconClock,cls:'brand-kimi'}
  if(/grok/.test(s)) return {icon:IconStar,cls:'brand-grok'}
  return {icon:IconSparkles,cls:'brand-other'}
}


// ── 供应商中心：一排两个小图标，点一家进入它自己的页面（配置 / 模型两个 tab） ─────────
// 模型不再来自写死的预置清单：填好 API Key 后按该网址 /models 实时拉取，
// 搜索 + 折叠分组 + 勾选后保存；Key 只留本机，不进云端快照。
// 模型能力测试：三项独立探活，结果给测试小卡片用。
type CapKey = 'text' | 'image' | 'tool'
type CapResult = { state: 'run' | 'ok' | 'fail'; note: string }
const CAP_ROWS: [CapKey, string][] = [['text', '文本'], ['image', '图片'], ['tool', '工具']]
type DetailDraft = {name:string;endpoint:string;key:string;apiPath:string;modelsPath:string;group:string;apiProtocol:NonNullable<Vendor['apiProtocol']>}

// 1×1 透明 PNG，用来验证模型是否接受图片输入。
const CAP_TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function VendorUsageOptions({usage,onChange}:{usage?:VendorUsage;onChange:(usage:VendorUsage)=>void}){
  const functional=usage==='function'
  return <div className="vendor-config-pair two" role="group" aria-label="供应商用途（单选）">
    <label className="vendor-config-info vendor-config-switch"><span>功能</span><input type="checkbox" checked={functional} onChange={()=>onChange('function')}/></label>
    <label className="vendor-config-info vendor-config-switch"><span>聊天</span><input type="checkbox" checked={!functional} onChange={()=>onChange('chat')}/></label>
  </div>
}


// 中转站余额查询设置：只供中转账本按需查余额，聊天前后不查、差额不记扣费。
// 路径与字段可配置，默认 New API token 用量接口。
function BalanceSettings({vendor,onChange}:{vendor:Vendor;onChange:(balance:BalanceConfig)=>void}){
  const config=vendorBalanceConfig(vendor)
  const patch=(next:Partial<BalanceConfig>)=>onChange({...config,...next})
  // 余额展示与查询收口到公共小手机「中转账本」；这里只留接口配置
  // （账本复用同一份），不再重复查余额。
  return <details className="vendor-balance-settings">
    <summary className="vendor-config-section-title">余额监控配置（查询在中转账本）</summary>
    <label className="vendor-config-info vendor-config-switch"><span>允许中转账本查这家余额</span>
      <input type="checkbox" checked={config.enabled} onChange={e=>patch({enabled:e.target.checked})}/></label>
    {config.enabled&&<>
      <div className="vendor-config-info"><span>余额接口</span>
        <SoftSelect className="vendor-config-select" ariaLabel="余额接口预设" value={config.preset}
          onChange={value=>{const preset=balancePreset(value);patch({preset:preset.id,path:preset.path,field:preset.field,usedField:preset.usedField,divisor:preset.divisor,currency:preset.currency})}}
          options={BALANCE_PRESETS.map(p=>({value:p.id,label:p.label}))}/></div>
      <label className="vendor-field">余额路径<input aria-label="余额接口路径" type="text" autoCapitalize="off" spellCheck={false}
        value={config.path} onChange={e=>patch({path:e.target.value,preset:'custom'})} placeholder="/api/usage/token/"/></label>
      <label className="vendor-field">剩余字段<input aria-label="余额剩余字段" type="text" autoCapitalize="off" spellCheck={false}
        value={config.field} onChange={e=>patch({field:e.target.value,preset:'custom'})} placeholder="data.total_available"/></label>
      <div className="vendor-config-pair two">
        <label className="vendor-field">除数（quota 换算）<input aria-label="余额除数" type="number" min="0" step="any"
          value={config.divisor} onChange={e=>patch({divisor:Math.max(0.000001,Number(e.target.value)||1)})}/></label>
        <label className="vendor-field">币种符号<input aria-label="余额币种" type="text" maxLength={4}
          value={config.currency} onChange={e=>patch({currency:e.target.value})}/></label>
      </div>
      <label className="vendor-field">估算单价（元 / 次，本地估算用）<input aria-label="估算单价" type="number" min="0" step="0.0001"
        value={config.estimatePerCall||''} placeholder="留空记未知"
        onChange={e=>patch({estimatePerCall:Math.max(0,Number(e.target.value)||0)})}/></label>
      <p className="vendor-url-hint">余额与账单在公共小手机「中转账本」看；New API 默认 500000 quota = 1 美元，各站倍率不同就改除数。</p>
    </>}
  </details>
}

export type SubscriptionRow={id:string;channelId:string;label:string;identity?:string;loggedIn:boolean;mergedInto?:string;vendorId?:string;tokenExpiresAt?:string;refreshToken?:string}
const SUB_BRAND:Record<string,string>={gpt:'ChatGPT',grok:'Grok',claude:'Claude',gemini:'Gemini'}
// 辅助便宜槽位（拍板1）：只管后台小活，聊天模型不动。
function AuxSlotPicker({person,vendors}:{person:string;vendors:Vendor[]}){
  const [slot,setSlot]=useState(()=>readAuxiliarySlot(person,localStorage))
  useEffect(()=>{setSlot(readAuxiliarySlot(person,localStorage))},[person])
  // 没 Key 没地址的标不可用不让选（复扫 P1-5），与发送侧解析同口径。
  const options=vendors.filter(vendorAllowsFunction).flatMap(v=>{
    const reason=auxiliaryVendorBlockReason(v)
    return (v.models||[])
      .filter(m=>m.selected&&!m.hidden)
      .map(m=>({value:v.id+'\n'+m.id,
        label:v.name+' · '+(m.name||m.id)+(reason?'（不可用：'+reason+'）':''),
        disabled:!!reason}))
  })
  const current=slot?slot.vendorId+'\n'+slot.model:''
  const check=slot?resolveAuxiliarySlot(slot,vendors):null
  const invalid=!!check?.fallback
  return <div className="vendor-aux-slot">
    <b>后台便宜模型</b>
    <p>夜梦、主页短语、追问判断、查岗这些后台小活走这里；聊天还是用聊天模型，不受影响。</p>
    <SoftSelect ariaLabel="后台便宜模型" value={invalid?'':current}
      options={[{value:'',label:'跟聊天模型（不另设）'},...options]}
      onChange={value=>{
        const next=value?(()=>{const i=value.indexOf('\n');return {vendorId:value.slice(0,i),model:value.slice(i+1)}})():null
        writeAuxiliarySlot(person,next,localStorage);setSlot(next)
      }}/>
    {invalid&&<p className="mcp-error" role="status">原来设的后台模型已失效（{check?.reason}），暂时跟聊天模型。</p>}
  </div>
}
export function ProviderManagement({vendors,setVendors,setModelProfiles,section,onSection,subscriptions,renderSubscriptionAccount,renderSubscriptionAdd,aggregatePage,person,onUnbindVendor,vendorReferences,modelReferences,legacy,onClearLegacy}:{
  vendors:Vendor[]; setVendors:React.Dispatch<React.SetStateAction<Vendor[]>>
  setModelProfiles:React.Dispatch<React.SetStateAction<ModelProfile[]>>
  section:string; onSection:(s:string)=>void
  subscriptions?:SubscriptionRow[]
  renderSubscriptionAccount?:(accountId:string)=>ReactNode
  renderSubscriptionAdd?:(channelId:string)=>ReactNode
  aggregatePage?:ReactNode
  person?:string
  // 切「功能专用」/删供应商/删模型时数全影响（复扫 P1-7），确认后清理。
  onUnbindVendor?:(vendorId:string,mode?:'delete'|'function')=>void
  vendorReferences?:(vendor:Vendor,mode?:'delete'|'function')=>string[]
  modelReferences?:(vendor:Vendor,modelId:string)=>string[]
  legacy?:{model:string;endpoint:string;hasKey:boolean;defaultModelId:string;keyId:string}
  onClearLegacy?:()=>void
}) {
  // 列表 / 新增 / 某家详情各自是一个独立页面（section 驱动），不再在列表下面展开面板。
  // 225 第24条：订阅账号在列表各占一栏（vendor:sub:<id> 详情看额度选模型），
  // +号抽屉的订阅入口只走添加流程（vendor:subadd:<channel>）。
  const subAccountId=section.startsWith('vendor:sub:')?section.slice('vendor:sub:'.length):''
  const subAddChannel=section.startsWith('vendor:subadd:')?section.slice('vendor:subadd:'.length):''
  const showSubscription=!!subAccountId||!!subAddChannel
  const showAggregate=section==='vendor:aggregate'
  const showNew=section==='vendor:add'
  const activeId=section.startsWith('vendor:')&&!showNew&&!showSubscription&&!showAggregate?section.slice('vendor:'.length):''
  const [tab,setTab]=useState<'config'|'model'>('config')
  const subscriptionOrigin=useRef('vendor')
  const dismissAdd=()=>onSection('vendor')
  const [modelSheetOpen,setModelSheetOpen]=useState(false)
  const [modelSheetQuery,setModelSheetQuery]=useState('')
  const [modelEdits,setModelEdits]=useState<ReadonlyMap<string,boolean>>(()=>new Map())
  const [sheetGroupOpen,setSheetGroupOpen]=useState<Record<string,boolean>>({})

  const [batchIds,setBatchIds]=useState<string[]>([])
  const [modelSelectMode,setModelSelectMode]=useState(false)
  const [specTarget,setSpecTarget]=useState('')
  const [addedGroupOpen,setAddedGroupOpen]=useState<Record<string,boolean>>({})
  // 模型测试小卡片：按 文本 / 图片 / 工具 逐项探活，结果直接打勾打叉。
  const [capTest,setCapTest]=useState<{models:string[];results:Record<string,Partial<Record<CapKey,CapResult>>>}|null>(null)
  const [addDrawerOpen,setAddDrawerOpen]=useState(false)
  const [vendorQuery,setVendorQuery]=useState('')
  const [vendorSearchOpen,setVendorSearchOpen]=useState(false)
  const [newKeyVisible,setNewKeyVisible]=useState(false)
  const closeVendorSearch=()=>{setVendorQuery('');setVendorSearchOpen(false)}
  const [providerGroupOpen,setProviderGroupOpen]=useState<Record<string,boolean>>({})
  const [remoteModels,setRemoteModels]=useState<Record<string,string[]>>({})
  const [listStates,setListStates]=useState<Record<string,{loading:boolean;error:string}>>({})
  const modelListRequests=useRef(new Map<string,symbol>())
  const listState=listStates[activeId]??{loading:false,error:''}
  const [detailDraft,setDetailDraft]=useState<Partial<DetailDraft>>({})
  const [detailNotice,setDetailNotice]=useState<{text:string;field?:'name'|'endpoint';error?:boolean}>({text:''})
  const updateDetail=<K extends keyof DetailDraft,>(field:K,value:DetailDraft[K])=>{
    setDetailDraft(old=>({...old,[field]:value}));setDetailNotice({text:''})
  }
  const [keyDraft,setKeyDraft]=useState({label:'',value:''})
  const [showKey,setShowKey]=useState(false)
  const [showBackupKeys,setShowBackupKeys]=useState(false)
  const [addTab,setAddTab]=useState<'openai'|'google'|'claude'>('openai')
  const [newEnabled,setNewEnabled]=useState(true)
  const [newUsage,setNewUsage]=useState<VendorUsage>('chat')
  const [newResponseApi,setNewResponseApi]=useState(false)
  const [newName,setNewName]=useState('')
  const [newKey,setNewKey]=useState('')
  const [newMultiKey,setNewMultiKey]=useState(false)
  const [newExtraKeys,setNewExtraKeys]=useState<Array<{id:string;label:string;value:string;visible:boolean}>>([])
  const [newEndpoint,setNewEndpoint]=useState('')
  const [newApiPath,setNewApiPath]=useState('')
  const [newModelsPath,setNewModelsPath]=useState('')
  const [addNotice,setAddNotice]=useFailureNotice('供应商')
  const closeModelSheet=()=>{setModelSheetOpen(false);setModelEdits(new Map())}
  const sheet=useRef<HTMLElement>(null)
  useDialogLayer(sheet,()=>{
    if(addDrawerOpen)setAddDrawerOpen(false)
    else if(modelSheetOpen)closeModelSheet()
    else if(showNew)dismissAdd()
  },{active:addDrawerOpen||modelSheetOpen||showNew,initialFocus:modelSheetOpen?'input[aria-label="在可用模型中搜索"]':'button',
    overlaySelector:'.vendor-kelivo-sheet-overlay'})
  // 每次改动都基于当前 vendors 算出新数组，再同步模型池；不在 setState updater 里嵌套 setState。
  const currentVendors=useRef(vendors)
  useLayoutEffect(()=>{currentVendors.current=vendors},[vendors])
  const commit=(next:Vendor[])=>{currentVendors.current=next;setVendors(next);setModelProfiles(old=>syncVendorProfiles(next,old))}
  const patch=(id:string,fn:(v:Vendor)=>Vendor)=>commit(currentVendors.current.map(v=>v.id===id?fn(v):v))
  const active=activeId?vendors.find(v=>v.id===activeId):undefined
  const primary=active?.keys.find(k=>k.role==='primary')
  const backupKeys=active?.keys.filter(k=>k.id!==primary?.id)??[]
  // 批量点选：一次 patch 落盘，避免连续 setState 互相覆盖。
  const pickModels=(vendorId:string,ids:string[])=>patch(vendorId,v=>{
    const map=new Map(v.models.map(m=>[m.id,m]))
    for(const id of ids){
      const {pausedSelection:_oldPause,...model}=map.get(id)??{id,name:id}
      map.set(id,{...model,selected:true})
    }
    return {...v,models:[...map.values()]}
  })
  const pickModel=(vendorId:string,modelId:string)=>pickModels(vendorId,[modelId])
  // 已添加列表的「移除」和候选列表的「取消勾选」是不同的操作。
  const unpickModel=(vendorId:string,modelId:string)=>patch(vendorId,v=>({...v,models:v.models.filter(m=>m.id!==modelId)}))
  const detailProtocol=detailDraft.apiProtocol??active?.apiProtocol??(active?.responseApi?'responses':'openai')

  async function saveDetail(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const form=e.currentTarget
    if(!active)return
    const name=(detailDraft.name??active.name).trim()
    const rawEndpoint=(detailDraft.endpoint??active.endpoint).trim()
    const gateway=active.providerType==='antigravity'
    const endpoint=gateway?normalizeAntigravityBaseUrl(rawEndpoint):rawEndpoint
    const invalid=(field:'name'|'endpoint',text:string)=>{
      setDetailNotice({text,error:true,field})
      form.querySelector<HTMLInputElement>(field==='name'?'[aria-label="供应商名称"]':'[aria-label="API Base URL"]')?.focus()
    }
    if(!name){invalid('name','请填写供应商名称。');return}
    if(!rawEndpoint){invalid('endpoint','请填写 API Base URL。');return}
    if(!endpoint){invalid('endpoint',ANTIGRAVITY_GATEWAY_URL_HINT);return}
    const check=validateVendorDraft({name,endpoint,key:detailDraft.key??primary?.value??'',vendors:currentVendors.current,excludeId:active.id})
    if(check.errors.length){invalid(check.errors[0].includes('名称')?'name':'endpoint',check.errors[0]);return}
    const warnings=check.warnings.filter(w=>!w.startsWith('还没填'))
    if(warnings.length&&!await confirmDialog({title:'确认保存',message:warnings.join('\n'),confirmLabel:'仍要保存'}))return
    // Only compose a new configuration for this provider. Existing key IDs,
    // models and overrides are carried through from the latest stored row.
    patch(active.id,v=>{
      const current=v.keys.find(k=>k.role==='primary')
      let keys=v.keys.map(k=>k.role==='primary'&&k.id!==current?.id?{...k,role:'backup' as const}:k)
      if(detailDraft.key!==undefined){
        const value=gateway?normalizeAntigravityToken(detailDraft.key):detailDraft.key
        if(current) keys=keys.map(k=>k.id===current.id?{...k,value}:k)
        else if(value.trim()) keys=[{id:crypto.randomUUID(),label:'主号',role:'primary',value},...keys]
      }
      return {...v,name,endpoint,keys,
        ...(detailDraft.apiPath!==undefined?{apiPath:detailDraft.apiPath}:{}),
        ...(detailDraft.modelsPath!==undefined?{modelsPath:detailDraft.modelsPath.trim()}:{}),
        ...(detailDraft.group!==undefined?{group:detailDraft.group.trim()}:{}),
        ...(detailDraft.apiProtocol!==undefined?{apiProtocol:detailProtocol,responseApi:detailProtocol==='responses',
          providerType:v.providerType==='antigravity'?'antigravity' as const:detailProtocol==='anthropic'?'claude' as const:detailProtocol==='gemini'?'google' as const:'openai' as const}:{})}
    })
    if(endpoint!==active.endpoint||detailDraft.apiProtocol!==undefined||detailDraft.key!==undefined||detailDraft.modelsPath!==undefined){
      invalidateModelList(active.id)
    }
    setDetailDraft({});setDetailNotice({text:'配置已保存。'})
  }

  const addBackupKey=()=>{
    const value=keyDraft.value.trim();if(!value||!active)return
    patch(active.id,v=>({...v,keys:[...v.keys,{id:crypto.randomUUID(),label:keyDraft.label.trim()||'备用 '+(backupKeys.length+1),value,role:'backup'}]}))
    invalidateModelList(active.id)
    setKeyDraft({label:'',value:''})
  }
  const removeManagedKey=(keyId:string)=>{
    if(!active||keyId===primary?.id)return
    patch(active.id,v=>({...v,keys:v.keys.filter(k=>k.id!==keyId)}))
    invalidateModelList(active.id)
  }
  const deleteVendor=async(v:Vendor)=>{
    const refs=vendorReferences?.(v,'delete')||[]
    const ok=await confirmDialog({
      title:'删除供应商',
      message:'删除「'+v.name+'」及其 '+v.keys.length+' 把 Key 和模型？'
        +(refs.length?'\n\n这些地方正在用它，删除后会一并清理引用：\n· '+refs.join('\n· '):'')
        +'\n删除后可重新添加供应商。',
      confirmLabel:'删除',
      danger:true
    })
    if(!ok)return
    invalidateModelList(v.id);commit(currentVendors.current.filter(x=>x.id!==v.id));onUnbindVendor?.(v.id,'delete');backToList()
  }
  // 切用途（拍板8）：切「功能」前弹窗明示哪位助手在用它聊天，
  // 确认后解绑，不再出现以为切了其实还在烧。
  const changeUsage=async(v:Vendor,usage:VendorUsage)=>{
    if(usage===(v.usage??'chat'))return
    if(usage==='function'){
      // 数全聊天侧影响（绑定助手/默认模型/聚合节点），弹窗写明
      // 确认后才解绑、才删聚合节点，行为与弹窗一致（复扫 P1-7）。
      const refs=vendorReferences?.(v,'function')||[]
      if(refs.length&&!await confirmDialog({title:'切成功能专用',
        message:'「'+v.name+'」切成功能专用后不再参与聊天。这些地方正在用它聊天，确认后会一并清理：\n· '
          +refs.join('\n· ')+'\n语音/生图/听觉/后台便宜模型不受影响。',
        confirmLabel:'确认切换并清理'}))return
      patch(v.id,x=>({...x,usage}))
      if(refs.length)onUnbindVendor?.(v.id,'function')
      return
    }
    patch(v.id,x=>({...x,usage}))
  }
  const resetEditUI=()=>{setDetailDraft({});setDetailNotice({text:''});setSpecTarget('');setAddedGroupOpen({});setCapTest(null);setModelSheetQuery('');closeModelSheet();setSheetGroupOpen({});setBatchIds([]);setModelSelectMode(false);setShowKey(false);setShowBackupKeys(false);setKeyDraft({label:'',value:''});setAddTab('openai');setNewKeyVisible(false);setNewEnabled(true);setNewUsage('chat');setNewResponseApi(false)}
  // 返回列表：清掉详情页的临时 UI 状态，页面由 section 决定。
  const backToList=()=>{resetEditUI();onSection('vendor')}
  const presetAddTab=(id:'openai'|'google'|'claude')=>{
    setAddTab(id)
    if(id==='openai'){setNewName('OpenAI');setNewEndpoint('https://api.openai.com/v1')}
    if(id==='google'){setNewName('Gemini');setNewEndpoint('https://generativelanguage.googleapis.com/v1beta')}
    if(id==='claude'){setNewName('Claude');setNewEndpoint('https://api.anthropic.com/v1')}
  }
  const openAdd=(id:'openai'|'google'|'claude'='openai')=>{
    resetEditUI();setAddDrawerOpen(false)
    presetAddTab(id)
    setNewApiPath('');setNewModelsPath('');setAddNotice('');setNewKey('');setNewMultiKey(false);setNewExtraKeys([])
    onSection('vendor:add')
  }
  const openSubscription=(channelId:string)=>{
    // 抽屉入口 = 增加新的订阅账号（添加流程），不是已添加账号的额度页。
    setAddDrawerOpen(false);subscriptionOrigin.current='vendor';onSection('vendor:subadd:'+channelId)
  }
  const openVendorPage=(id:string)=>{
    setTab('config');resetEditUI()
    const keys=vendors.find(v=>v.id===id)?.keys??[]
    setShowBackupKeys(keys.length>1||keys.some(k=>k.role==='backup'))
    onSection('vendor:'+id)
  }
  const addVendor=async(e:FormEvent)=>{
    e.preventDefault()
    const name=newName.trim(),endpoint=newEndpoint.trim()
    const check=validateVendorDraft({name,endpoint,key:newKey,vendors})
    if(check.errors.length){setAddNotice(check.errors[0]);return}
    if(check.warnings.length&&!await confirmDialog({title:'确认添加',message:check.warnings.join('\n'),confirmLabel:'仍要添加'}))return
    setAddNotice('')
    const id='custom-'+Math.random().toString(36).slice(2,10)
    const keyValue=(value:string)=>value.trim()
    const primaryValue=keyValue(newKey)
    const keys=[...(primaryValue?[{id:crypto.randomUUID(),label:'主号',value:primaryValue,role:'primary' as const}]:[]),
      ...(newMultiKey?newExtraKeys.filter(k=>keyValue(k.value)).map((k,i)=>({id:k.id,label:k.label.trim()||('备用 '+(i+1)),value:keyValue(k.value),role:'backup' as const})):[])]
    commit([...vendors,{id,name,endpoint,apiPath:newApiPath.trim(),modelsPath:newModelsPath.trim(),builtin:false,enabled:newEnabled,usage:newUsage,group:'',avatar:'',providerType:addTab,apiProtocol:addTab==='claude'?'anthropic':addTab==='google'?'gemini':newResponseApi?'responses':'openai',responseApi:newResponseApi,promptCacheKey:false,keys,models:[],modelOverrides:{}}] as Vendor[])
    setTab('config');resetEditUI();setShowBackupKeys(newMultiKey)
    setNewName('');setNewKey('');setNewMultiKey(false);setNewExtraKeys([]);setNewEndpoint('');setNewApiPath('');setNewModelsPath('');setNewEnabled(true);setNewResponseApi(false)
    onSection('vendor:'+id)
  }
  // 只向「当前这一家」的接口拉模型，用备用优先的第一把有效 Key。
  function invalidateModelList(id:string){
    modelListRequests.current.delete(id)
    setRemoteModels(old=>Object.fromEntries(Object.entries(old).filter(([key])=>key!==id)))
    setListStates(old=>Object.fromEntries(Object.entries(old).filter(([key])=>key!==id)))
  }
  const fetchRemote=async(v:Vendor):Promise<string[]>=>{
    const request=Symbol(v.id)
    modelListRequests.current.set(v.id,request)
    const isCurrent=()=>modelListRequests.current.get(v.id)===request
    const setListState=(state:{loading:boolean;error:string})=>{
      if(isCurrent())setListStates(old=>({...old,[v.id]:state}))
    }
    const keys=[...new Set(orderedKeys(v.keys).map(k=>k.value).filter(Boolean))]
    if(!v.endpoint.trim()){setListState({loading:false,error:'请先填写 API Base URL。'});return []}
    if(!keys.length){setListState({loading:false,error:'请先在「配置」里填写 API Key。'});return []}
    setListState({loading:true,error:''})
    try{
      // 多 Key 统一顺序（并12）：备用先试，额度/鉴权/限流换下一把再报。
      let d:any=null
      for(let i=0;i<keys.length;i++){
        const r=await apiFetch('/api/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:v.endpoint.trim(),apiKey:keys[i],modelsUrl:modelListUrl(v),providerProtocol:v.apiProtocol})})
        d=await r.json().catch(()=>({}))
        if(r.ok)break
        if(i+1>=keys.length||!isRetryableKeyStatus(r.status))throw new Error(d?.error||('HTTP '+r.status))
      }
      const ids=Array.isArray(d?.models)?d.models.filter((x:unknown)=>typeof x==='string'&&x.trim()).map((x:string)=>x.trim()):[]
      if(!ids.length)throw new Error('该网址没有返回可用模型，可手动输入模型名。')
      const unique=[...new Set<string>(ids)]
      if(!isCurrent())return []
      setRemoteModels(m=>({...m,[v.id]:unique}))
      setListState({loading:false,error:''})
      return unique
    }catch(e){let message=e instanceof Error?e.message:'获取模型失败';if(v.providerType==='antigravity')for(const k of keys)message=message.split(k).join('[已隐藏]');setListState({loading:false,error:message});return []}
  }
  // 排序：只在自己所属的分组里和相邻项交换，跨组不会因为点一下就把供应商挪组。
  const moveVendor=(id:string,dir:-1|1)=>{
    const target=vendors.find(v=>v.id===id); if(!target) return
    const group=target.group||''
    const same=vendors.filter(v=>(v.group||'')===group)
    const from=same.findIndex(v=>v.id===id), to=from+dir
    if(from<0||to<0||to>=same.length) return
    const a=same[from], b=same[to]
    const next=[...vendors]
    const ia=next.findIndex(v=>v.id===a.id), ib=next.findIndex(v=>v.id===b.id)
    next[ia]=b; next[ib]=a
    commit(next)
  }
  // 模型测试：文本 / 图片 / 工具 三项真打请求，结果进小卡片（✓ / ✗）。
  const capPatch=(model:string,key:CapKey,value:CapResult)=>setCapTest(old=>{
    if(!old) return old
    return {...old,results:{...old.results,[model]:{...(old.results[model]||{}),[key]:value}}}
  })
  const capRequest=async(v:Vendor,model:string,extra:Record<string,unknown>,label='文本')=>{
    // 能力试测真打请求也入账（补27），标试测；失败已烧同样记。
    const recordTrial=(ok:boolean,status:number|undefined,usage:any)=>{
      if(!person)return
      try{recordMediaUsage(localStorage,person,{at:new Date().toISOString(),model,vendorId:v.id,vendor:v.name,
        site:usageSite(v.endpoint||''),subscription:false,kind:'auxiliary',trigger:'模型能力测试 · '+label,
        trial:true,ok,failed:!ok,status:status||undefined,
        promptTokens:usage?.prompt_tokens??usage?.input_tokens,
        completionTokens:usage?.completion_tokens??usage?.output_tokens,
        cachedTokens:usage?.prompt_tokens_details?.cached_tokens??usage?.cached_tokens})}catch{}
    }
    const keys=[...new Set(orderedKeys(v.keys).map(k=>k.value).filter(Boolean))]
    if(!v.endpoint.trim()) throw new Error('缺少 API 地址')
    if(!keys.length) throw new Error('缺少 API Key')
    const ac=new AbortController()
    const timer=window.setTimeout(()=>ac.abort(),25000)
    let r:Response|null=null,text=''
    try{
      for(let i=0;i<keys.length;i++){
        try{
          r=await apiFetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},signal:ac.signal,body:JSON.stringify({endpoint:v.endpoint.trim(),apiKey:keys[i],apiKeys:keys.slice(i),...(v.providerType==='antigravity'?{chatUrl:chatRequestUrl(v)}:{}),...(v.apiProtocol&&v.apiProtocol!=='openai'?{providerProtocol:v.apiProtocol}:{}),body:{model,stream:false,...extra}})})
        }catch(e){
          if(i+1<keys.length&&!ac.signal.aborted)continue
          recordTrial(false,undefined,undefined)
          throw new Error(e instanceof Error&&/abort|中断|超时/.test(e.message)?'超时，没等到响应':(e instanceof Error?e.message:'请求失败'))
        }
        text=await r.text()
        if(r.ok)break
        if(i+1<keys.length&&isRetryableKeyStatus(r.status))continue
        recordTrial(false,r.status,undefined)
        let msg=text
        try{const d=JSON.parse(text);msg=(d&&d.error)||text}catch{}
        throw new Error(String(msg).replace(/^上游返回\s*/,'').slice(0,80))
      }
    }finally{window.clearTimeout(timer)}
    if(!r)throw new Error('请求失败')
    try{recordTrial(true,r.status,JSON.parse(text)?.usage)}catch{recordTrial(true,r.status,undefined)}
    return text
  }
  const capJson=(text:string):any=>{try{return JSON.parse(text)}catch{return null}}
  const runCapTest=async(v:Vendor,ids:string[])=>{
    if(!ids.length) return
    const blank:Record<string,Partial<Record<CapKey,CapResult>>>={}
    for(const id of ids) blank[id]={text:{state:'run',note:''},image:{state:'run',note:''},tool:{state:'run',note:''}}
    setCapTest({models:ids,results:blank})
    for(const id of ids){
      try{
        const text=await capRequest(v,id,{messages:[{role:'user',content:'连通性测试，只回复两个字：可用'}],max_tokens:16},'文本')
        const d=capJson(text)
        if(d&&!Array.isArray(d.choices)&&!d.content) throw new Error('返回格式不认识')
        if(!d&&!/choices|content/.test(text)) throw new Error('返回格式不认识')
        capPatch(id,'text',{state:'ok',note:''})
      }catch(e){capPatch(id,'text',{state:'fail',note:e instanceof Error?e.message:'请求失败'})}
      try{
        const imageText=await capRequest(v,id,{messages:[{role:'user',content:[{type:'text',text:'这张图是什么颜色？用一个词回答'},{type:'image_url',image_url:{url:CAP_TINY_PNG}}]}],max_tokens:24},'图片')
        // 图片项查返回内容（修35）：网关忽略图片只回空/套话不算通过。
        const imageData=capJson(imageText)
        const imageContent=imageData?.choices?.[0]?.message?.content??imageData?.content??''
        const imageWords=typeof imageContent==='string'?imageContent:Array.isArray(imageContent)?imageContent.map((x:any)=>x?.text||'').join(''):''
        if(!imageWords.trim())throw new Error('返回里没有对图片的回答，可能忽略了图片')
        capPatch(id,'image',{state:'ok',note:''})
      }catch(e){capPatch(id,'image',{state:'fail',note:e instanceof Error?e.message:'不支持图片输入'})}
      try{
        const text=await capRequest(v,id,{messages:[{role:'user',content:'现在几点？必须调用 get_time 工具，不要直接回答。'}],max_tokens:80,tools:[{type:'function',function:{name:'get_time',description:'返回当前时间',parameters:{type:'object',properties:{},required:[]}}}]},'工具')
        const d=capJson(text)
        const calls=d&&d.choices&&d.choices[0]&&d.choices[0].message&&d.choices[0].message.tool_calls
        if(Array.isArray(calls)&&calls.length) capPatch(id,'tool',{state:'ok',note:''})
        else capPatch(id,'tool',{state:'fail',note:'未返回工具调用'})
      }catch(e){capPatch(id,'tool',{state:'fail',note:e instanceof Error?e.message:'请求失败'})}
    }
  }
  const removeSelected=async(v:Vendor)=>{
    if(!batchIds.length) return
    const impacts=batchIds.flatMap(id=>(modelReferences?.(v,id)||[]).map(ref=>'「'+id+'」：'+ref))
    const ok=await confirmDialog({title:'删除模型',
      message:'从「'+v.name+'」移除 '+batchIds.length+' 个模型？之后可以重新获取再添加。'
        +(impacts.length?'\n\n这些地方正在用它们，删除后会停用或改走兜底：\n· '+impacts.join('\n· '):''),
      confirmLabel:'删除',danger:true})
    if(!ok) return
    patch(v.id,x=>({...x,models:x.models.filter(m=>!batchIds.includes(m.id))}))
    setBatchIds([]);setModelSelectMode(false)
  }
  const remoteIds=active?(remoteModels[active.id]||[]):[]
  const pickedModels=active?active.models.filter(m=>m.selected):[]
  const modelNames=new Map(active?.models.map(m=>[m.id,m.name]))
  const manageableModels=pickedModels.filter(m=>!m.hidden).map(m=>m.id)
  const batchIsFull=summarizeModelSelection(manageableModels,id=>batchIds.includes(id)).all
  const batchAction=batchIsFull?'全取消':'全选'
  const savedSelection=new Set(pickedModels.map(m=>m.id))
  const isModelSelected=(id:string)=>modelEdits.get(id)??savedSelection.has(id)
  const sheetGroups=useMemo(()=>modelSheetOpen?groupModelsByName(visibleVendorModelIds([...remoteIds,...modelEdits.keys()],active?.models??[],modelSheetQuery)):[]
    ,[modelSheetOpen,remoteIds,modelEdits,active?.models,modelSheetQuery])
  // A collapsed group is not on screen. It retains its draft selection and
  // has its own explicitly labeled toggle, but is outside the global toggle.
  const visibleModels=sheetGroups.flatMap(group=>sheetGroupOpen[group.id]?[]:group.models)
  const visibleSelection=summarizeModelSelection(visibleModels,isModelSelected)
  const changeSelection=(ids:string[],checked?:boolean)=>setModelEdits(edits=>changeModelSelection(edits,savedSelection,ids,checked))
  const saveModelSheet=()=>{
    if(!active||!modelEdits.size)return
    patch(active.id,v=>({...v,models:applyVendorModelSelection(v.models,modelEdits)}))
    closeModelSheet()
  }
  const requestUrlPreview=!newEndpoint.trim()?'':addTab==='google' ? (newEndpoint.trim().replace(/\/+$/,'')+'/models/{模型}:streamGenerateContent') : addTab==='claude' ? (newEndpoint.trim().replace(/\/+$/,'')+'/messages') : newResponseApi ? (newEndpoint.trim().replace(/\/+$/,'')+'/responses') : chatRequestUrl({endpoint:newEndpoint,apiPath:newApiPath})

  const [showHidden,setShowHidden]=useState(false)
  const [showMore,setShowMore]=useState(false)
  // 模型卡片：点一下进设置，长按进多选。长按用 pointer 计时，松手/移出/取消都清掉。
  // 长按触发后浏览器还会补一个 click，用触发时间戳把它吞掉，避免刚进多选就被反选。
  const pressTimer=useRef<number|null>(null)
  const pressAt=useRef(0)
  const clearPress=()=>{if(pressTimer.current!==null){window.clearTimeout(pressTimer.current);pressTimer.current=null}}
  const startPress=(id:string)=>{
    if(modelSelectMode) return
    clearPress()
    pressTimer.current=window.setTimeout(()=>{pressTimer.current=null;pressAt.current=Date.now();setModelSelectMode(true);setBatchIds([id])},480)
  }
  const tapModel=(id:string)=>{
    if(Date.now()-pressAt.current<700) return
    if(modelSelectMode){setBatchIds(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]);return}
    setSpecTarget(id)
  }
  const isList=!showNew&&!showSubscription&&!showAggregate&&!active
  useLayoutEffect(()=>{
    if (showNew||(!showSubscription&&!showAggregate&&!active)||modelSheetOpen||specTarget||capTest||modelSelectMode) return
    return pushBackHandler(()=>{
      if(showSubscription) onSection(subscriptionOrigin.current)
      else if(showAggregate) onSection('vendor')
      else if(active){resetEditUI();onSection('vendor')}
      else backToList()
      return true
    })
  },[section,modelSheetOpen,specTarget,capTest,modelSelectMode])
  useEffect(()=>{
    if(!modelSelectMode)return
    return pushBackHandler(()=>{setModelSelectMode(false);setBatchIds([]);return true})
  },[modelSelectMode])
  useEffect(()=>isList&&vendorSearchOpen?pushBackHandler(()=>{closeVendorSearch();return true}):undefined,[isList,vendorSearchOpen])
  useEffect(()=>addDrawerOpen?pushBackHandler(()=>{setAddDrawerOpen(false);return true}):undefined,[addDrawerOpen])
  const actionHost=document.getElementById('vendor-detail-top-actions')
  const detailActions=active?<div className="vendor-detail-top-actions">
    <button data-icon-action="" type="button" aria-label={active.hidden?'取消隐藏供应商':'隐藏供应商'} title={active.hidden?'取消隐藏':'隐藏'} aria-pressed={active.hidden===true}
      onClick={()=>patch(active.id,x=>({...x,hidden:!x.hidden}))}>{active.hidden?<IconEyeOff size={16}/>:<IconEye size={16}/>}</button>
    <button data-icon-action="" type="button" aria-label="删除供应商" title="删除供应商" onClick={()=>void deleteVendor(active)}><IconTrash size={16}/></button>
  </div>:null
  return <div className="vendor-center" data-model-dock={!!active&&tab==='model'||undefined}>
    {isList&&<>
      <div className="vendor-kelivo-list-head">

        <div className="vendor-kelivo-head-actions">
          <button data-icon-action="" type="button" className="vendor-head-search" aria-label={vendorSearchOpen?'关闭供应商搜索':'搜索供应商'} aria-expanded={vendorSearchOpen}
            onClick={()=>vendorSearchOpen?closeVendorSearch():setVendorSearchOpen(true)}><IconSearch size={16}/></button>
          <button data-icon-action="" type="button" className="vendor-head-add" aria-label="添加供应商" onClick={()=>setAddDrawerOpen(true)}><IconPlus className="ui-icon-inline" size={14}/></button>
          <button data-icon-action="" type="button" className={'vendor-head-hide'+(showHidden?' on':'')} aria-pressed={showHidden} aria-label="显示隐藏供应商" onClick={()=>setShowHidden(v=>!v)}>{showHidden?<IconEyeOff size={16}/>:<IconEye size={16}/>}</button>
        </div>
      </div>
      {!!person&&<AuxSlotPicker person={person} vendors={vendors}/>}
      {legacy&&(legacy.model||legacy.endpoint||legacy.hasKey||legacy.defaultModelId||legacy.keyId)&&<div className="vendor-legacy-box">
        <b>旧配置还在</b>
        <p>当前助手留着旧写法{legacy.model?'（模型 '+legacy.model+'）':''}{legacy.endpoint?'（地址 '+legacy.endpoint+'）':''}{legacy.hasKey?'（旧 Key 已保存，不显示）':''}。新绑定失效时它会偷偷兜底烧钱；不用了就清掉，之后只认供应商绑定。</p>
        {onClearLegacy&&<button type="button" onClick={()=>void confirmDialog({title:'清理旧配置',message:'清掉当前助手的旧模型/地址/Key 和默认模型？供应商与聊天记录不受影响。',confirmLabel:'清理',danger:true}).then(ok=>{if(ok)onClearLegacy()})}>清理旧配置</button>}
      </div>}
      {vendorSearchOpen&&<div className="vendor-kelivo-search vendor-list-search"><span aria-hidden="true"><IconSearch size={15}/></span><input autoFocus aria-label="搜索供应商" placeholder="搜索供应商或分组" value={vendorQuery} onChange={e=>setVendorQuery(e.target.value)}/>{!!vendorQuery&&<button data-icon-action="" type="button" aria-label="清除搜索" onClick={()=>setVendorQuery('')}><IconClose size={15}/></button>}</div>}
      <div className="vendor-kelivo-provider-list" aria-label="供应商列表">
        {(()=>{
          const q=vendorQuery.trim().toLowerCase()
          const match=(v:Vendor)=>!q||v.name.toLowerCase().includes(q)||(v.group||'').toLowerCase().includes(q)
          const subOwned=new Set((subscriptions||[]).filter(a=>!a.mergedInto).map(a=>a.vendorId))
          const visibleVendors=showHidden?[]:vendors.filter(match).filter(v=>!v.hidden&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId&&!subOwned.has(v.id))
          const hiddenVendors=showHidden?vendors.filter(match).filter(v=>v.hidden&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId&&!subOwned.has(v.id)):[]
          const map=new Map<string,Vendor[]>()
          for(const v of visibleVendors){const key=v.group||'';if(!map.has(key))map.set(key,[]);map.get(key)!.push(v)}
          const entries=[...map.entries()].sort((a,b)=>!a[0]?1:!b[0]?-1:0)
          const row=(v:Vendor)=>{
            const off=v.enabled===false
            const status=off?['禁用','off']:['启用','on']
            return <button type="button" className={'vendor-kelivo-provider-row'+(off?' off':'')} key={v.id} onClick={()=>openVendorPage(v.id)}>
              <span className="vendor-kelivo-provider-info"><b>{v.name}</b></span>
              <span className={'vendor-kelivo-provider-status '+status[1]}>{status[0]}</span><IconChevronRight size={14}/>
            </button>
          }
          const subRows=(subscriptions||[]).filter(a=>!a.mergedInto&&(!q||(SUB_BRAND[a.channelId]||a.label).toLowerCase().includes(q)||a.label.toLowerCase().includes(q)))
          return <>
            {!showHidden&&subRows.length>0&&<div className="vendor-kelivo-provider-group vendor-subscription-group">
              {subRows.map(a=>{
                const brand=SUB_BRAND[a.channelId]||a.label
                const sameChannel=subRows.filter(x=>x.channelId===a.channelId).length>1
                const sub=subscriptionLoginState(a).label
                return <button type="button" className="vendor-kelivo-provider-row vendor-subscription-row" key={a.id}
                  onClick={()=>onSection('vendor:sub:'+a.id)}>
                  <span className="vendor-kelivo-provider-info vendor-subscription-info">
                    <b>{brand}{sameChannel?' · '+a.label:''}</b>
                    <span className="vendor-subscription-tag">订阅</span>
                  </span>
                  <span className="vendor-kelivo-provider-status vendor-subscription-quota">{sub}</span>
                  <IconChevronRight size={14}/>
                </button>
              })}
            </div>}
            {showHidden&&<div className="vendor-kelivo-provider-group vendor-hidden-group">
              {hiddenVendors.length===0?<p className="muted vendor-kelivo-empty-hint">还没有隐藏的供应商。进入某家供应商详情，打开「隐藏」后就会出现在这里。</p>:hiddenVendors.map(row)}
            </div>}
            {entries.map(([group,list])=>{
              const key=group||'_ungrouped'
              const collapsed=providerGroupOpen[key]===true
              return <div className="vendor-kelivo-provider-group" key={key}>
                {!!group&&<button type="button" className="vendor-kelivo-provider-group-head" aria-expanded={!collapsed} onClick={()=>setProviderGroupOpen(v=>({...v,[key]:!collapsed}))}><QjChevron leading open={!collapsed}/><b className="qj-disclosure-label">{group}</b><small>{list.length}</small></button>}
                {!collapsed&&list.map(row)}
              </div>
            })}

          </>
        })()}
      </div>
      {(()=>{const q=vendorQuery.trim().toLowerCase()
        const match=(v:Vendor)=>!q||v.name.toLowerCase().includes(q)||(v.group||'').toLowerCase().includes(q)
        const subOwned=new Set((subscriptions||[]).filter(a=>!a.mergedInto).map(a=>a.vendorId))
        const shown=showHidden
          ?vendors.filter(v=>match(v)&&v.hidden&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId&&!subOwned.has(v.id)).length
          :vendors.filter(v=>match(v)&&!v.hidden&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId&&!subOwned.has(v.id)).length
            +(subscriptions||[]).filter(a=>!a.mergedInto&&(!q||(SUB_BRAND[a.channelId]||a.label).toLowerCase().includes(q)||a.label.toLowerCase().includes(q))).length
        if(shown||showHidden)return null
        return <p className="muted vendor-kelivo-empty-hint">{q?'没有匹配的供应商，换个关键词试试。':vendors.length?'供应商都隐藏了，点右上角眼睛看隐藏的。':'还没有供应商，点右上角 + 添加第一家。'}</p>})()}
    </>}

{addDrawerOpen&&<div className="vendor-kelivo-sheet-overlay vendor-add-overlay" role="presentation" onClick={()=>setAddDrawerOpen(false)}>
      <section className="vendor-kelivo-sheet vendor-add-drawer" ref={sheet} tabIndex={-1} role="dialog" aria-modal="true" aria-label="添加供应商" onClick={e=>e.stopPropagation()}>
        <div className="vendor-kelivo-sheet-grip"/>
        <h3 className="vendor-add-drawer-head">添加供应商</h3>
        {([['openai','OpenAI',IconChat],['google','Google',IconStar],['claude','Claude',IconSparkles]] as const).map(([id,label,Icon])=>
          <button type="button" key={id} className="vendor-add-drawer-row" onClick={()=>openAdd(id)}>
            <Icon size={16}/><span>{label}</span><IconChevronRight size={14}/></button>)}
        <p className="vendor-add-drawer-group">订阅模式</p>
        {([['gpt','ChatGPT 订阅',IconChat],['grok','Grok 订阅',IconStar]] as const).map(([id,label,Icon])=>
          <button type="button" key={id} className="vendor-add-drawer-row" onClick={()=>openSubscription(id)}>
            <Icon size={16}/><span>{label}</span><IconChevronRight size={14}/></button>)}
        {([['claude','Claude',IconSparkles],['google','Gemini',IconStar]] as const).map(([id,label,Icon])=>
          <button type="button" key={id} className="vendor-add-drawer-row" onClick={()=>openAdd(id)}>
            <Icon size={16}/><span>{label} <small>用 API Key 接入，不走订阅登录</small></span><IconChevronRight size={14}/></button>)}
        {aggregatePage&&<>
          <p className="vendor-add-drawer-group">线路</p>
          <button type="button" className="vendor-add-drawer-row" onClick={()=>{setAddDrawerOpen(false);onSection('vendor:aggregate')}}>
            <IconRefresh size={16}/><span>聚合线路 <small>多家按顺序切换</small></span><IconChevronRight size={14}/></button>
        </>}
      </section>
    </div>}

    {subAccountId&&<section className="vendor-subscription-page">{renderSubscriptionAccount?.(subAccountId)}</section>}
    {subAddChannel&&<section className="vendor-subscription-page">{renderSubscriptionAdd?.(subAddChannel)}</section>}
    {showAggregate&&<section className="vendor-aggregate-page">{aggregatePage}</section>}



    {showNew&&<div className="vendor-kelivo-sheet-overlay vendor-add-overlay" role="presentation" onClick={dismissAdd}>
      <section className="vendor-kelivo-sheet vendor-add-sheet" ref={sheet} tabIndex={-1} role="dialog" aria-modal="true" aria-label="添加供应商" onClick={e=>e.stopPropagation()}>
        <div className="vendor-kelivo-sheet-grip"/>
        <header className="vendor-add-head"><button data-icon-action="" type="button" aria-label="返回" onClick={dismissAdd}><IconClose size={15}/></button><b>添加供应商</b><span aria-hidden="true"/></header>
        <div className="vendor-add-tabs" role="tablist" aria-label="供应商类型">
          {([['openai','OpenAI'],['google','Google'],['claude','Claude']] as const).map(([id,label])=>(
            <button type="button" key={id} role="tab" aria-selected={addTab===id} className={addTab===id?'active':''} onClick={()=>{
              if(addTab!==id)presetAddTab(id)
            }}>{label}</button>))}
        </div>
        {<form className="vendor-add-form" onSubmit={addVendor}>
          <div className="vendor-config-pair two">
          <label className="vendor-config-info vendor-config-switch"><span>启用</span><input type="checkbox" checked={newEnabled} onChange={e=>setNewEnabled(e.target.checked)}/></label>
          <label className="vendor-config-info vendor-config-switch"><span>多 Key 模式</span><input type="checkbox" checked={newMultiKey} onChange={e=>{setNewMultiKey(e.target.checked);if(e.target.checked&&newExtraKeys.length===0)setNewExtraKeys([{id:crypto.randomUUID(),label:'',value:'',visible:false}])}}/></label>
          </div>
          <VendorUsageOptions usage={newUsage} onChange={setNewUsage}/>
          {addTab==='openai'&&<label className="vendor-config-info vendor-config-switch"><span>Response API <small>使用 /responses 端点</small></span><input type="checkbox" checked={newResponseApi} onChange={e=>setNewResponseApi(e.target.checked)}/></label>}
          <label className="vendor-field">名称<input aria-label="供应商名称" value={newName} onChange={e=>setNewName(e.target.value)} placeholder="例如 OpenAI"/></label>
          <label className="vendor-field">主号 API Key <div className="key-input-row"><MaskedInput aria-label="API Key" revealed={newKeyVisible} value={newKey} onChange={e=>setNewKey(e.target.value)} placeholder="输入 API Key"/><button data-icon-action="" className="paste-key-btn key-eye-btn" type="button" aria-label={newKeyVisible?'隐藏 Key':'显示 Key'} onClick={()=>setNewKeyVisible(v=>!v)}>{newKeyVisible?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button></div></label>
          <label className="vendor-field">API Base URL<input aria-label="API Base URL" value={newEndpoint} onChange={e=>setNewEndpoint(e.target.value)} placeholder="https://…/v1"/></label>
          <p className="vendor-url-hint">请求地址 <b>{requestUrlPreview||'填写 Base URL 后显示'}</b></p>
          {addTab==='openai'&&!newResponseApi&&<label className="vendor-field">API 路径<input aria-label="API 路径" value={newApiPath} onChange={e=>setNewApiPath(e.target.value)} placeholder={DEFAULT_API_PATH}/></label>}
          <label className="vendor-field">模型列表路径<input aria-label="模型列表路径" value={newModelsPath} onChange={e=>setNewModelsPath(e.target.value)} placeholder="留空自动推导，如 /models"/></label>
          {!!addNotice&&<p className="mcp-error" role="alert">{addNotice}</p>}
          {newMultiKey&&<div className="vendor-inline-keys">
            {newExtraKeys.map((k,i)=><div className="vendor-key-manager-row" key={k.id}>
              <div className="vendor-key-manager-row-head">
                <input aria-label={'备用 Key '+(i+1)+' 备注'} value={k.label} onChange={e=>setNewExtraKeys(a=>a.map(x=>x.id===k.id?{...x,label:e.target.value}:x))} placeholder="备注名"/>
                <span className="vendor-key-role-label">备用 {i+1}</span>
              </div>
              <div className="key-input-row vendor-managed-key-input">
                <MaskedInput aria-label={'备用 API Key '+(i+1)} revealed={k.visible} value={k.value} onChange={e=>setNewExtraKeys(a=>a.map(x=>x.id===k.id?{...x,value:e.target.value}:x))} placeholder="输入 API Key"/>
                <button data-icon-action="" type="button" className="paste-key-btn key-eye-btn" aria-label={k.visible?'隐藏 Key':'显示 Key'} onClick={()=>setNewExtraKeys(a=>a.map(x=>x.id===k.id?{...x,visible:!x.visible}:x))}>{k.visible?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button>
                <button data-icon-action="" type="button" className="vendor-managed-key-remove" aria-label="删除备用 Key" onClick={()=>setNewExtraKeys(a=>a.filter(x=>x.id!==k.id))}><IconClose size={15}/></button>
              </div>
            </div>)}
            <button data-icon-action="" type="button" className="vendor-add-key" aria-label="添加一把 Key" onClick={()=>setNewExtraKeys(a=>[...a,{id:crypto.randomUUID(),label:'',value:'',visible:false}])}><IconPlus size={15}/></button>
          </div>}
          <button type="submit" className="vendor-submit"><IconPlus className="ui-icon-inline" size={14}/> 添加</button>
        </form>}
      </section>
    </div>}

    {active&&<section className="vendor-page">
      {detailActions&&(actionHost?createPortal(detailActions,actionHost):detailActions)}
      <div className="vendor-card open" key={active.id}>
      <div className="vendor-tabs" role="tablist" aria-label="供应商设置">
        <button type="button" role="tab" aria-selected={tab==='config'} className={tab==='config'?'active':''} onClick={()=>{setTab('config');setModelSelectMode(false);setBatchIds([])}}>配置</button>
        <button type="button" role="tab" aria-selected={tab==='model'} className={tab==='model'?'active':''} onClick={()=>{setTab('model');setModelSelectMode(false);setBatchIds([])}}>模型</button>
      </div>

      {tab==='config'&&<div className="vendor-card-body vendor-config-kelivo">
        <div className="vendor-config-hero"><b>接口协议</b>{active.providerType==='antigravity'?<span>OpenAI 兼容 · Antigravity 网关</span>:<SoftSelect className="vendor-config-select" ariaLabel="接口协议" value={detailProtocol} onChange={v=>updateDetail('apiProtocol',v as DetailDraft['apiProtocol'])} options={[{value:'openai',label:'OpenAI 兼容'},{value:'responses',label:'OpenAI Responses'},{value:'anthropic',label:'Claude Messages'},{value:'gemini',label:'Gemini 原生'}]}/>}</div>
        <div className="vendor-config-menu">
          <div className="vendor-config-pair two">
            <label className="vendor-config-info vendor-config-switch"><span>启用</span><input type="checkbox" checked={active.enabled!==false} onChange={e=>patch(active.id,x=>({...x,enabled:e.target.checked}))}/></label>
            <label className="vendor-config-info vendor-config-switch"><span>备用 Key</span><input type="checkbox" checked={showBackupKeys} onChange={e=>setShowBackupKeys(e.target.checked)}/></label>
          </div>
          <VendorUsageOptions usage={active.usage} onChange={usage=>void changeUsage(active,usage)}/>
          {showBackupKeys&&<div className="vendor-inline-keys">
            {backupKeys.length===0?<p className="vendor-inline-empty">还没有备用 Key。</p>:backupKeys.map((k,index)=><div className="vendor-key-manager-row" key={k.id}>
              <div className="vendor-key-manager-row-head">
                <input aria-label="Key 备注名" value={k.label} onChange={e=>patch(active.id,v=>({...v,keys:v.keys.map(x=>x.id===k.id?{...x,label:e.target.value}:x)}))} placeholder="备注名"/>
                <span className="vendor-key-role-label">备用 {index+1}</span>
              </div>
              <div className="key-input-row vendor-managed-key-input">
                <MaskedInput aria-label={'备用 API Key '+(index+1)} revealed={showKey} value={k.value} onChange={e=>{patch(active.id,v=>({...v,keys:v.keys.map(x=>x.id===k.id?{...x,value:e.target.value}:x)}));invalidateModelList(active.id)}} placeholder="输入 API Key"/>
                <button data-icon-action="" type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(v=>!v)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button>
                <button data-icon-action="" type="button" className="vendor-managed-key-remove" aria-label="删除这把 Key" onClick={()=>void confirmDialog({title:'删除 API Key',message:'确定删除这把 Key？',confirmLabel:'删除',danger:true}).then(ok=>{if(ok)removeManagedKey(k.id)})}><IconClose size={15}/></button>
              </div>
            </div>)}
            <form className="vendor-key-add-card inline" onSubmit={e=>{e.preventDefault();addBackupKey()}}>
              <b>添加备用 Key</b>
              <div className="vendor-key-add-meta">
                <input aria-label="新 Key 备注名" value={keyDraft.label} onChange={e=>setKeyDraft(v=>({...v,label:e.target.value}))} placeholder="备注名"/>
              </div>
              <div className="key-input-row vendor-managed-key-input">
                <MaskedInput aria-label="新备用 API Key" revealed={showKey} value={keyDraft.value} onChange={e=>setKeyDraft(v=>({...v,value:e.target.value}))} placeholder="输入 API Key"/>
                <button data-icon-action="" type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(v=>!v)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button>
              </div>
              <button type="submit" className="vendor-submit" disabled={!keyDraft.value.trim()}><IconPlus className="ui-icon-inline" size={14}/> 添加备用 Key</button>
            </form>
          </div>}
          <button type="button" className="vendor-config-more-head" aria-expanded={showMore} onClick={()=>setShowMore(v=>!v)}><span className="qj-disclosure-label">其他设置</span><QjChevron open={showMore}/></button>
          {showMore&&<>
            <label className="vendor-config-info vendor-config-switch"><span>发送会话缓存键 <small>OpenAI prompt_cache_key</small></span><input type="checkbox" checked={!!active.promptCacheKey} onChange={e=>patch(active.id,x=>({...x,promptCacheKey:e.target.checked}))}/></label>
            <p className="vendor-url-hint">{KEY_ORDER_NOTE}</p>
            <div className="vendor-config-info"><span>在列表中的位置</span><span className="vendor-sort-btns">
              <button data-icon-action="" type="button" aria-label={'上移 '+active.name} onClick={()=>moveVendor(active.id,-1)}><IconArrowUp size={14}/></button>
              <button data-icon-action="" type="button" aria-label={'下移 '+active.name} onClick={()=>moveVendor(active.id,1)}><IconArrowDown size={14}/></button></span></div>
          </>}
        </div>
        <div className="vendor-config-section-title">连接设置</div>
        <form className="vendor-config-fields" noValidate onSubmit={saveDetail}>
          <label className="vendor-field">名称<input aria-label="供应商名称" value={detailDraft.name??active.name}
            aria-invalid={detailNotice.field==='name'||undefined} aria-describedby={detailNotice.field==='name'?'vendor-detail-notice':undefined}
            onChange={e=>updateDetail('name',e.target.value)} placeholder="供应商名称"/></label>
          <label className="vendor-field">主号 API Key <div className="vendor-key-input"><MaskedInput aria-label="API Key" revealed={showKey}
            value={detailDraft.key??primary?.value??''} onChange={e=>updateDetail('key',e.target.value)}
            placeholder={active.providerType==='antigravity'?'输入网关 Token / Key':'输入 API Key'}/><button data-icon-action="" type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(s=>!s)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button></div></label>
          <label className="vendor-field">API Base URL<input aria-label="API Base URL" type="url" autoCapitalize="off" spellCheck={false}
            aria-invalid={detailNotice.field==='endpoint'||undefined} aria-describedby={detailNotice.field==='endpoint'?'vendor-detail-notice':undefined}
            value={detailDraft.endpoint??active.endpoint} onChange={e=>updateDetail('endpoint',e.target.value)}
            placeholder={active.providerType==='antigravity'?'请输入你的网关 Base URL':'https://api.example.com/v1'}/></label>
          {active.providerType!=='antigravity'&&detailProtocol==='openai'&&<label className="vendor-field">API 路径<input aria-label="API 路径" type="text" autoCapitalize="off" spellCheck={false} value={detailDraft.apiPath??active.apiPath??''} onChange={e=>updateDetail('apiPath',e.target.value)} placeholder={DEFAULT_API_PATH}/></label>}
          <label className="vendor-field">模型列表路径<input aria-label="模型列表路径" type="text" autoCapitalize="off" spellCheck={false} value={detailDraft.modelsPath??active.modelsPath??''} onChange={e=>updateDetail('modelsPath',e.target.value)} placeholder="留空自动推导，如 /models"/></label>
          <label className="vendor-field">分组<input aria-label="供应商分组" type="text" value={detailDraft.group??active.group??''} onChange={e=>updateDetail('group',e.target.value)} placeholder="留空不分组"/></label>
          <div className="vendor-detail-config-actions">
            <button type="submit">保存配置</button>
          </div>
          {detailNotice.text&&<p id="vendor-detail-notice" className="vendor-detail-config-notice" role={detailNotice.error?'alert':'status'}>{detailNotice.text}</p>}
        </form>
        {!active.subscription&&!active.subscriptionChannel&&!active.subscriptionAccountId&&active.providerType!=='antigravity'&&
          <BalanceSettings key={active.id} vendor={active} onChange={balance=>patch(active.id,x=>({...x,balance}))}/>}

      </div>}

      {tab==='model'&&<div className="vendor-card-body vendor-kelivo-model-page">
        {active.providerType==='antigravity'&&<p className="vendor-url-hint">模型 ID 按网关返回的值填写，启用后可在聚合线路中直接勾选。</p>}
        <div className="vendor-kelivo-added">
          {pickedModels.length>0&&pickedModels.some(m=>m.hidden)&&<div className="vendor-kelivo-added-group vendor-hidden-models">
            <button type="button" className="vendor-kelivo-added-group-head" aria-expanded={addedGroupOpen._hidden!==false} onClick={()=>setAddedGroupOpen(v=>({...v,_hidden:v._hidden!==false?false:true}))}>
              <QjChevron leading open={addedGroupOpen._hidden!==false}/><b className="qj-disclosure-label">隐藏模型</b><small>{pickedModels.filter(m=>m.hidden).length}</small>
            </button>
            {addedGroupOpen._hidden!==false&&pickedModels.filter(m=>m.hidden).map(m=>{
              const spec=specForModel(active,m.id); const brand=brandOf(m.id); const BrandIcon=brand.icon
              return <div className="vendor-kelivo-added-row hidden-model" key={m.id}>
                <span className={'vendor-model-brand '+brand.cls} aria-hidden="true"><BrandIcon size={14}/></span>
                <button type="button" className="vendor-kelivo-model-label" onClick={()=>setSpecTarget(m.id)}><b>{spec.displayName||m.name||m.id}</b><ModelChips spec={spec}/></button>
                <button data-icon-action="" type="button" className="vendor-model-hide on" aria-label="取消隐藏" onClick={()=>patch(active.id,v=>({...v,models:v.models.map(x=>x.id===m.id?{...x,hidden:false}:x)}))}><IconEyeOff size={14}/></button>
              </div>
            })}
          </div>}
          {pickedModels.length===0?<div className="vendor-kelivo-empty"><b>暂无模型</b><small>点击下方按钮添加模型</small></div>:
            <div className="vendor-model-cards">
              {pickedModels.filter(m=>!m.hidden).sort((a,b)=>(a.name||a.id).localeCompare(b.name||b.id)).map(m=>{
                const spec=specForModel(active,m.id); const brand=brandOf(m.id); const BrandIcon=brand.icon; const picked=batchIds.includes(m.id)
                return <div className={'vendor-model-card'+(picked?' picked':'')} key={m.id} role="button" tabIndex={0}
                  onPointerDown={()=>startPress(m.id)}
                  onPointerUp={clearPress}
                  onPointerLeave={clearPress}
                  onPointerCancel={clearPress}
                  onContextMenu={ev=>ev.preventDefault()}
                  onClick={()=>tapModel(m.id)}
                  onKeyDown={ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();tapModel(m.id)}}}>
                  {modelSelectMode&&<span className={'vendor-model-check'+(picked?' on':'')} aria-hidden="true">{picked?<IconCheck size={12}/>:null}</span>}
                  <span className={'vendor-model-brand '+brand.cls} aria-hidden="true"><BrandIcon size={14}/></span>
                  <span className="vendor-model-card-main"><b>{spec.displayName||m.name||m.id}</b><ModelChips spec={spec}/></span>
                  {!modelSelectMode&&<button data-icon-action="" type="button" className="vendor-model-card-more vendor-model-hide" title="隐藏此模型" aria-label={'隐藏 '+m.id} onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();patch(active.id,v=>({...v,models:v.models.map(x=>x.id===m.id?{...x,hidden:true}:x)}))}}><IconEye size={16}/></button>}
                  {!modelSelectMode&&<button data-icon-action="" type="button" className="vendor-model-card-more vendor-model-probe" title="测试此模型" aria-label={'测试 '+m.id} onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();void runCapTest(active,[m.id])}}><IconActivity size={17}/></button>}
                  {!modelSelectMode&&<button data-icon-action="" type="button" className="vendor-model-card-more" aria-label={'移除 '+m.id} onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();void confirmDialog({title:'移除模型',message:'从「'+active.name+'」移除 '+m.id+'？'+((modelReferences?.(active,m.id)||[]).length?'正在用这个模型的地方：'+(modelReferences?.(active,m.id)||[]).join('、')+'。移除后这些地方会改走兜底或停用。':'')+'之后可以重新添加。',confirmLabel:'移除',danger:true}).then(ok=>{if(ok)unpickModel(active.id,m.id)})}}><IconClose size={16}/></button>}
                </div>
              })}
            </div>}
        </div>
        <div className="vendor-kelivo-bottomdock">
          {modelSelectMode?<div className="vendor-kelivo-floating-actions vendor-model-pick-actions" aria-label="所选模型操作">
            <button data-icon-action="" type="button" aria-label={batchAction} title={batchAction} disabled={!manageableModels.length} onClick={()=>setBatchIds(ids=>summarizeModelSelection(manageableModels,id=>ids.includes(id)).all?ids.filter(id=>!manageableModels.includes(id)):Array.from(new Set([...ids,...manageableModels])))}><IconCheckCheck size={17}/></button>
            <button data-icon-action="" type="button" aria-label="测试所选模型" title="测试所选模型" disabled={!batchIds.length} onClick={()=>{setModelSelectMode(false);void runCapTest(active,batchIds);setBatchIds([])}}><IconActivity size={17}/></button>
            <button data-icon-action="" type="button" aria-label="删除所选模型" title="删除所选模型" disabled={!batchIds.length} onClick={()=>void removeSelected(active)}><IconTrash size={15}/></button>
            <button data-icon-action="" type="button" aria-label="退出多选" title="退出多选" onClick={()=>{setModelSelectMode(false);setBatchIds([])}}><IconClose size={15}/></button>
          </div>:<div className="vendor-kelivo-floating-actions">
            <button data-icon-action="" type="button" aria-label="获取模型列表" title="获取模型列表" onClick={()=>{setModelEdits(new Map());setModelSheetQuery('');setModelSheetOpen(true);if(!remoteIds.length)void fetchRemote(active)}}><IconGrid size={15}/></button>
            <button data-icon-action="" type="button" aria-label="手动添加模型" title="手动添加模型" onClick={()=>{
              void chooseDialog({title:'手动添加模型',message:'填写供应商返回的模型 ID。',inputLabel:'手动添加模型 ID',inputMode:'text',inputMaxLength:512,confirmLabel:'添加'})
                .then(id=>{if(typeof id==='string'&&id)pickModel(active.id,id)})
            }}><IconPlus size={15}/></button>
          </div>}
        </div>
        {capTest&&<ProviderDialog title="模型测试" className="vendor-cap-card" onDismiss={()=>setCapTest(null)}>
            {capTest.models.map(id=>{
              const res=capTest.results[id]||{}
              const done=CAP_ROWS.every(([k])=>res[k]&&res[k]!.state!=='run')
              return <div className="vendor-cap-block" key={id}>
                <div className="vendor-cap-model"><small>{specForModel(active,id).displayName||id}</small>{done&&<em>完成</em>}</div>
                {CAP_ROWS.map(([k,label])=>{
                  const r=res[k]
                  return <div className="vendor-cap-row" key={k}>
                    <span className="vendor-cap-label">{label}</span>
                    {r&&r.note?<small className="vendor-cap-note">{r.note}</small>:null}
                    <i className={'vendor-cap-state '+(r?r.state:'run')} aria-label={r&&r.state==='ok'?'通过':r&&r.state==='fail'?'失败':'测试中'}>{r&&r.state==='ok'?<IconCheck size={13}/>:r&&r.state==='fail'?<IconClose size={13}/>:<IconMore size={13}/>}</i>
                  </div>
                })}
              </div>
            })}
          <div className="qj-dialog-actions"><button type="button" className="provider-dialog-cancel" aria-label="关闭测试" onClick={()=>setCapTest(null)}>关闭</button></div>
        </ProviderDialog>}
        {modelSheetOpen&&<div className="vendor-kelivo-sheet-overlay" role="presentation" onClick={closeModelSheet}>
          <section className="vendor-kelivo-sheet vendor-model-select-sheet" ref={sheet} tabIndex={-1} role="dialog" aria-modal="true" aria-label={'从 '+active.name+' 添加模型'} onClick={e=>e.stopPropagation()}>
            <div className="vendor-kelivo-sheet-grip"/>
            <div className="vendor-kelivo-sheet-search">
              <span aria-hidden="true"><IconSearch size={15}/></span><input aria-label="在可用模型中搜索" value={modelSheetQuery} onChange={e=>setModelSheetQuery(e.target.value)} placeholder="搜索模型"/>
              <button data-icon-action="" type="button" aria-label="刷新当前供应商模型" disabled={listState.loading} onClick={()=>void fetchRemote(active)}>{listState.loading?<IconMore size={14}/>:<IconRefresh size={14}/>}</button>
            </div>
            <div className="vendor-model-selection-toolbar">
              <span role="status" aria-label="当前展开结果已选数量">已选 {visibleSelection.selected} / {visibleSelection.total}</span>
              <button type="button" className="vendor-model-selection-button" disabled={!visibleSelection.total} onClick={()=>changeSelection(visibleModels)}>{visibleSelection.all?'全取消':'全选'}</button>
            </div>
            {listState.error&&<p className="mcp-error" role="alert">{listState.error}</p>}
            {listState.loading&&<p className="muted">正在读取「{active.name}」的模型…</p>}
            <div className="vendor-kelivo-sheet-items">
              {sheetGroups.map(g=>{
                const selection=summarizeModelSelection(g.models,isModelSelected)
                const action=selection.all?'全取消':'全选'
                return <div className="vendor-kelivo-sheet-group" key={g.id}>
                  <div className="vendor-kelivo-sheet-group-head">
                    <button type="button" className="vendor-kelivo-sheet-group-toggle" aria-expanded={!sheetGroupOpen[g.id]} onClick={()=>setSheetGroupOpen(v=>({...v,[g.id]:!v[g.id]}))}>
                      <QjChevron leading open={!sheetGroupOpen[g.id]}/><b className="qj-disclosure-label">{g.label}</b><small>{selection.selected}/{selection.total}</small>
                    </button>
                    <button type="button" className="vendor-model-selection-button" aria-label={g.label+' '+action} onClick={()=>changeSelection(g.models)}>{action}</button>
                  </div>
                  {!sheetGroupOpen[g.id]&&<SheetModelList models={g.models} renderModel={id=>{
                    const brand=brandOf(id),BrandIcon=brand.icon
                    const name=modelNames.get(id)||id
                    return <label className="vendor-kelivo-sheet-model" key={id}>
                      <span className={'vendor-model-brand '+brand.cls} aria-hidden="true"><BrandIcon size={14}/></span>
                      <span className="vendor-kelivo-model-label"><b>{name}</b>{name!==id&&<small>{id}</small>}<ModelChips spec={inferModelSpec(id)} dense/></span>
                      <input type="checkbox" aria-label={id} checked={isModelSelected(id)} onChange={event=>changeSelection([id],event.currentTarget.checked)}/>
                    </label>
                  }}/>}
                </div>
              })}
              {!listState.loading&&!sheetGroups.length&&<p className="vendor-model-selection-empty">{modelSheetQuery.trim()?'没有匹配的模型。':'暂无可选模型，可刷新或手动添加。'}</p>}
            </div>
            <div className="vendor-model-selection-actions">
              <button type="button" className="vendor-model-selection-button" onClick={closeModelSheet}>取消</button>
              <button type="button" className="vendor-model-selection-button" disabled={!modelEdits.size} onClick={saveModelSheet}>保存</button>
            </div>
          </section>
        </div>}
        {!!specTarget&&<ModelSpecPage vendorName={active.name} modelId={specTarget} spec={specForModel(active,specTarget)} onClose={()=>setSpecTarget('')} onReset={()=>{patch(active.id,v=>clearModelSpec(v,specTarget) as Vendor);setSpecTarget('')}} onSave={spec=>{patch(active.id,v=>withModelSpec(v,specTarget,spec) as Vendor);setSpecTarget('')}}/>}
      </div>}
      </div>
    </section>}
  </div>
}

// 设置页「聊天可选清单」：勾进池里的条目才会出现在聊天窗口对应小图标里。
// 世界书 / MCP 两栏并排：设置页（勾选池）和聊天页（绑定当前助手）共用同一套布局。
