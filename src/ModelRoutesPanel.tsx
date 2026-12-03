import { useEffect, useState } from 'react'
import { pushBackHandler } from './backStack.mjs'
import './ModelRoutesPanel.css'
import { SoftSelect, type SoftOption } from './SoftSelect'
import { logicalModelId, type ModelRoute } from './modelRoutes.mjs'
import { DEFAULT_ROUTE_COOLDOWN_MS, MAX_AGGREGATE_GROUPS, MAX_AGGREGATE_MODELS, MAX_AGGREGATE_NODES, type RouteAggregate, type RouteAggregateNode } from './routeState.mjs'
import type { Vendor } from './vendors.mjs'
import { IconArrowDown, IconArrowUp, IconCheck, IconEdit, IconPlus, IconTrash } from './icons'
import { confirmDialog } from './uiDialog'

// 模型面板里的线路编辑区：和「选择模型 / 账号登录」同一套半屏视觉，
// 不新造弹窗。用户在这里看线路、设主线路、手动固定、启用/停用、增删线路。
type Props = {
  logicalId: string
  defaultModel: string
  routes: ModelRoute[]
  vendors: Vendor[]
  fixedRouteId: string
  onAdd: (patch: Partial<ModelRoute>) => void
  onUpdate: (routeId: string, patch: Partial<ModelRoute>) => void
  onRemove: (routeId: string) => void
  onPrimary: (routeId: string) => void
  onFixed: (routeId: string) => void
}

const str = (v: string) => v.trim()

