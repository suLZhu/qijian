import { lazy, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { IconChat, IconClock, IconMemory, IconSparkles, IconPlus, IconChevronRight, IconChevronDown, IconChevronUp, IconClose, IconTrash, IconEye, IconEyeOff, IconArrowUp, IconArrowDown, IconTest, IconSearch, IconMinus, IconCheck, IconRefresh, IconGrid, IconMore, IconStar, type IconComponent } from './icons'
import { apiFetch } from './apiBase.mjs'
import { confirmDialog } from './uiDialog'
import { pushBackHandler } from './backStack.mjs'
import { SoftSelect } from './SoftSelect'
import { ModelChips } from './ModelChips'
import { specForModel, withModelSpec, clearModelSpec, specBadges, inferModelSpec } from './modelSpecs.mjs'
import { parseKelivoModelConfigs, kelivoConfigsToVendors, kelivoImportSummary } from './kelivoImport.mjs'
import { syncVendorProfiles, chatRequestUrl, modelListUrl, groupModels, orderedKeys, DEFAULT_API_PATH, ANTIGRAVITY_GATEWAY_NAME, ANTIGRAVITY_GATEWAY_URL_HINT, normalizeAntigravityBaseUrl, normalizeAntigravityToken, type Vendor } from './vendors.mjs'
import type { ModelProfile } from './resourceBindings.mjs'
const ModelSpecPage = lazy(() => import('./ModelSpecPage').then(module => ({ default: module.ModelSpecPage })))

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
// 搜索 + 折叠分组 + 逐条 ＋ 点选；Key 只留本机，不进云端快照。
// 模型目录：跨供应商看所有已添加模型，按大类折叠；点一行回到那家供应商的模型页。
function ModelCatalogPage({vendors,onBack,onOpenVendor}:{
  vendors:Vendor[]; onBack:()=>void; onOpenVendor:(vendorId:string)=>void
}) {
  const [query,setQuery]=useState('')
  const [closed,setClosed]=useState<Record<string,boolean>>({})
  type Entry={vendorId:string;vendorName:string;modelId:string;name:string;spec:ReturnType<typeof specForModel>}
  const entries:Entry[]=vendors.filter(v=>v.enabled!==false).flatMap(v=>v.models.filter(m=>m.selected).map(m=>({
    vendorId:v.id,vendorName:v.name,modelId:m.id,name:m.name||m.id,spec:specForModel(v,m.id),
  })))
  const q=query.trim().toLowerCase()
  const filtered=entries.filter(e=>!q||[e.name,e.modelId,e.vendorName].some(x=>String(x||'').toLowerCase().includes(q)))
  const groups=new Map<string,{label:string;items:Entry[]}>()
  for(const e of filtered){
    const fam=groupModels([e.modelId])[0]
    const key=fam?fam.id:'other'
    const g=groups.get(key)||{label:fam?fam.label:'其他',items:[]}
    g.items.push(e);groups.set(key,g)
  }
  void onBack
  return <section className="vendor-page">
    <div className="vendor-card open">
      <div className="vendor-page-meta"><span>{entries.length} 个模型</span></div>
      <div className="vendor-card-body vendor-kelivo-model-page">
        <div className="vendor-kelivo-search"><span aria-hidden="true"><IconSearch size={15}/></span><input aria-label="搜索模型目录" placeholder="搜索模型或供应商" value={query} onChange={e=>setQuery(e.target.value)}/>{!!query&&<button type="button" aria-label="清除搜索" onClick={()=>setQuery('')}><IconClose size={15}/></button>}</div>
        <div className="vendor-kelivo-added">
          {filtered.length===0&&<div className="vendor-kelivo-empty"><b>{entries.length?'没有匹配的模型':'还没有模型'}</b><small>{entries.length?'换个关键词试试':'到某家供应商的「模型」里添加'}</small></div>}
          {[...groups.entries()].map(([key,g])=>{
            const collapsed=closed[key]===true
            return <div className="vendor-kelivo-added-group" key={key}>
              <button type="button" className="vendor-kelivo-added-group-head" aria-expanded={!collapsed} onClick={()=>setClosed(v=>({...v,[key]:!collapsed}))}><span >{collapsed?<IconChevronRight size={13}/>:<IconChevronDown size={13}/>}</span><b>{g.label}</b><small>{g.items.length}</small></button>
              {!collapsed&&g.items.map(e=>{
                const brand=brandOf(e.modelId); const BrandIcon=brand.icon
                return <div className="catalog-row" role="button" tabIndex={0} key={e.vendorId+':'+e.modelId}
                  onClick={()=>onOpenVendor(e.vendorId)}
                  onKeyDown={ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();onOpenVendor(e.vendorId)}}}>
                  <span className={'vendor-model-brand '+brand.cls} aria-hidden="true"><BrandIcon size={14}/></span>
                  <span className="catalog-main">
                    <b>{e.spec.displayName||e.name}</b>
                    <ModelChips spec={e.spec}/>
                    <em className="catalog-vendor">{e.vendorName}</em>
                  </span>
                  <span className="vendor-kelivo-provider-caret" aria-hidden="true"><IconChevronRight size={14}/></span>
                </div>})}
            </div>
          })}
        </div>
      </div>
    </div>
  </section>
}

// 默认模型：助手没单独选模型时的兜底。只列已经勾进池子的模型，按供应商分组。
export function DefaultModelPage({profiles,vendors,defaultModelId,setDefaultModelId,onBack}:{
  profiles:ModelProfile[]; vendors:Vendor[]; defaultModelId:string; setDefaultModelId:(v:string)=>void; onBack:()=>void
}) {
  const [query,setQuery]=useState('')
  const [open,setOpen]=useState(false)
  useEffect(()=>open?pushBackHandler(()=>{setOpen(false);return true}):undefined,[open])
  const vendorName=new Map(vendors.map(v=>[v.id,v.name]))
  const rows=profiles.filter(p=>{
    const q=query.trim().toLowerCase()
    if(!q)return true
    return [p.name,p.model,vendorName.get(p.vendorId||'')||p.vendor||''].some(x=>String(x||'').toLowerCase().includes(q))
  })
  const groups=new Map<string,{name:string;items:ModelProfile[]}>()
  for(const p of rows){
    const id=p.vendorId||'manual'
    const g=groups.get(id)||{name:vendorName.get(id)||p.vendor||'手动添加',items:[]}
    g.items.push(p);groups.set(id,g)
  }
  const current=profiles.find(p=>p.id===defaultModelId)
  void onBack
  return <section className="vendor-center default-model-page">
    <button type="button" className="qj-row" aria-label="选择默认聊天模型" onClick={()=>{setQuery('');setOpen(true)}}>
      <span>默认聊天模型</span><small>{current?(current.name||current.model):'未设置'}</small><i><IconChevronRight size={15}/></i>
    </button>
    <p className="resource-hint">助手没有单独选模型时使用；助手自己选择的模型优先。</p>
    {open&&<div className="vendor-kelivo-sheet-overlay" role="presentation" onClick={()=>setOpen(false)}>
      <section className="vendor-kelivo-sheet" role="dialog" aria-modal="true" aria-label="选择默认聊天模型" onClick={event=>event.stopPropagation()}>
        <div className="vendor-kelivo-sheet-grip" aria-hidden="true"/>
        <div className="vendor-kelivo-search"><span aria-hidden="true"><IconSearch size={15}/></span><input aria-label="搜索默认模型" placeholder="搜索模型或供应商" value={query} onChange={e=>setQuery(e.target.value)}/>{!!query&&<button type="button" aria-label="清除搜索" onClick={()=>setQuery('')}><IconClose size={15}/></button>}</div>
        <div className="vendor-kelivo-added vendor-kelivo-sheet-items">
          {rows.length===0&&<div className="vendor-kelivo-empty"><b>还没有可用模型</b><small>到「供应商 → 模型」里勾选模型后再回来</small></div>}
          {[...groups.entries()].map(([vendorId,group])=><div className="vendor-kelivo-added-group" key={vendorId}>
            <div className="vendor-kelivo-added-group-head static"><b>{group.name}</b><small>{group.items.length}</small></div>
            {group.items.map(p=>{
              const on=p.id===defaultModelId
              const vendor=vendors.find(v=>v.id===p.vendorId)
              const spec=vendor?specForModel(vendor,p.model):null
              const badges=spec?specBadges(spec):[]
              return <div className={'vendor-kelivo-added-row'+(on?' selected':'')} key={p.id}>
                <span className="vendor-kelivo-model-mark" aria-hidden="true">{p.name.slice(0,1).toUpperCase()}</span>
                <button type="button" className="vendor-kelivo-model-label" aria-pressed={on} onClick={()=>{setDefaultModelId(p.id);setOpen(false)}}>
                  <b>{p.name||p.model}</b>
                  <span className="vendor-kelivo-badges">{badges.length?badges.map(b=><small key={b.id} className={'m-spec-badge '+b.tone}>{b.label}</small>):<small>{p.model}</small>}</span>
                </button>
                <button type="button" className={'default-model-pick'+(on?' on':'')} aria-label={on?'取消默认':'设为默认'} onClick={()=>{setDefaultModelId(p.id);setOpen(false)}}><span className="default-model-mark" aria-hidden="true">{on&&<IconCheck size={12}/>}</span></button>
              </div>})}
          </div>)}
        </div>
        <button type="button" disabled={!defaultModelId} onClick={()=>{setDefaultModelId('');setOpen(false)}}>清除默认模型</button>
        <button type="button" className="vendor-kelivo-sheet-done" onClick={()=>setOpen(false)}>完成</button>
      </section>
    </div>}
  </section>
}