export function ModelRoutesPanel({ logicalId, defaultModel, routes, vendors, fixedRouteId, onAdd, onUpdate, onRemove, onPrimary, onFixed }: Props) {
  const [label, setLabel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState(defaultModel)
  const [keyChoice, setKeyChoice] = useState('')
  const [inlineKey, setInlineKey] = useState('')
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [showMore, setShowMore] = useState(false)
  useEffect(() => adding ? pushBackHandler(() => { if (showMore) setShowMore(false); else setAdding(false); return true }) : undefined, [adding, showMore])

  const keyOptions: SoftOption[] = [
    { value: '__inline__', label: '手动填写 API Key' },
    ...(Array.isArray(vendors) ? vendors : []).flatMap(v => (Array.isArray(v.keys) ? v.keys : [])
      .filter(k => k && k.id && k.value && v.enabled !== false && v.endpoint?.trim())
      .map(k => ({ value: k.id, label: (v.name || v.id) + ' · ' + (k.label || 'Key') }))),
  ]

  const source = keyChoice || keyOptions.find(option => option.value !== '__inline__')?.value || '__inline__'
  const vendor = vendors.find(v => v.keys?.some(k => k.id === source))

  const submit = () => {
    const url = vendor ? str(vendor.endpoint) : str(baseUrl)
    const key = source === '__inline__' ? str(inlineKey) : ''
    if (!url) { setError('请填写接口地址'); return }
    if (!/^https?:\/\//i.test(url)) { setError('接口地址需以 http:// 或 https:// 开头'); return }
    if (!key && source === '__inline__') { setError('请填写 API Key，或改用「引用现有 Key」'); return }
    onAdd({
      label: str(label) || vendor?.name || '线路 ' + (routes.length + 1),
      baseUrl: url.replace(/\/+$/, ''),
      apiPath: vendor?.apiPath || '',
      model: str(model) || defaultModel || logicalId,
      keyId: source === '__inline__' ? '' : source,
      apiKey: key,
      vendorId: source === '__inline__' ? '' : (vendor?.id || ''),
      enabled: true,
    })
    setLabel(''); setBaseUrl(''); setInlineKey(''); setError('')
  }

  return <div className="route-panel" id="model-routes-panel" data-logical-id={logicalId}>
    <div className="route-panel-head">
      <b>线路 · {logicalId}</b>
      <small>主线路优先，网络 / 限流故障自动切下一条</small>
    </div>
    <div className="route-list">
      {routes.length === 0 && <p className="route-empty">还没有线路。下面添加一条，或用现有模型预设直接聊天。</p>}
      {routes.map(r => <div className={'route-item' + (r.primary ? ' primary' : '') + (r.enabled ? '' : ' off')} key={r.id} data-route-id={r.id}>
        <div className="route-item-top">
          <span className="route-dot" aria-hidden="true" />
          <b>{r.label}</b>
          {r.primary && <em>主线路</em>}
          {fixedRouteId === r.id && <em className="fixed">已固定</em>}
          {!r.enabled && <em className="muted">已停用</em>}
        </div>
        <small>{r.baseUrl || r.chatUrl || '未填地址'} · {r.model}</small>
        <div className="route-actions">
          <button type="button" onClick={() => onPrimary(r.id)}>设为首选</button>
          <button type="button" className={fixedRouteId === r.id ? 'active' : ''} onClick={() => onFixed(fixedRouteId === r.id ? '' : r.id)}>
            {fixedRouteId === r.id ? '取消固定' : '固定'}
          </button>
          <button type="button" onClick={() => onUpdate(r.id, { enabled: !r.enabled })}>{r.enabled ? '停用' : '启用'}</button>
          <button type="button" className="route-remove" onClick={() => void confirmDialog({title:'删除线路',message:'删除「'+r.label+'」？',confirmLabel:'删除',danger:true}).then(ok=>{if(ok)onRemove(r.id)})}>删除</button>
        </div>
      </div>)}
    </div>
    <details className="route-add" open={adding} onToggle={event => { const open = event.currentTarget.open; setAdding(open); if (!open) setShowMore(false) }}>
      <summary>添加线路</summary>
      <div className="route-add-grid">
        <SoftSelect value={source} options={keyOptions} onChange={setKeyChoice} ariaLabel="选择账号"/>
        {source === '__inline__' && <>
          <input aria-label="接口地址" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="接口地址"/>
          <input aria-label="线路 API Key" type="password" value={inlineKey} onChange={e => setInlineKey(e.target.value)} placeholder="API Key"/>
        </>}
        <details open={showMore} onToggle={event => setShowMore(event.currentTarget.open)}><summary>更多设置</summary>
          <input aria-label="线路名称" value={label} onChange={e => setLabel(e.target.value)} placeholder={vendor?.name || '线路名称'}/>
          <input aria-label="实际模型 ID" value={model} onChange={e => setModel(e.target.value)} placeholder="实际模型 ID"/>
        </details>
      </div>
      <div className="route-add-foot">
        <small>API Key 只保存在这台设备，不进云端快照、不写入仓库。</small>
        <button type="button" className="route-add-btn" onClick={submit}><IconPlus className="ui-icon-inline" size={14}/> 添加线路</button>
      </div>
      {error && <p className="route-error">{error}</p>}
    </details>
  </div>
}

// Named aggregate groups are separate from legacy single-model routes. A group
// only applies after the user chooses it and one logical model in that group.
const defaultCooldown=DEFAULT_ROUTE_COOLDOWN_MS/1000
const reservedModelIds=new Set(['__proto__','constructor','prototype'])
type LogicalChoice={id:string;label:string}
type AggregateProps={
  groups:RouteAggregate[]
  vendors:Vendor[]
  logicalModels:LogicalChoice[]
  selectedGroupId?:string
  selectedLogicalId?:string
  query?:string
  routeHealth?:Record<string,number>
  onSave:(group:RouteAggregate)=>void
  onRemove:(groupId:string)=>void
  onPick?:(groupId:string,logicalId:string)=>void
}
type Editor={group:RouteAggregate;cooldown:string;manualId:string;editingNode:string;error:string}

const safeLogicalId=(input:string)=>{
  const id=logicalModelId(input)
  return id&&!reservedModelIds.has(id)?id:''
}
const canUseVendor=(vendor:Vendor|undefined)=>!!vendor&&vendor.enabled!==false&&(
  !!vendor.subscription||!!vendor.subscriptionChannel||!!vendor.subscriptionAccountId||
  (!!vendor.endpoint?.trim()&&!!vendor.keys?.some(key=>key.value?.trim()))
)
const validMapping=(node:RouteAggregateNode,logicalId:string,vendors:Vendor[])=>{
  const vendor=vendors.find(row=>row.id===node.vendorId)
  return node.enabled&&canUseVendor(vendor)&&(!node.keyId||!!vendor?.keys?.some(key=>key.id===node.keyId&&key.value?.trim()))&&
    Object.hasOwn(node.models,logicalId)&&node.models[logicalId].trim()!==''
}
const duplicateGroup=(group:RouteAggregate):RouteAggregate=>({...group,logicalIds:[...group.logicalIds],
  nodes:group.nodes.map(node=>({...node,models:{...node.models}}))})

export function ModelAggregatePanel({groups,vendors,logicalModels,selectedGroupId='',selectedLogicalId='',query='',routeHealth,onSave,onRemove,onPick}:AggregateProps){
  const [editor,setEditor]=useState<Editor|null>(null)
  const currentDraftId=editor?.group.id
  useEffect(()=>currentDraftId?pushBackHandler(()=>{setEditor(null);return true}):undefined,[currentDraftId])
  const modelLabels=new Map(logicalModels.map(model=>[safeLogicalId(model.id),model.label]))
  for(const id of [...groups.flatMap(group=>group.logicalIds),...(editor?.group.logicalIds||[])]){
    if(!modelLabels.has(id))modelLabels.set(id,id)
  }
  modelLabels.delete('')
  const onChange=(next:(draft:Editor)=>Editor)=>setEditor(draft=>draft?{...next(draft),error:''}:null)
  const patchGroup=(patch:Partial<RouteAggregate>)=>onChange(draft=>({...draft,group:{...draft.group,...patch}}))
  const patchNode=(nodeId:string,patch:Partial<RouteAggregateNode>)=>onChange(draft=>({...draft,
    group:{...draft.group,nodes:draft.group.nodes.map(node=>node.id===nodeId?{...node,...patch}:node)}
  }))
  const startNew=()=>{
    if(groups.length>=MAX_AGGREGATE_GROUPS)return
    setEditor({group:{id:crypto.randomUUID(),name:'',logicalIds:[],nodes:[],cooldownMs:defaultCooldown*1000},
      cooldown:String(defaultCooldown),manualId:'',editingNode:'',error:''})
  }
  const editExisting=(group:RouteAggregate)=>setEditor({group:duplicateGroup(group),cooldown:String(group.cooldownMs/1000),
    manualId:'',editingNode:group.nodes[0]?.id||'',error:''})
  const toggleLogical=(logicalId:string,chosen:boolean)=>onChange(draft=>{
    const logicalIds=chosen?[...draft.group.logicalIds,logicalId]:draft.group.logicalIds.filter(id=>id!==logicalId)
    return {...draft,group:{...draft.group,logicalIds:logicalIds.slice(0,MAX_AGGREGATE_MODELS)}}
  })
  const addLogical=(input:string)=>{
    const id=safeLogicalId(input)
    if(!id){setEditor(old=>old?{...old,error:'请填写有效的逻辑模型 ID'}:null);return}
    onChange(draft=>({...draft,manualId:'',group:{...draft.group,
      logicalIds:[...new Set([...draft.group.logicalIds,id])].slice(0,MAX_AGGREGATE_MODELS)}}))
  }
  const addNode=()=>onChange(draft=>{
    const id=crypto.randomUUID(),vendorId=vendors.find(canUseVendor)?.id||''
    const node:RouteAggregateNode={id,vendorId,keyId:'',models:{},enabled:true}
    return {...draft,editingNode:id,group:{...draft.group,nodes:[...draft.group.nodes,node].slice(0,MAX_AGGREGATE_NODES)}}
  })
  const moveNode=(nodeId:string,direction:number)=>onChange(draft=>{
    const nodes=[...draft.group.nodes],index=nodes.findIndex(node=>node.id===nodeId),next=index+direction
    if(index<0||next<0||next>=nodes.length)return draft
    ;[nodes[index],nodes[next]]=[nodes[next],nodes[index]]
    return {...draft,group:{...draft.group,nodes}}
  })
  const submit=()=>{
    if(!editor)return
    const {group,cooldown}=editor
    const name=group.name.trim(),seconds=Number(cooldown)
    const fail=(error:string)=>setEditor(draft=>draft?{...draft,error}:null)
    if(!name)return fail('请填写聚合名称')
    if(groups.some(previous=>previous.id!==group.id&&previous.name.toLocaleLowerCase()===name.toLocaleLowerCase()))return fail('已有同名聚合，请换个名称')
    if(!Number.isInteger(seconds)||seconds<15||seconds>1800)return fail('冷却时间须为 15–1800 秒的整数')
    if(!group.logicalIds.length)return fail('至少选择一个逻辑模型')
    if(!group.nodes.length)return fail('至少添加一个供应商节点')
    for(const node of group.nodes){
      if(!node.enabled)continue
      const vendor=vendors.find(v=>v.id===node.vendorId)
      if(!canUseVendor(vendor))return fail('有启用的节点没有可用供应商。请补齐供应商配置，或先停用该节点')
      if(node.keyId&&!vendor?.keys.some(key=>key.id===node.keyId&&key.value.trim()))return fail('有节点引用的密钥已失效。请选择有效密钥或使用自动选密钥')
    }
    const missing=group.logicalIds.find(id=>!group.nodes.some(node=>validMapping(node,id,vendors)))
    if(missing)return fail('「'+missing+'」没有启用的节点填写实际模型 ID')
    const nodes=group.nodes.map(node=>({...node,models:Object.fromEntries(
      group.logicalIds.filter(id=>Object.hasOwn(node.models,id)&&node.models[id].trim()).map(id=>[id,node.models[id].trim()])
    )}))
    onSave({...group,name,nodes,cooldownMs:seconds*1000})
    setEditor(null)
  }
  const search=query.trim().toLocaleLowerCase()
  const displayGroups=groups.filter(group=>!search||[group.name,...group.logicalIds,
    ...group.nodes.flatMap(node=>[vendors.find(vendor=>vendor.id===node.vendorId)?.name||'',...Object.values(node.models)])]
    .some(value=>value.toLocaleLowerCase().includes(search)))
  const modelName=(id:string)=>modelLabels.get(id)||id
  const cooling=(groupId:string,nodeId:string)=>Number(routeHealth?.['aggregate:'+groupId+':'+nodeId])>Date.now()
  return <section className="aggregate-panel" aria-label="模型聚合">
    <header className="aggregate-head">
      <div><b>模型聚合</b><small>指定模型，按节点优先顺序故障切换</small></div>
      {!editor&&<button type="button" className="aggregate-action" onClick={startNew} disabled={groups.length>=MAX_AGGREGATE_GROUPS}><IconPlus size={14}/>新建聚合</button>}
    </header>
    <p className="aggregate-privacy">聚合只有在聊天中选用后才生效。发送的对话上下文会传给实际提供服务的节点，故障时也可能传给下一节点。</p>
    {displayGroups.map(group=>{
      const chosen=group.id===selectedGroupId
      return <div className="aggregate-item" key={group.id} data-aggregate-id={group.id}>
        <div className="aggregate-item-head">
          <div><b>{group.name}</b><small>{group.nodes.filter(node=>node.enabled).length} 个启用节点 · {group.logicalIds.length} 个模型{group.nodes.some(node=>cooling(group.id,node.id))?' · 部分节点冷却中':''}</small></div>
          <button type="button" className="aggregate-icon" aria-label={'编辑聚合 '+group.name} onClick={()=>editExisting(group)}><IconEdit size={16}/></button>
          <button type="button" className="aggregate-icon" aria-label={'删除聚合 '+group.name} onClick={()=>{
            void confirmDialog({title:'删除聚合',message:'删除「'+group.name+'」？供应商和密钥不会删除。',confirmLabel:'删除',danger:true}).then(ok=>{
              if(ok){onRemove(group.id);setEditor(draft=>draft?.group.id===group.id?null:draft)}
            })
          }}><IconTrash size={16}/></button>
        </div>
        <div className="aggregate-model-picks">
          {group.logicalIds.map(id=>{
            if(!onPick)return <span key={id}>{modelName(id)}</span>
            const available=group.nodes.some(node=>validMapping(node,id,vendors))
            const selected=chosen&&id===selectedLogicalId
            return <button type="button" key={id} aria-label={group.name+' · '+id} aria-pressed={selected} disabled={!available}
              title={available?id:'没有可用节点'} onClick={()=>onPick(group.id,id)}>
              {selected&&<IconCheck size={12}/>}<span>{modelName(id)}</span>{!available&&<small>不可用</small>}
            </button>
          })}
        </div>
      </div>
    })}
    {editor&&<div className="aggregate-editor" aria-label="编辑模型聚合">
      <div className="aggregate-form-grid">
        <label><span>聚合名称</span><input value={editor.group.name} maxLength={40} onChange={event=>patchGroup({name:event.target.value})} placeholder="例如：常用站点" /></label>
        <label><span>故障冷却（秒）</span><input type="number" required min="15" max="1800" step="1" value={editor.cooldown}
          onChange={event=>onChange(draft=>({...draft,cooldown:event.target.value}))}/></label>
      </div>
      <fieldset className="aggregate-fieldset">
        <legend>生效的逻辑模型</legend>
        <div className="aggregate-logical-list">
          {[...modelLabels].map(([id,label])=>{
            const selected=editor.group.logicalIds.includes(id)
            return <label key={id}><input type="checkbox" checked={selected} aria-label={'启用逻辑模型 '+id}
              disabled={!selected&&editor.group.logicalIds.length>=MAX_AGGREGATE_MODELS} onChange={event=>toggleLogical(id,event.target.checked)}/>
              <span>{label}{label!==id&&<small>{id}</small>}</span></label>
          })}
        </div>
        <div className="aggregate-manual">
          <input aria-label="自定义逻辑模型 ID" value={editor.manualId} maxLength={160} placeholder="自定义逻辑模型 ID"
            onChange={event=>onChange(draft=>({...draft,manualId:event.target.value}))}
            onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();addLogical(editor.manualId)}}}/>
          <button type="button" className="aggregate-action" disabled={editor.group.logicalIds.length>=MAX_AGGREGATE_MODELS}
            onClick={()=>addLogical(editor.manualId)}>加入</button>
        </div>
      </fieldset>
      <fieldset className="aggregate-fieldset">
        <legend>供应商节点顺序</legend>
        <small className="aggregate-help">优先从节点 1 向下尝试。该站没有对应模型时，留空即可跳过。</small>
        {editor.group.nodes.map((node,index)=>{
          const vendor=vendors.find(row=>row.id===node.vendorId)
          const expanded=editor.editingNode===node.id
          const title='节点 '+(index+1)
          const vendorOptions=[
            ...vendors.map(row=>({value:row.id,label:(row.name||row.id)+(canUseVendor(row)?'':'（不可用）')})),
            ...(!vendor&&node.vendorId?[{value:node.vendorId,label:node.vendorId+'（已删除）',disabled:true}]:[]),
          ]
          const keyOptions=[
            {value:'',label:'自动 · 先备用再主号'},
            ...(vendor?.keys||[]).filter(key=>key.value.trim()).map(key=>({value:key.id,label:key.label||'已保存密钥'})),
            ...(node.keyId&&!vendor?.keys.some(key=>key.id===node.keyId&&key.value.trim())?
              [{value:node.keyId,label:'原密钥不可用',disabled:true}]:[]),
          ]
          return <div className="aggregate-node" data-node-id={node.id} key={node.id}>
            <div className="aggregate-node-head">
              <button type="button" className="aggregate-node-toggle" aria-expanded={expanded}
                onClick={()=>onChange(draft=>({...draft,editingNode:expanded?'':node.id}))}>
                <b>{title}</b><span>{vendor?.name||node.vendorId||'请选择供应商'}</span>{!node.enabled?<small>已停用</small>:cooling(editor.group.id,node.id)&&<small>冷却中</small>}
              </button>
              <button type="button" className="aggregate-icon" aria-label={title+'上移'} disabled={index===0} onClick={()=>moveNode(node.id,-1)}><IconArrowUp size={14}/></button>
              <button type="button" className="aggregate-icon" aria-label={title+'下移'} disabled={index===editor.group.nodes.length-1} onClick={()=>moveNode(node.id,1)}><IconArrowDown size={14}/></button>
              <button type="button" className="aggregate-icon" aria-label={'删除'+title} onClick={()=>onChange(draft=>({...draft,
                editingNode:draft.editingNode===node.id?'':draft.editingNode,group:{...draft.group,nodes:draft.group.nodes.filter(item=>item.id!==node.id)}}))}><IconTrash size={14}/></button>
            </div>
            {expanded&&<div className="aggregate-node-form">
              <SoftSelect value={node.vendorId} options={vendorOptions} ariaLabel={title+'供应商'}
                onChange={vendorId=>patchNode(node.id,{vendorId,keyId:'',models:{}})} placeholder="选择已配置的供应商"/>
              {!vendor?.subscription&&!vendor?.subscriptionChannel&&!vendor?.subscriptionAccountId&&
                <SoftSelect value={node.keyId} options={keyOptions} ariaLabel={title+'密钥'} onChange={keyId=>patchNode(node.id,{keyId})}/>}
              <label className="aggregate-node-enabled"><input type="checkbox" checked={node.enabled}
                onChange={event=>patchNode(node.id,{enabled:event.target.checked})}/>启用{title}</label>
              {editor.group.logicalIds.map(id=><label className="aggregate-mapping" key={id}>
                <span>{modelName(id)}</span><input aria-label={title+' · '+id+' 的实际模型 ID'} value={Object.hasOwn(node.models,id)?node.models[id]:''}
                  maxLength={160} placeholder="该站实际模型 ID，留空跳过"
                  onChange={event=>patchNode(node.id,{models:{...node.models,[id]:event.target.value}})}/>
                {!!vendor?.models?.length&&<SoftSelect value={vendor.models.some(row=>row.id===node.models[id])?node.models[id]:''}
                  options={vendor.models.filter(row=>!row.hidden).map(row=>({value:row.id,label:row.name&&row.name!==row.id?row.name+' · '+row.id:row.id}))}
                  ariaLabel={title+' · '+id+' 选择已知模型'} placeholder="从该站模型选取"
                  onChange={actual=>patchNode(node.id,{models:{...node.models,[id]:actual}})}/>}
              </label>)}
            </div>}
          </div>
        })}
        <button className="aggregate-action" type="button" onClick={addNode} disabled={editor.group.nodes.length>=MAX_AGGREGATE_NODES}><IconPlus size={14}/>添加节点</button>
      </fieldset>
      {editor.error&&<p className="aggregate-error" role="alert">{editor.error}</p>}
      <div className="aggregate-foot"><button className="aggregate-action" type="button" onClick={()=>setEditor(null)}>取消</button>
        <button className="aggregate-action aggregate-save" type="button" onClick={submit}>保存聚合</button></div>
    </div>}
  </section>
}