// 模型能力测试：三项独立探活，结果给测试小卡片用。
type CapKey = 'text' | 'image' | 'tool'
type CapResult = { state: 'run' | 'ok' | 'fail'; note: string }
const CAP_ROWS: [CapKey, string][] = [['text', '文本'], ['image', '图片'], ['tool', '工具']]
// 1×1 透明 PNG，用来验证模型是否接受图片输入。
const CAP_TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export function ProviderManagement({vendors,setVendors,setModelProfiles,section,onSection,modelProfiles,defaultModelId,setDefaultModelId,subscriptionPage}:{
  vendors:Vendor[]; setVendors:React.Dispatch<React.SetStateAction<Vendor[]>>
  setModelProfiles:React.Dispatch<React.SetStateAction<ModelProfile[]>>
  section:string; onSection:(s:string)=>void
  modelProfiles:ModelProfile[]; defaultModelId:string; setDefaultModelId:(v:string)=>void
  subscriptionPage?:ReactNode
}) {
  // 列表 / 新增 / 某家详情各自是一个独立页面（section 驱动），不再在列表下面展开面板。
  const showChoice=section==='vendor:choose'
  const showSubscription=section==='vendor:subscription'
  const showNew=section==='vendor:add'
  const showDefault=section==='vendor:default'
  const showCatalog=section==='vendor:catalog'
  const showKeyManager=section.startsWith('vendor:keys:')
  const activeId=showKeyManager?section.slice('vendor:keys:'.length):(section.startsWith('vendor:')&&!showNew&&!showChoice&&!showSubscription&&!showDefault&&!showCatalog?section.slice('vendor:'.length):'')
  const [tab,setTab]=useState<'config'|'model'>('config')
  const detailOrigin=useRef('vendor')
  const subscriptionOrigin=useRef('vendor')
  const [,setPickerOpen]=useState(false)
  const [modelSheetOpen,setModelSheetOpen]=useState(false)
  const [modelSheetQuery,setModelSheetQuery]=useState('')
  const [sheetGroupOpen,setSheetGroupOpen]=useState<Record<string,boolean>>({})

  const [batchIds,setBatchIds]=useState<string[]>([])
  const [modelSelectMode,setModelSelectMode]=useState(false)
  const [specTarget,setSpecTarget]=useState('')
  const [addedGroupOpen,setAddedGroupOpen]=useState<Record<string,boolean>>({})
  const [importOpen,setImportOpen]=useState(false)
  const [importText,setImportText]=useState('')
  const [importMsg,setImportMsg]=useState('')
  // 模型测试小卡片：按 文本 / 图片 / 工具 逐项探活，结果直接打勾打叉。
  const [capTest,setCapTest]=useState<{models:string[];results:Record<string,Partial<Record<CapKey,CapResult>>>}|null>(null)
  const [vendorQuery,setVendorQuery]=useState('')
  const [providerGroupOpen,setProviderGroupOpen]=useState<Record<string,boolean>>({})
  const [sortMode,setSortMode]=useState(false)
  const [selectMode,setSelectMode]=useState(false)
  const [selectedVendors,setSelectedVendors]=useState<string[]>([])
  const [groupPrompt,setGroupPrompt]=useState(false)
  const [groupDraft,setGroupDraft]=useState('')
  const [testState,setTestState]=useState<{busy:boolean;ok?:boolean;text:string}>({busy:false,text:''})
  const testRequest=useRef(0)
  const [remoteModels,setRemoteModels]=useState<Record<string,string[]>>({})
  const [listState,setListState]=useState<{loading:boolean;error:string}>({loading:false,error:''})
  const [customModelOpen,setCustomModelOpen]=useState(false)
  const [modelDraft,setModelDraft]=useState('')
  const [keyDraft,setKeyDraft]=useState({label:'',value:''})
  const [keyDraftRole,setKeyDraftRole]=useState<'primary'|'backup'>('backup')
  const [showKey,setShowKey]=useState(false)
  const [showBackupKeys,setShowBackupKeys]=useState(false)
  const [addTab,setAddTab]=useState<NonNullable<Vendor['providerType']>>('openai')
  const [newEnabled,setNewEnabled]=useState(true)
  const [newResponseApi,setNewResponseApi]=useState(false)
  const [newName,setNewName]=useState('')
  const [newKey,setNewKey]=useState('')
  const [newMultiKey,setNewMultiKey]=useState(false)
  const [newExtraKeys,setNewExtraKeys]=useState<Array<{id:string;label:string;value:string;visible:boolean}>>([])
  const [newEndpoint,setNewEndpoint]=useState('')
  const [newApiPath,setNewApiPath]=useState('')
  const [newGatewayError,setNewGatewayError]=useState('')
  useEffect(()=>{
    if(!modelSheetOpen&&!importOpen)return
    return pushBackHandler(()=>{
      if(modelSheetOpen){setModelSheetOpen(false);return true}
      if(importOpen){setImportOpen(false);return true}
      return false
    })
  },[modelSheetOpen,importOpen])
  // 每次改动都基于当前 vendors 算出新数组，再同步模型池；不在 setState updater 里嵌套 setState。
  const commit=(next:Vendor[])=>{setVendors(next);setModelProfiles(old=>syncVendorProfiles(next,old))}
  const patch=(id:string,fn:(v:Vendor)=>Vendor)=>commit(vendors.map(v=>v.id===id?fn(v):v))
  const active=activeId?vendors.find(v=>v.id===activeId):undefined
  const primary=active?(active.keys.find(k=>k.role==='primary')||active.keys[0]):undefined
  // 批量点选：一次 patch 落盘，避免连续 setState 互相覆盖。
  const pickModels=(vendorId:string,ids:string[])=>patch(vendorId,v=>{
    const map=new Map(v.models.map(m=>[m.id,m]))
    for(const id of ids){const m=map.get(id);map.set(id,m?{...m,selected:true}:{id,name:id,selected:true})}
    return {...v,models:[...map.values()]}
  })
  const pickModel=(vendorId:string,modelId:string)=>pickModels(vendorId,[modelId])
  // 取消选择 = 直接从清单移除。未选中的模型不再占位，下拉里会重新出现 ＋。
  const unpickModel=(vendorId:string,modelId:string)=>patch(vendorId,v=>({...v,models:v.models.filter(m=>m.id!==modelId)}))
  const toggleModel=(vendorId:string,modelId:string,picked:boolean)=>picked?unpickModel(vendorId,modelId):pickModel(vendorId,modelId)
  const setPrimary=(value:string)=>{if(!active)return;patch(active.id,v=>{
    const i=v.keys.findIndex(k=>k.role==='primary')
    if(i>=0)return {...v,keys:v.keys.map((k,j)=>j===i?{...k,value}:k)}
    return {...v,keys:[{id:crypto.randomUUID(),label:'主号',value,role:'primary'},...v.keys]}
  })}
  const addBackupKey=()=>{
    const value=keyDraft.value.trim();if(!value||!active)return
    const role=keyDraftRole
    patch(active.id,v=>{
      const keys=role==='primary'?v.keys.map(k=>({...k,role:'backup' as const})):v.keys
      return {...v,keys:[...keys,{id:crypto.randomUUID(),label:keyDraft.label.trim()||(role==='primary'?'主号':'备用 '+(v.keys.length+1)),value,role}]}
    })
    setKeyDraft({label:'',value:''});setKeyDraftRole('backup')
  }
  const setManagedKeyRole=(keyId:string,role:'primary'|'backup')=>{
    if(!active)return
    patch(active.id,v=>{
      let keys=v.keys.map(k=>k.id===keyId?{...k,role}:(role==='primary'&&k.role==='primary'?{...k,role:'backup' as const}:k))
      if(!keys.some(k=>k.role==='primary')&&keys[0])keys=keys.map((k,i)=>i===0?{...k,role:'primary' as const}:k)
      return {...v,keys}
    })
  }
  const removeManagedKey=(keyId:string)=>{
    if(!active)return
    patch(active.id,v=>{
      let keys=v.keys.filter(k=>k.id!==keyId)
      if(!keys.some(k=>k.role==='primary')&&keys[0])keys=keys.map((k,i)=>i===0?{...k,role:'primary' as const}:k)
      return {...v,keys}
    })
  }
  const deleteVendor=async(v:Vendor)=>{
    const ok=await confirmDialog({
      title:'删除供应商',
      message:'删除「'+v.name+'」及其 '+v.keys.length+' 把 Key 和模型？删除后可重新添加供应商。',
      confirmLabel:'删除',
      danger:true
    })
    if(!ok)return
    commit(vendors.filter(x=>x.id!==v.id));backToList()
  }
  const resetEditUI=()=>{testRequest.current++;setSpecTarget('');setAddedGroupOpen({});setTestState({busy:false,text:''});setSortMode(false);setSelectMode(false);setSelectedVendors([]);setGroupPrompt(false);setGroupDraft('');setCapTest(null);setPickerOpen(false);setModelSheetQuery('');setModelSheetOpen(false);setSheetGroupOpen({});setBatchIds([]);setModelSelectMode(false);setKeyDraftRole('backup');setListState({loading:false,error:''});setCustomModelOpen(false);setModelDraft('');setShowKey(false);setShowBackupKeys(false);setKeyDraft({label:'',value:''});setAddTab('openai');setNewEnabled(true);setNewResponseApi(false)}
  // 返回列表：清掉详情页的临时 UI 状态，页面由 section 决定。
  const backToList=()=>{resetEditUI();onSection('vendor')}
  const openVendorPage=(id:string)=>{detailOrigin.current=showCatalog?'vendor:catalog':'vendor';setTab('config');resetEditUI();setShowBackupKeys((vendors.find(v=>v.id===id)?.keys.length||0)>1);onSection('vendor:'+id)}
  const addVendor=(e:FormEvent)=>{
    e.preventDefault()
    const gateway=addTab==='antigravity'
    const name=newName.trim(),endpoint=gateway?normalizeAntigravityBaseUrl(newEndpoint):newEndpoint.trim()
    if(!name)return
    if(gateway&&!endpoint){setNewGatewayError(ANTIGRAVITY_GATEWAY_URL_HINT+' 不要在地址里夹带账号、Token 或查询参数。');return}
    const id='custom-'+Math.random().toString(36).slice(2,10)
    const keyValue=(value:string)=>gateway?normalizeAntigravityToken(value):value.trim()
    const primaryValue=keyValue(newKey)
    const keys=[...(primaryValue?[{id:crypto.randomUUID(),label:'主号',value:primaryValue,role:'primary' as const}]:[]),
      ...(newMultiKey?newExtraKeys.filter(k=>keyValue(k.value)).map((k,i)=>({id:k.id,label:k.label.trim()||('备用 '+(i+1)),value:keyValue(k.value),role:'backup' as const})):[])]
    commit([...vendors,{id,name,endpoint,apiPath:gateway?'':newApiPath.trim(),modelsPath:'',builtin:false,enabled:newEnabled,group:'',avatar:'',providerType:addTab,apiProtocol:addTab==='claude'?'anthropic':addTab==='google'?'gemini':!gateway&&newResponseApi?'responses':'openai',responseApi:!gateway&&newResponseApi,promptCacheKey:false,keys,models:[],modelOverrides:{}}] as Vendor[])
    detailOrigin.current='vendor';setTab('config');resetEditUI();setShowBackupKeys(newMultiKey)
    setNewName('');setNewKey('');setNewMultiKey(false);setNewExtraKeys([]);setNewEndpoint('');setNewApiPath('');setNewEnabled(true);setNewResponseApi(false);setNewGatewayError('')
    onSection('vendor:'+id)
  }
  // 只向「当前这一家」的接口拉模型，用备用优先的第一把有效 Key。
  const fetchRemote=async(v:Vendor):Promise<string[]>=>{
    const key=orderedKeys(v.keys).find(k=>k.value)?.value||''
    if(!v.endpoint.trim()){setListState({loading:false,error:'请先填写 API Base URL。'});return []}
    if(!key){setListState({loading:false,error:'请先在「配置」里填写 API Key。'});return []}
    setListState({loading:true,error:''})
    try{
      const r=await apiFetch('/api/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:v.endpoint.trim(),apiKey:key,modelsUrl:modelListUrl(v),providerProtocol:v.apiProtocol})})
      const d=await r.json().catch(()=>({}))
      if(!r.ok)throw new Error(d?.error||('HTTP '+r.status))
      const ids=Array.isArray(d?.models)?d.models.filter((x:unknown)=>typeof x==='string'&&x.trim()).map((x:string)=>x.trim()):[]
      if(!ids.length)throw new Error('该网址没有返回可用模型，可手动输入模型名。')
      const unique=[...new Set<string>(ids)]
      setRemoteModels(m=>({...m,[v.id]:unique}))
      setListState({loading:false,error:''})
      return unique
    }catch(e){const message=e instanceof Error?e.message:'获取模型失败';setListState({loading:false,error:v.providerType==='antigravity'&&key?message.split(key).join('[已隐藏]'):message});return []}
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
  // 测试连接：复用 /api/models 代理拉一次列表，能拉通就说明地址与 Key 都对。
  const testVendor=async(v:Vendor)=>{
    const key=orderedKeys(v.keys).find(k=>k.value)?.value||''
    if(!v.endpoint.trim()){setTestState({busy:false,ok:false,text:'请先填写 API Base URL'});return}
    if(!key){setTestState({busy:false,ok:false,text:'请先填写 API Key'});return}
    const request=++testRequest.current
    setTestState({busy:true,text:'正在连接 '+v.name+'…'})
    const started=typeof performance!=='undefined'?performance.now():Date.now()
    try{
      const r=await apiFetch('/api/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:v.endpoint.trim(),apiKey:key,modelsUrl:modelListUrl(v),providerProtocol:v.apiProtocol})})
      const d=await r.json().catch(()=>({}))
      const cost=Math.round((typeof performance!=='undefined'?performance.now():Date.now())-started)
      if(!r.ok)throw new Error(d?.error||('HTTP '+r.status))
      const count=Array.isArray(d?.models)?d.models.length:0
      if(request!==testRequest.current)return
      setTestState({busy:false,ok:true,text:'连接成功 · '+cost+' ms · '+count+' 个模型'})
    }catch(e){if(request!==testRequest.current)return;const message=e instanceof Error?e.message:'未知错误';setTestState({busy:false,ok:false,text:'连接失败：'+(v.providerType==='antigravity'&&key?message.split(key).join('[已隐藏]'):message)})}
  }
  // 模型测试：文本 / 图片 / 工具 三项真打请求，结果进小卡片（✓ / ✗）。
  const capPatch=(model:string,key:CapKey,value:CapResult)=>setCapTest(old=>{
    if(!old) return old
    return {...old,results:{...old.results,[model]:{...(old.results[model]||{}),[key]:value}}}
  })
  const capRequest=async(v:Vendor,model:string,extra:Record<string,unknown>)=>{
    const key=orderedKeys(v.keys).find(k=>k.value)?.value||''
    if(!v.endpoint.trim()) throw new Error('缺少 API 地址')
    if(!key) throw new Error('缺少 API Key')
    const ac=new AbortController()
    const timer=window.setTimeout(()=>ac.abort(),25000)
    let r:Response
    try{
      r=await apiFetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},signal:ac.signal,body:JSON.stringify({endpoint:v.endpoint.trim(),apiKey:key,...(v.providerType==='antigravity'?{chatUrl:chatRequestUrl(v)}:{}),...(v.apiProtocol&&v.apiProtocol!=='openai'?{providerProtocol:v.apiProtocol}:{}),body:{model,stream:false,...extra}})})
    }catch(e){
      throw new Error(e instanceof Error&&/abort|中断|超时/.test(e.message)?'超时，没等到响应':(e instanceof Error?e.message:'请求失败'))
    }finally{window.clearTimeout(timer)}
    const text=await r.text()
    if(!r.ok){
      let msg=text
      try{const d=JSON.parse(text);msg=(d&&d.error)||text}catch{}
      throw new Error(String(msg).replace(/^上游返回\s*/,'').slice(0,80))
    }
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
        const text=await capRequest(v,id,{messages:[{role:'user',content:'连通性测试，只回复两个字：可用'}],max_tokens:16})
        const d=capJson(text)
        if(d&&!Array.isArray(d.choices)&&!d.content) throw new Error('返回格式不认识')
        if(!d&&!/choices|content/.test(text)) throw new Error('返回格式不认识')
        capPatch(id,'text',{state:'ok',note:''})
      }catch(e){capPatch(id,'text',{state:'fail',note:e instanceof Error?e.message:'请求失败'})}
      try{
        await capRequest(v,id,{messages:[{role:'user',content:[{type:'text',text:'这张图是什么颜色？用一个词回答'},{type:'image_url',image_url:{url:CAP_TINY_PNG}}]}],max_tokens:24})
        capPatch(id,'image',{state:'ok',note:''})
      }catch(e){capPatch(id,'image',{state:'fail',note:e instanceof Error?e.message:'不支持图片输入'})}
      try{
        const text=await capRequest(v,id,{messages:[{role:'user',content:'现在几点？必须调用 get_time 工具，不要直接回答。'}],max_tokens:80,tools:[{type:'function',function:{name:'get_time',description:'返回当前时间',parameters:{type:'object',properties:{},required:[]}}}]})
        const d=capJson(text)
        const calls=d&&d.choices&&d.choices[0]&&d.choices[0].message&&d.choices[0].message.tool_calls
        if(Array.isArray(calls)&&calls.length) capPatch(id,'tool',{state:'ok',note:''})
        else capPatch(id,'tool',{state:'fail',note:'未返回工具调用'})
      }catch(e){capPatch(id,'tool',{state:'fail',note:e instanceof Error?e.message:'请求失败'})}
    }
  }
  const removeSelected=async(v:Vendor)=>{
    if(!batchIds.length) return
    const ok=await confirmDialog({title:'删除模型',message:'从「'+v.name+'」移除 '+batchIds.length+' 个模型？之后可以重新获取再添加。',confirmLabel:'删除',danger:true})
    if(!ok) return
    patch(v.id,x=>({...x,models:x.models.filter(m=>!batchIds.includes(m.id))}))
    setBatchIds([]);setModelSelectMode(false)
  }
  const remoteIds=active?(remoteModels[active.id]||[]):[]
  const pickedModels=active?active.models.filter(m=>m.selected):[]
  const requestUrlPreview=!newEndpoint.trim()?'':addTab==='antigravity' ? chatRequestUrl({endpoint:newEndpoint,providerType:addTab}) : addTab==='google' ? (newEndpoint.trim().replace(/\/+$/,'')+'/models/{模型}:streamGenerateContent') : addTab==='claude' ? (newEndpoint.trim().replace(/\/+$/,'')+'/messages') : newResponseApi ? (newEndpoint.trim().replace(/\/+$/,'')+'/responses') : chatRequestUrl({endpoint:newEndpoint,apiPath:newApiPath})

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
  const isList=!showNew&&!showChoice&&!showSubscription&&!showDefault&&!showCatalog&&!showKeyManager&&!active
  useEffect(()=>{
    if ((!showNew&&!showChoice&&!showSubscription&&!showKeyManager&&!active)||modelSheetOpen||importOpen||specTarget||capTest||groupPrompt||customModelOpen||modelSelectMode||selectMode||sortMode) return
    return pushBackHandler(()=>{
      if(showNew) onSection('vendor:choose')
      else if(showSubscription) onSection(subscriptionOrigin.current)
      else if(showKeyManager) onSection('vendor:'+activeId)
      else if(active){resetEditUI();onSection(detailOrigin.current)}
      else backToList()
      return true
    })
  },[section,modelSheetOpen,importOpen,specTarget,capTest,groupPrompt,customModelOpen,modelSelectMode,selectMode,sortMode])
  useEffect(()=>{
    if(!capTest&&!groupPrompt&&!customModelOpen&&!modelSelectMode&&!selectMode&&!sortMode)return
    return pushBackHandler(()=>{
      if(capTest)setCapTest(null)
      else if(groupPrompt)setGroupPrompt(false)
      else if(customModelOpen)setCustomModelOpen(false)
      else if(modelSelectMode){setModelSelectMode(false);setBatchIds([])}
      else if(selectMode){setSelectMode(false);setSelectedVendors([])}
      else setSortMode(false)
      return true
    })
  },[capTest,groupPrompt,customModelOpen,modelSelectMode,selectMode,sortMode])
  return <div className="vendor-center">
    {isList&&<>
      <div className="vendor-kelivo-list-head">

        <div className="vendor-kelivo-head-actions">
          <button type="button" className="vendor-head-add" aria-label="添加供应商" onClick={()=>{resetEditUI();onSection('vendor:choose')}}><IconPlus className="ui-icon-inline" size={14}/></button>
          <button type="button" className={'vendor-head-hide'+(showHidden?' on':'')} aria-pressed={showHidden} aria-label="显示隐藏供应商" onClick={()=>setShowHidden(v=>!v)}>{showHidden?<IconEyeOff size={16}/>:<IconEye size={16}/>}</button>
        </div>
      </div>
      <div className="vendor-kelivo-search"><span aria-hidden="true"><IconSearch size={15}/></span><input aria-label="搜索供应商" placeholder="搜索供应商或分组" value={vendorQuery} onChange={e=>setVendorQuery(e.target.value)}/>{!!vendorQuery&&<button type="button" aria-label="清除搜索" onClick={()=>setVendorQuery('')}><IconClose size={15}/></button>}</div>
      <button type="button" className="qj-row" onClick={()=>{subscriptionOrigin.current='vendor';onSection('vendor:subscription')}}><span>订阅账号</span><i><IconChevronRight size={15}/></i></button>
      <div className="vendor-kelivo-provider-list" aria-label="供应商列表">
        {(()=>{
          const q=vendorQuery.trim().toLowerCase()
          const match=(v:Vendor)=>!q||v.name.toLowerCase().includes(q)||(v.group||'').toLowerCase().includes(q)
          const visibleVendors=showHidden?[]:vendors.filter(match).filter(v=>!v.hidden&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId)
          const hiddenVendors=showHidden?vendors.filter(match).filter(v=>v.hidden&&!v.subscription&&!v.subscriptionChannel&&!v.subscriptionAccountId):[]
          const map=new Map<string,Vendor[]>()
          for(const v of visibleVendors){const key=v.group||'';if(!map.has(key))map.set(key,[]);map.get(key)!.push(v)}
          const entries=[...map.entries()].sort((a,b)=>!a[0]?1:!b[0]?-1:0)
          const row=(v:Vendor)=>{
            const off=v.enabled===false
            const hasKey=v.keys.some(k=>!!k.value)
            const status=off?['禁用','off']:hasKey?['启用','on']:['未配置','warn']
            if(selectMode){
              const picked=selectedVendors.includes(v.id)
              return <div className={'vendor-kelivo-provider-row sortrow'+' pickrow'+(off?' off':'')+(picked?' picked':'')} key={v.id} role="button" tabIndex={0}
                onClick={()=>setSelectedVendors(ids=>picked?ids.filter(x=>x!==v.id):[...ids,v.id])}
                onKeyDown={ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();setSelectedVendors(ids=>picked?ids.filter(x=>x!==v.id):[...ids,v.id])}}}>
                <span className="vendor-pick" aria-hidden="true">{picked?<IconCheck size={13}/>:null}</span>
                <span className="vendor-kelivo-provider-icon" aria-hidden="true">{v.avatar||v.name.slice(0,1)}</span>
                <span className="vendor-kelivo-provider-info"><b>{v.name}</b><small>{v.keys.filter(k=>!!k.value).length} Key · {v.models.filter(m=>m.selected).length} 模型</small></span>
              </div>
            }
            if(sortMode) return <div className={'vendor-kelivo-provider-row sortrow'+(off?' off':'')} key={v.id}>
              <span className="vendor-kelivo-provider-icon" aria-hidden="true">{v.avatar||v.name.slice(0,1)}</span>
              <span className="vendor-kelivo-provider-info"><b>{v.name}</b><small>{v.keys.filter(k=>!!k.value).length} Key · {v.models.filter(m=>m.selected).length} 模型</small></span>
              <span className="vendor-sort-btns"><button type="button" aria-label={'上移 '+v.name} onClick={()=>moveVendor(v.id,-1)}><IconArrowUp size={14}/></button><button type="button" aria-label={'下移 '+v.name} onClick={()=>moveVendor(v.id,1)}><IconArrowDown size={14}/></button></span>
            </div>
            return <button type="button" className={'vendor-kelivo-provider-row'+(off?' off':'')} key={v.id} onClick={()=>openVendorPage(v.id)}>
              <span className="vendor-kelivo-provider-icon" aria-hidden="true">{v.avatar||v.name.slice(0,1)}</span>
              <span className="vendor-kelivo-provider-info"><b>{v.name}</b><small>{v.keys.filter(k=>!!k.value).length} Key · {v.models.filter(m=>m.selected).length} 模型</small></span>
              <span className={'vendor-kelivo-provider-status '+status[1]}>{status[0]}</span>
              <span className="vendor-kelivo-provider-caret"><IconChevronRight size={14}/></span>
            </button>
          }
          return <>
            {showHidden&&<div className="vendor-kelivo-provider-group vendor-hidden-group">
              {hiddenVendors.length===0?<p className="muted vendor-kelivo-empty-hint">还没有隐藏的供应商。进入某家供应商详情，打开「隐藏」后就会出现在这里。</p>:hiddenVendors.map(row)}
            </div>}
            {entries.map(([group,list])=>{
              const key=group||'_ungrouped'
              const collapsed=providerGroupOpen[key]===true
              return <div className="vendor-kelivo-provider-group" key={key}>
                {!!group&&<button type="button" className="vendor-kelivo-provider-group-head" aria-expanded={!collapsed} onClick={()=>setProviderGroupOpen(v=>({...v,[key]:!collapsed}))}><span >{collapsed?<IconChevronRight size={13}/>:<IconChevronDown size={13}/>}</span><b>{group}</b><small>{list.length}</small></button>}
                {!collapsed&&list.map(row)}
              </div>
            })}

          </>
        })()}
      </div>
      {!vendors.some(v=>{const q=vendorQuery.trim().toLowerCase();return !q||v.name.toLowerCase().includes(q)||(v.group||'').toLowerCase().includes(q)})&&<p className="muted vendor-kelivo-empty-hint">没有匹配的供应商</p>}
      {selectMode&&<div className="vendor-kelivo-batchbar vendor-select-bar">
        <button type="button" onClick={()=>setSelectedVendors(selectedVendors.length===vendors.length?[]:vendors.map(v=>v.id))}>{selectedVendors.length===vendors.length?'全不选':'全选'}</button>
        <button type="button" disabled={!selectedVendors.length} onClick={()=>{setGroupPrompt(true);setGroupDraft('')}}>分组</button>
        <button type="button" className="danger" disabled={!selectedVendors.length} onClick={()=>{
          const selected=selectedVendors.filter(id=>{const vendor=vendors.find(v=>v.id===id);return vendor&&!vendor.subscription&&!vendor.subscriptionChannel&&!vendor.subscriptionAccountId})
          if(!selected.length)return
          void confirmDialog({title:'删除供应商',message:'删除选中的 '+selected.length+' 家供应商及其 Key 与模型？',confirmLabel:'删除',danger:true}).then(ok=>{
            if(!ok) return
            commit(vendors.filter(v=>!selected.includes(v.id)))
            setSelectedVendors([]);setSelectMode(false)
          })
        }}>删除</button>
      </div>}
      {groupPrompt&&<div className="vendor-group-prompt">
        <input aria-label="新分组名称" value={groupDraft} placeholder="分组名称，留空表示未分组" onChange={e=>setGroupDraft(e.target.value)}/>
        <button type="button" onClick={()=>{
          const name=groupDraft.trim()
          commit(vendors.map(v=>selectedVendors.includes(v.id)?{...v,group:name}:v))
          setGroupPrompt(false);setGroupDraft('');setSelectedVendors([]);setSelectMode(false)
        }}>确定</button>
        <button type="button" onClick={()=>setGroupPrompt(false)}>取消</button>
      </div>}

    </>}

    {showChoice&&<div className="vendor-kelivo-sheet-overlay" role="presentation" onClick={backToList}>
      <section className="vendor-kelivo-sheet vendor-add-choice" role="dialog" aria-modal="true" aria-label="添加供应商" onClick={e=>e.stopPropagation()}>
        <header className="vendor-add-head"><button type="button" aria-label="关闭" onClick={backToList}><IconClose size={15}/></button><b>添加供应商</b><span aria-hidden="true"/></header>
        <button type="button" className="qj-row" onClick={()=>{setAddTab('openai');setNewName('OpenAI 兼容');setNewEndpoint('');setNewApiPath('');setNewKey('');setNewMultiKey(false);setNewExtraKeys([]);setNewGatewayError('');onSection('vendor:add')}}><span>API 供应商</span><small>中转或国内模型接口</small><i><IconChevronRight size={15}/></i></button>
        <button type="button" className="qj-row" onClick={()=>{setAddTab('antigravity');setNewName(ANTIGRAVITY_GATEWAY_NAME);setNewEndpoint('');setNewApiPath('');setNewKey('');setNewMultiKey(false);setNewExtraKeys([]);setNewResponseApi(false);setNewGatewayError('');onSection('vendor:add')}}><span>{ANTIGRAVITY_GATEWAY_NAME}</span><small>连接你自己的 OpenAI 兼容反代</small><i><IconChevronRight size={15}/></i></button>
      </section>
    </div>}
    {showSubscription&&<section className="vendor-subscription-page">{subscriptionPage}</section>}
    {showCatalog&&<><ModelCatalogPage vendors={vendors} onBack={backToList} onOpenVendor={id=>{openVendorPage(id);setTab('model')}}/></>}

    {showDefault&&<DefaultModelPage profiles={modelProfiles} vendors={vendors} defaultModelId={defaultModelId} setDefaultModelId={setDefaultModelId} onBack={backToList}/>}


    {showKeyManager&&active&&<section className="vendor-page vendor-key-manager-page">
      <div className="vendor-page-meta"><span>{active.name}</span></div>
      <div className="vendor-key-manager-stats">
        <div><small>总计</small><b>{active.keys.length}</b></div>
        <div><small>主号</small><b>{active.keys.filter(k=>k.role==='primary').length||(active.keys.length?1:0)}</b></div>
        <div><small>备用</small><b>{active.keys.filter(k=>k.role==='backup').length}</b></div>
      </div>
      <div className="vendor-key-manager-list">
        {active.keys.length===0?<div className="vendor-kelivo-empty"><b>还没有 API Key</b><small>添加后可设置主号与备用 Key</small></div>:active.keys.map((k,index)=><div className="vendor-key-manager-row" key={k.id}>
          <div className="vendor-key-manager-row-head">
            <span className={'vendor-key-role-pill '+(k.role==='primary'?'primary':'backup')}>{k.role==='primary'?'主号':'备用 '+(index+1)}</span>
            <input aria-label="Key 备注名" value={k.label} onChange={e=>patch(active.id,v=>({...v,keys:v.keys.map(x=>x.id===k.id?{...x,label:e.target.value}:x)}))} placeholder="备注名"/>
            <SoftSelect className="vendor-key-role" ariaLabel="Key 角色" value={k.role||'backup'} onChange={v=>setManagedKeyRole(k.id,v as 'primary'|'backup')} options={[{value:'backup',label:'备用'},{value:'primary',label:'主号'}]}/>
          </div>
          <div className="key-input-row vendor-managed-key-input">
            <input aria-label={'API Key '+(index+1)} type="text" inputMode="text" style={{WebkitTextSecurity:showKey?'none':'disc'} as any} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={k.value} onChange={e=>patch(active.id,v=>({...v,keys:v.keys.map(x=>x.id===k.id?{...x,value:e.target.value}:x)}))} placeholder="API Key"/>
            <button type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(v=>!v)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button>
            <button type="button" className="vendor-managed-key-remove" aria-label="删除这把 Key" onClick={()=>void confirmDialog({title:'删除 API Key',message:'确定删除这把 Key？',confirmLabel:'删除',danger:true}).then(ok=>{if(ok)removeManagedKey(k.id)})}><IconClose size={15}/></button>
          </div>
        </div>)}
      </div>
      <form className="vendor-key-add-card" onSubmit={e=>{e.preventDefault();addBackupKey()}}>
        <b>添加 Key</b>
        <div className="vendor-key-add-meta">
          <input aria-label="新 Key 备注名" value={keyDraft.label} onChange={e=>setKeyDraft(v=>({...v,label:e.target.value}))} placeholder="备注名"/>
          <SoftSelect className="vendor-key-role" ariaLabel="新 Key 角色" value={keyDraftRole} onChange={v=>setKeyDraftRole(v as 'primary'|'backup')} options={[{value:'backup',label:'备用'},{value:'primary',label:'主号'}]}/>
        </div>
        <div className="key-input-row vendor-managed-key-input">
          <input aria-label="新 API Key" type="text" inputMode="text" style={{WebkitTextSecurity:showKey?'none':'disc'} as any} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={keyDraft.value} onChange={e=>setKeyDraft(v=>({...v,value:e.target.value}))} placeholder="输入 API Key"/>
          <button type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(v=>!v)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button>
        </div>
        <button type="submit" className="vendor-submit" disabled={!keyDraft.value.trim()}><IconPlus className="ui-icon-inline" size={14}/> 添加 Key</button>

      </form>
    </section>}

    {importOpen&&<div className="vendor-kelivo-sheet-overlay" role="presentation" onClick={()=>setImportOpen(false)}>
      <section className="vendor-kelivo-sheet vendor-import-sheet" role="dialog" aria-modal="true" aria-label="导入供应商" onClick={e=>e.stopPropagation()}>
        <div className="vendor-kelivo-sheet-grip"/>
        <header className="vendor-import-head"><b>导入供应商</b><button type="button" aria-label="关闭导入" onClick={()=>setImportOpen(false)}><IconClose size={15}/></button></header>
        <p className="vendor-import-hint">粘贴 Kelivo 导出的模型配置 JSON：数组，每项含 name / apiEndpoint / apiKey / modelName。只迁移地址、Key 与模型名。</p>
        <textarea className="vendor-import-text" aria-label="Kelivo 配置 JSON" placeholder="粘贴 Kelivo 配置 JSON" value={importText} onChange={e=>setImportText(e.target.value)}/>
        {!!importMsg&&<p className="vendor-import-msg" role="status">{importMsg}</p>}
        <div className="vendor-import-actions">
          <button type="button" onClick={()=>setImportOpen(false)}>取消</button>
          <button type="button" className="primary" onClick={()=>{
            const configs=parseKelivoModelConfigs(importText)
            if(!configs){setImportMsg('没有解析到可导入的配置，请贴完整的 JSON 数组');return}
            const converted=kelivoConfigsToVendors(configs,vendors)
            const summary=kelivoImportSummary(converted)
            commit([...vendors,...converted])
            setImportMsg(`已导入 ${summary.vendors} 家供应商 / ${summary.models} 个模型 / ${summary.keys} 把 Key`)
            setImportText('')
          }}>导入</button>
        </div>
      </section>
    </div>}

    {showNew&&<div className="vendor-kelivo-sheet-overlay vendor-add-overlay" role="presentation" onClick={()=>onSection('vendor:choose')}>
      <section className="vendor-kelivo-sheet vendor-add-sheet" role="dialog" aria-modal="true" aria-label="添加供应商" onClick={e=>e.stopPropagation()}>
        <div className="vendor-kelivo-sheet-grip"/>
        <header className="vendor-add-head"><button type="button" aria-label="返回" onClick={()=>onSection('vendor:choose')}><IconClose size={15}/></button><b>添加供应商</b><span aria-hidden="true"/></header>
        <div className="vendor-add-tabs" role="tablist" aria-label="供应商类型">
          {([['openai','OpenAI'],['google','Google'],['claude','Claude'],['antigravity','Antigravity']] as const).map(([id,label])=>(
            <button type="button" key={id} role="tab" aria-selected={addTab===id} className={addTab===id?'active':''} onClick={()=>{
              if(addTab===id)return
              setAddTab(id)
              if(id==='antigravity'||addTab==='antigravity'){
                setNewKey('');setNewMultiKey(false);setNewExtraKeys([]);setNewApiPath('');setNewResponseApi(false);setNewGatewayError('')
              }
              if(id==='antigravity'){setNewName(ANTIGRAVITY_GATEWAY_NAME);setNewEndpoint('')}
              if(id==='openai'){setNewName('OpenAI');setNewEndpoint('https://api.openai.com/v1')}
              if(id==='google'){setNewName('Gemini');setNewEndpoint('https://generativelanguage.googleapis.com/v1beta')}
              if(id==='claude'){setNewName('Claude');setNewEndpoint('https://api.anthropic.com/v1')}
            }}>{label}</button>))}
        </div>
        {<form className="vendor-add-form" onSubmit={addVendor}>
          {addTab==='antigravity'&&<p className="vendor-url-hint">通过你自己的 Antigravity 网关连接。这里只接受网关的 Token / Key，不登录 Google 账号。</p>}
          <label className="vendor-config-info vendor-config-switch"><span>启用</span><input type="checkbox" checked={newEnabled} onChange={e=>setNewEnabled(e.target.checked)}/></label>
          {addTab==='openai'&&<label className="vendor-config-info vendor-config-switch"><span>Response API <small>使用 /responses 端点</small></span><input type="checkbox" checked={newResponseApi} onChange={e=>setNewResponseApi(e.target.checked)}/></label>}
          <label className="vendor-field">名称<input aria-label="供应商名称" value={newName} onChange={e=>setNewName(e.target.value)} placeholder="例如 OpenAI"/></label>
          <label className="vendor-field">{addTab==='antigravity'?'网关 Token / Key':'API Key'} <div className="key-input-row"><input aria-label="API Key" type="text" inputMode="text" style={{WebkitTextSecurity:"disc"} as any} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={newKey} onChange={e=>setNewKey(e.target.value)} placeholder={addTab==='antigravity'?'网关签发的 Token / Key':'例如 sk-…'}/></div></label>
          <label className="vendor-field">API Base URL<input aria-label="API Base URL" value={newEndpoint} onChange={e=>{setNewEndpoint(e.target.value);setNewGatewayError('')}} placeholder={addTab==='antigravity'?'请输入你的网关 Base URL':'https://…/v1'}/></label>
          {newGatewayError&&<p className="vendor-url-hint" role="alert">{newGatewayError}</p>}
          <p className="vendor-url-hint">请求地址 <b>{requestUrlPreview||'填写 Base URL 后显示'}</b></p>
          {addTab==='openai'&&!newResponseApi&&<label className="vendor-field">API 路径<input aria-label="API 路径" value={newApiPath} onChange={e=>setNewApiPath(e.target.value)} placeholder={DEFAULT_API_PATH}/></label>}
          <label className="vendor-multi-toggle"><input type="checkbox" checked={newMultiKey} onChange={e=>{setNewMultiKey(e.target.checked);if(e.target.checked&&newExtraKeys.length===0)setNewExtraKeys([{id:crypto.randomUUID(),label:'',value:'',visible:false}])}}/> 启用多 Key 模式</label>
          {newMultiKey&&<div className="vendor-new-keys">{newExtraKeys.map((k,i)=><div className="vendor-new-key" key={k.id}><input aria-label={'备用 Key '+(i+1)+' 备注'} value={k.label} onChange={e=>setNewExtraKeys(a=>a.map(x=>x.id===k.id?{...x,label:e.target.value}:x))} placeholder="备注"/><input aria-label={'备用 API Key '+(i+1)} type="text" inputMode="text" style={{WebkitTextSecurity:k.visible?'none':'disc'} as any} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={k.value} onChange={e=>setNewExtraKeys(a=>a.map(x=>x.id===k.id?{...x,value:e.target.value}:x))} placeholder="API Key"/><button type="button" aria-label={k.visible?'隐藏 Key':'显示 Key'} onClick={()=>setNewExtraKeys(a=>a.map(x=>x.id===k.id?{...x,visible:!x.visible}:x))} >{k.visible?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button><button type="button" aria-label="删除备用 Key" onClick={()=>setNewExtraKeys(a=>a.filter(x=>x.id!==k.id))}><IconClose size={15}/></button></div>)}<button type="button" className="vendor-add-key" aria-label="添加一把 Key" onClick={()=>setNewExtraKeys(a=>[...a,{id:crypto.randomUUID(),label:'',value:'',visible:false}])}><IconPlus size={15}/></button></div>}
          <button type="submit" className="vendor-submit"><IconPlus className="ui-icon-inline" size={14}/> 添加</button>
        </form>}
      </section>
    </div>}

    {active&&!showKeyManager&&<section className="vendor-page">
      <div className="vendor-inline-toolbar">
        <span className="vendor-inline-meta">{pickedModels.length} 个模型</span>
        <div className="vendor-kelivo-head-actions vendor-actions-text">
          <button type="button" aria-label="测试连接" title="测试连接" disabled={testState.busy} onClick={()=>void testVendor(active)}><IconTest size={14}/></button>
          <button type="button" aria-label="删除供应商" title="删除供应商" className="danger" onClick={()=>void deleteVendor(active)}><IconTrash size={14}/></button>
        </div>
      </div>
      {testState.text&&<p className="vendor-url-hint" role="status">{testState.text}</p>}
      <div className="vendor-card open" key={active.id}>
      <div className="vendor-tabs" role="tablist" aria-label="供应商设置">
        <button type="button" role="tab" aria-selected={tab==='config'} className={tab==='config'?'active':''} onClick={()=>{setTab('config');setModelSelectMode(false);setBatchIds([])}}>配置</button>
        <button type="button" role="tab" aria-selected={tab==='model'} className={tab==='model'?'active':''} onClick={()=>{setTab('model');setModelSelectMode(false);setBatchIds([])}}>模型</button>
      </div>

      {tab==='config'&&<div className="vendor-card-body vendor-config-kelivo">
        <div className="vendor-config-hero"><b>接口协议</b>{active.providerType==='antigravity'?<span>OpenAI 兼容 · Antigravity 网关</span>:<SoftSelect className="vendor-config-select" ariaLabel="接口协议" value={active.apiProtocol||(active.responseApi?'responses':'openai')} onChange={v=>patch(active.id,x=>({...x,apiProtocol:v as 'openai'|'responses'|'anthropic'|'gemini',responseApi:v==='responses'}))} options={[{value:'openai',label:'OpenAI 兼容'},{value:'responses',label:'OpenAI Responses'},{value:'anthropic',label:'Claude Messages'},{value:'gemini',label:'Gemini 原生'}]}/>}</div>
        <div className="vendor-config-menu">
          <div className="vendor-config-pair two">
            <label className="vendor-config-info vendor-config-switch"><span>隐藏</span><input type="checkbox" checked={active.hidden===true} onChange={e=>patch(active.id,x=>({...x,hidden:e.target.checked}))}/></label>
            <label className="vendor-config-info vendor-config-switch"><span>启用</span><input type="checkbox" checked={active.enabled!==false} onChange={e=>patch(active.id,x=>({...x,enabled:e.target.checked}))}/></label>
          </div>
          <label className="vendor-config-info vendor-config-switch"><span>多 Key 模式</span><input type="checkbox" checked={showBackupKeys} onChange={e=>setShowBackupKeys(e.target.checked)}/></label>
          {showBackupKeys&&<div className="vendor-inline-keys">
            {active.keys.length===0?<p className="vendor-inline-empty">还没有 API Key，添加后可设置主号与备用。</p>:active.keys.map((k,index)=><div className="vendor-key-manager-row" key={k.id}>
              <div className="vendor-key-manager-row-head">
                <span className={'vendor-key-role-pill '+(k.role==='primary'?'primary':'backup')}>{k.role==='primary'?'主号':'备用 '+(index+1)}</span>
                <input aria-label="Key 备注名" value={k.label} onChange={e=>patch(active.id,v=>({...v,keys:v.keys.map(x=>x.id===k.id?{...x,label:e.target.value}:x)}))} placeholder="备注名"/>
                <SoftSelect className="vendor-key-role" ariaLabel="Key 角色" value={k.role||'backup'} onChange={v=>setManagedKeyRole(k.id,v as 'primary'|'backup')} options={[{value:'backup',label:'备用'},{value:'primary',label:'主号'}]}/>
              </div>
              <div className="key-input-row vendor-managed-key-input">
                <input aria-label={'API Key '+(index+1)} type="text" inputMode="text" style={{WebkitTextSecurity:showKey?'none':'disc'} as any} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={k.value} onChange={e=>patch(active.id,v=>({...v,keys:v.keys.map(x=>x.id===k.id?{...x,value:e.target.value}:x)}))} placeholder="输入 API Key"/>
                <button type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(v=>!v)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button>
                <button type="button" className="vendor-managed-key-remove" aria-label="删除这把 Key" onClick={()=>void confirmDialog({title:'删除 API Key',message:'确定删除这把 Key？',confirmLabel:'删除',danger:true}).then(ok=>{if(ok)removeManagedKey(k.id)})}><IconClose size={15}/></button>
              </div>
            </div>)}
            <form className="vendor-key-add-card inline" onSubmit={e=>{e.preventDefault();addBackupKey()}}>
              <b>添加 Key</b>
              <div className="vendor-key-add-meta">
                <input aria-label="新 Key 备注名" value={keyDraft.label} onChange={e=>setKeyDraft(v=>({...v,label:e.target.value}))} placeholder="备注名"/>
                <SoftSelect className="vendor-key-role" ariaLabel="新 Key 角色" value={keyDraftRole} onChange={v=>setKeyDraftRole(v as 'primary'|'backup')} options={[{value:'backup',label:'备用'},{value:'primary',label:'主号'}]}/>
              </div>
              <div className="key-input-row vendor-managed-key-input">
                <input aria-label="新 API Key" type="text" inputMode="text" style={{WebkitTextSecurity:showKey?'none':'disc'} as any} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={keyDraft.value} onChange={e=>setKeyDraft(v=>({...v,value:e.target.value}))} placeholder="输入 API Key"/>
                <button type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(v=>!v)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button>
              </div>
              <button type="submit" className="vendor-submit" disabled={!keyDraft.value.trim()}><IconPlus className="ui-icon-inline" size={14}/> 添加 Key</button>
            </form>
          </div>}
          <button type="button" className="vendor-config-more-head" aria-expanded={showMore} onClick={()=>setShowMore(v=>!v)}>其他设置<span aria-hidden="true" >{showMore?<IconChevronUp size={14}/>:<IconChevronDown size={14}/>}</span></button>
          {showMore&&<>
            <label className="vendor-config-info vendor-config-switch"><span>发送会话缓存键 <small>OpenAI prompt_cache_key</small></span><input type="checkbox" checked={!!active.promptCacheKey} onChange={e=>patch(active.id,x=>({...x,promptCacheKey:e.target.checked}))}/></label>
            <div className="vendor-config-info"><span>图片与请求预算</span><span className="vendor-soon">继承默认</span></div>
          </>}
        </div>
        <div className="vendor-config-section-title">连接设置</div>
        <div className="vendor-config-fields">
          <label className="vendor-field">名称<input aria-label="供应商名称" value={active.name} onChange={e=>patch(active.id,x=>({...x,name:e.target.value}))} placeholder="供应商名称"/></label>
          <datalist id="vendor-group-options">{[...new Set(vendors.map(v=>v.group).filter(Boolean))].map(g=><option key={g} value={g}/>)}</datalist>

          <label className="vendor-field">API Key <div className="vendor-key-input"><input aria-label="API Key" type="text" inputMode="text" style={{WebkitTextSecurity:showKey?'none':'disc'} as any} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={primary?.value||''} onChange={e=>setPrimary(e.target.value)}
            onBlur={e=>{if(active.providerType==='antigravity')setPrimary(normalizeAntigravityToken(e.target.value))}}
            placeholder={active.providerType==='antigravity'?'输入网关 Token / Key':'输入 API Key'}/><button type="button" className="paste-key-btn key-eye-btn" aria-label={showKey?'隐藏 Key':'显示 Key'} onClick={()=>setShowKey(s=>!s)}>{showKey?<IconEyeOff size={15}/>:<IconEye size={15}/>}</button></div></label>
          {active.providerType==='antigravity'
            ? <AntigravityEndpointField endpoint={active.endpoint} onCommit={endpoint=>patch(active.id,x=>({...x,endpoint}))}/>
            : <label className="vendor-field">API Base URL<input aria-label="API Base URL" type="url" autoCapitalize="off" spellCheck={false} value={active.endpoint} onChange={e=>patch(active.id,x=>({...x,endpoint:e.target.value}))} placeholder="https://api.example.com/v1"/></label>}
          {active.providerType!=='antigravity'&&(!active.apiProtocol||active.apiProtocol==='openai')&&!active.responseApi&&<label className="vendor-field">API 路径<input aria-label="API 路径" type="text" autoCapitalize="off" spellCheck={false} value={active.apiPath||''} onChange={e=>patch(active.id,x=>({...x,apiPath:e.target.value}))} placeholder={DEFAULT_API_PATH}/></label>}
        </div>

      </div>}

      {tab==='model'&&<div className="vendor-card-body vendor-kelivo-model-page">
        {active.providerType==='antigravity'&&<p className="vendor-url-hint">模型 ID 按网关返回的值填写；加入聚合时，在聚合设置里映射到对应逻辑模型。</p>}
        <div className="vendor-kelivo-added">
          {pickedModels.length>0&&pickedModels.some(m=>m.hidden)&&<div className="vendor-kelivo-added-group vendor-hidden-models">
            <button type="button" className="vendor-kelivo-added-group-head" aria-expanded={addedGroupOpen._hidden!==false} onClick={()=>setAddedGroupOpen(v=>({...v,_hidden:v._hidden!==false?false:true}))}>
              <span >{addedGroupOpen._hidden!==false?<IconChevronDown size={13}/>:<IconChevronRight size={13}/>}</span><b>隐藏模型</b><small>{pickedModels.filter(m=>m.hidden).length}</small>
            </button>
            {addedGroupOpen._hidden!==false&&pickedModels.filter(m=>m.hidden).map(m=>{
              const spec=specForModel(active,m.id); const brand=brandOf(m.id); const BrandIcon=brand.icon
              return <div className="vendor-kelivo-added-row hidden-model" key={m.id}>
                <span className={'vendor-model-brand '+brand.cls} aria-hidden="true"><BrandIcon size={14}/></span>
                <button type="button" className="vendor-kelivo-model-label" onClick={()=>setSpecTarget(m.id)}><b>{spec.displayName||m.name||m.id}</b><ModelChips spec={spec}/></button>
                <button type="button" className="vendor-model-hide on" aria-label="取消隐藏" onClick={()=>patch(active.id,v=>({...v,models:v.models.map(x=>x.id===m.id?{...x,hidden:false}:x)}))}><IconEyeOff size={14}/></button>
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
                  {!modelSelectMode&&<button type="button" className="vendor-model-card-more" aria-label={'移除 '+m.id} onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();void confirmDialog({title:'移除模型',message:'从「'+active.name+'」移除 '+m.id+'？之后可以重新添加。',confirmLabel:'移除',danger:true}).then(ok=>{if(ok)unpickModel(active.id,m.id)})}}><IconClose size={16}/></button>}
                </div>
              })}
            </div>}
        </div>
        <div className="vendor-kelivo-bottomdock">
          {modelSelectMode?<div className="vendor-kelivo-batchbar">
            <button type="button" onClick={()=>setBatchIds(batchIds.length===pickedModels.length?[]:pickedModels.map(m=>m.id))}>{batchIds.length===pickedModels.length&&pickedModels.length?'全不选':'全选'}</button>
            <button type="button" className="probe" disabled={!batchIds.length} onClick={()=>{setModelSelectMode(false);void runCapTest(active,batchIds)}}>测试</button>
            <button type="button" className="danger" aria-label="删除所选模型" disabled={!batchIds.length} onClick={()=>void removeSelected(active)}><IconTrash size={15}/></button>
            <button type="button" className="exit" aria-label="退出多选" onClick={()=>{setModelSelectMode(false);setBatchIds([])}}><IconClose size={15}/></button>
          </div>:<div className="vendor-kelivo-floating-actions">
            <button type="button" aria-label="获取模型列表" title="获取模型列表" onClick={()=>{setModelSheetQuery('');setModelSheetOpen(true);if(!remoteIds.length)void fetchRemote(active)}}><IconGrid size={15}/></button>
            <button type="button" aria-label="手动添加模型" title="手动添加模型" onClick={()=>setCustomModelOpen(v=>!v)}><IconPlus size={15}/></button>
          </div>}
        </div>
        {capTest&&<div className="vendor-cap-layer" role="presentation" onClick={()=>setCapTest(null)}>
          <section className="vendor-cap-card" role="dialog" aria-label="模型测试" onClick={e=>e.stopPropagation()}>
            <header className="vendor-cap-head"><b>模型测试</b><button type="button" aria-label="关闭测试" onClick={()=>setCapTest(null)}><IconClose size={15}/></button></header>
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
          </section>
        </div>}
        {customModelOpen&&<div className="vendor-kelivo-custom"><input aria-label="手动添加模型 ID" value={modelDraft} placeholder="输入模型 ID" onChange={e=>setModelDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&modelDraft.trim()){pickModel(active.id,modelDraft.trim());setModelDraft('');setCustomModelOpen(false)}}}/><button type="button" onClick={()=>{if(!modelDraft.trim())return;pickModel(active.id,modelDraft.trim());setModelDraft('');setCustomModelOpen(false)}}>添加</button><button type="button" onClick={()=>setCustomModelOpen(false)}>取消</button></div>}
        {modelSheetOpen&&<div className="vendor-kelivo-sheet-overlay" role="presentation" onClick={()=>setModelSheetOpen(false)}>
          <section className="vendor-kelivo-sheet vendor-model-select-sheet" role="dialog" aria-modal="true" aria-label={'从 '+active.name+' 添加模型'} onClick={e=>e.stopPropagation()}>
            <div className="vendor-kelivo-sheet-grip"/>
            <div className="vendor-kelivo-sheet-search">
              <span aria-hidden="true"><IconSearch size={15}/></span><input aria-label="在可用模型中搜索" autoFocus value={modelSheetQuery} onChange={e=>setModelSheetQuery(e.target.value)} placeholder="输入模型名称筛选"/>
              <button type="button" aria-label="全选" title="全选" onClick={()=>pickModels(active.id,[...new Set([...remoteIds,...pickedModels.map(m=>m.id)])].filter(id=>id.toLowerCase().includes(modelSheetQuery.trim().toLowerCase())))}><IconCheck size={14}/></button>
              <button type="button" aria-label="刷新当前供应商模型" disabled={listState.loading} onClick={()=>void fetchRemote(active)}>{listState.loading?<IconMore size={14}/>:<IconRefresh size={14}/>}</button>
            </div>
            {listState.error&&<p className="mcp-error" role="alert">{listState.error}</p>}
            {listState.loading&&<p className="muted">正在读取「{active.name}」的模型…</p>}
            <div className="vendor-kelivo-sheet-items">
              {groupModelsByName([...new Set([...remoteIds,...pickedModels.map(m=>m.id)])].filter(id=>id.toLowerCase().includes(modelSheetQuery.trim().toLowerCase()))).map(g=><div className="vendor-kelivo-sheet-group" key={g.id}>
                <div className="vendor-kelivo-sheet-group-head"><button type="button" className="vendor-kelivo-sheet-group-toggle" aria-expanded={!sheetGroupOpen[g.id]} onClick={()=>setSheetGroupOpen(v=>({...v,[g.id]:!v[g.id]}))}><span>{sheetGroupOpen[g.id]?<IconChevronRight size={13}/>:<IconChevronDown size={13}/>}</span><b>{g.label}</b><small>{g.models.length}</small></button><button type="button" className="vendor-kelivo-sheet-group-add" aria-label={'添加 '+g.label+' 全部模型'} onClick={()=>pickModels(active.id,g.models)}><IconPlus size={14}/></button></div>
                {!sheetGroupOpen[g.id]&&g.models.map(id=>{const added=pickedModels.some(m=>m.id===id);const brand=brandOf(id);const BrandIcon=brand.icon;return <div className={'vendor-kelivo-sheet-model'+(added?' added':'')} key={id}><span className={'vendor-model-brand '+brand.cls} aria-hidden="true"><BrandIcon size={14}/></span><div className="vendor-kelivo-model-label"><b>{id}</b><ModelChips spec={inferModelSpec(id)} dense/></div><button type="button" aria-label={(added?'移除 ':'添加 ')+id} onClick={()=>toggleModel(active.id,id,added)} >{added?<IconMinus size={14}/>:<IconPlus size={14}/>}</button></div>})}
              </div>)}
              {!listState.loading&&!remoteIds.length&&<div className="vendor-kelivo-empty"><b>尚未获取模型</b><small>点击右上角刷新，或关闭弹层后手动添加模型</small></div>}
            </div>
            <button type="button" className="vendor-kelivo-sheet-done" onClick={()=>setModelSheetOpen(false)}>完成 · 已添加 {pickedModels.length} 个</button>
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


function AntigravityEndpointField({endpoint,onCommit}:{endpoint:string;onCommit:(value:string)=>void}){
  const [draft,setDraft]=useState(endpoint)
  const [error,setError]=useState('')
  useEffect(()=>{setDraft(endpoint)},[endpoint])
  function apply(){
    if(draft===endpoint)return
    const value=normalizeAntigravityBaseUrl(draft)
    if(value){setError('');setDraft(value);onCommit(value);return}
    setDraft(endpoint)
    setError('地址未保存。'+ANTIGRAVITY_GATEWAY_URL_HINT)
  }
  return <>
    <label className="vendor-field">API Base URL<input aria-label="API Base URL" type="url" autoCapitalize="off" spellCheck={false}
      value={draft} placeholder="请输入你的网关 Base URL" onChange={e=>{setDraft(e.target.value);setError('')}} onBlur={apply}
      onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/></label>
    <p className="vendor-url-hint">Android 上的 localhost 指手机本身；电脑网关请填写手机能访问的局域网地址。</p>
    {error&&<p className="vendor-url-hint" role="alert">{error}</p>}
  </>
}
