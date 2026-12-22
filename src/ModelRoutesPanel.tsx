import {MaskedInput} from './MaskedInput'
import { useEffect, useState } from 'react'
import { pushBackHandler } from './backStack.mjs'
import './ModelRoutesPanel.css'
import { SoftSelect, type SoftOption } from './SoftSelect'
import { buildAggregatePlan, type ModelRoute } from './modelRoutes.mjs'
import { AGGREGATE_CHAIN_TARGET, DEFAULT_ROUTE_COOLDOWN_MS, MAX_AGGREGATE_GROUPS, MAX_AGGREGATE_NODES, type RouteAggregate, type RouteAggregateNode } from './routeState.mjs'
import type { ModelProfile } from './resourceBindings.mjs'
import type { SubscriptionAccount } from './subscriptionChannels.mjs'
import type { Vendor } from './vendors.mjs'
import { IconEdit, IconPlus, IconSearch, IconTrash, QjChevron } from './icons'
import './ModelPickerSheet.css'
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
      <summary><span className="qj-disclosure-label">添加线路</span><QjChevron/></summary>
      <div className="route-add-grid">
        <SoftSelect value={source} options={keyOptions} onChange={setKeyChoice} ariaLabel="选择账号"/>
        {source === '__inline__' && <>
          <input aria-label="接口地址" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="接口地址"/>
          <MaskedInput aria-label="线路 API Key" value={inlineKey} onChange={e => setInlineKey(e.target.value)} placeholder="API Key"/>
        </>}
        <details open={showMore} onToggle={event => setShowMore(event.currentTarget.open)}><summary><span className="qj-disclosure-label">更多设置</span><QjChevron/></summary>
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

type AggregateProps={
  groups:RouteAggregate[]
  vendors:Vendor[]
  profiles:ModelProfile[]
  subscriptions:SubscriptionAccount[]
  routeHealth?:Record<string,number>
  onSave:(group:RouteAggregate)=>void
  onRemove:(groupId:string)=>void
}
type Member={vendorId:string;model:string}
type Editor={id:string;name:string;members:Member[];error:string}
const memberKey=({vendorId,model}:Member)=>JSON.stringify([vendorId,model])
const target=AGGREGATE_CHAIN_TARGET
const memberOf=(node:RouteAggregateNode):Member=>({vendorId:node.vendorId,model:node.models[target]||''})

export function ModelAggregatePanel({groups,vendors,profiles,subscriptions,routeHealth,onSave,onRemove}:AggregateProps){
  const [editor,setEditor]=useState<Editor|null>(null)
  const [searchOpen,setSearchOpen]=useState(false),[query,setQuery]=useState('')
  const currentId=editor?.id
  const closeEditor=()=>{setEditor(null);setQuery('');setSearchOpen(false)}
  useEffect(()=>currentId?pushBackHandler(()=>{
    if(searchOpen){setSearchOpen(false);setQuery('')}
    else closeEditor()
    return true
  }):undefined,[currentId,searchOpen])

  const previous=editor&&groups.find(group=>group.id===editor.id)
  const legacy=previous&&!previous.chain
  const vendorNames=new Map(vendors.map(v=>[v.id,v.name||v.id]))
  const profilesByModel=new Map<string,ModelProfile>()
  for(const row of profiles){
    const model=row.model?.trim()
    if(!row.vendorId||!model||model.length>160)continue
    const key=memberKey({vendorId:row.vendorId,model})
    if(!profilesByModel.has(key))profilesByModel.set(key,{...row,model})
  }
  // Use the same resolver as chat, so disabled vendors and expired/removed
  // credentials cannot produce a group that never appears in the picker.
  const availableVendors=new Set(buildAggregatePlan({
    id:'catalog',name:'',logicalIds:[target],cooldownMs:DEFAULT_ROUTE_COOLDOWN_MS,
    nodes:vendors.map(v=>({id:v.id,vendorId:v.id,keyId:'',enabled:true,models:{[target]:target}})),
  },target,vendors,subscriptions).map(route=>route.vendorId))
  const catalog=new Map<string,{member:Member;name:string;available:boolean}[]>()
  const displayMember=(member:Member)=>profilesByModel.get(memberKey(member))?.name||member.model
  const chosenKeys=editor?.members.map(memberKey)||[]
  function addOption(member:Member,name:string,available:boolean){
    const options=catalog.get(member.vendorId)||[]
    options.push({member,name,available})
    catalog.set(member.vendorId,options)
  }
  for(const row of profilesByModel.values()){
    const member={vendorId:row.vendorId!,model:row.model}
    const available=availableVendors.has(member.vendorId)
    if(available||chosenKeys.includes(memberKey(member)))addOption(member,row.name||row.model,available)
  }
  for(const member of editor?.members||[]){
    if(!profilesByModel.has(memberKey(member)))addOption(member,member.model,false)
  }
  const toggle=(member:Member,checked:boolean)=>setEditor(draft=>{
    if(!draft)return draft
    const key=memberKey(member)
    const members=draft.members.filter(item=>memberKey(item)!==key)
    if(checked&&members.length<MAX_AGGREGATE_NODES)members.push(member)
    return {...draft,members,error:''}
  })
  const submit=()=>{
    if(!editor)return
    const name=editor.name.trim()
    const fail=(error:string)=>setEditor(draft=>draft?{...draft,error}:null)
    if(!name)return fail('请填写线路名称')
    if(groups.some(group=>group.id!==editor.id&&group.name.toLocaleLowerCase()===name.toLocaleLowerCase()))return fail('已有同名线路，请换个名称')
    if(legacy&&previous){onSave({...previous,name});closeEditor();return}
    if(!editor.members.length)return fail('请至少勾选一个模型')
    const oldNodes=new Map(previous?.nodes.map(node=>[memberKey(memberOf(node)),node]))
    const nodes=editor.members.map(member=>{
      const old=oldNodes.get(memberKey(member))
      return {id:old?.id||crypto.randomUUID(),vendorId:member.vendorId,keyId:'',enabled:true,models:{[target]:member.model}}
    })
    const group:RouteAggregate={id:editor.id,name,chain:true,logicalIds:[target],nodes,cooldownMs:previous?.cooldownMs??DEFAULT_ROUTE_COOLDOWN_MS}
    if(!previous&&buildAggregatePlan(group,target,vendors,subscriptions).length===0)return fail('当前没有可用模型，请检查供应商配置')
    onSave(group)
    closeEditor()
  }
  const search=query.trim().toLocaleLowerCase()
  const visible=[...catalog].flatMap(([vendorId,options])=>{
    const label=vendorNames.get(vendorId)||vendorId
    const matches=!search||label.toLocaleLowerCase().includes(search)?options:
      options.filter(option=>[option.name,option.member.model].some(value=>value.toLocaleLowerCase().includes(search)))
    return matches.length?[{vendorId,label,options:matches}]:[]
  })
  return <section className="aggregate-panel" aria-label="聚合线路">
    <header className="aggregate-head">
      <b>聚合线路</b>
      {!editor&&<button data-icon-action="" type="button" className="aggregate-icon" aria-label="新建聚合线路" title="新建聚合线路"
        disabled={groups.length>=MAX_AGGREGATE_GROUPS}
        onClick={()=>setEditor({id:crypto.randomUUID(),name:'',members:[],error:''})}><IconPlus size={17}/></button>}
    </header>
    {editor?<form className="aggregate-editor" aria-label="编辑聚合线路" onSubmit={event=>{event.preventDefault();submit()}}>
      <label className="aggregate-name"><span>线路名称</span><input value={editor.name} maxLength={60}
        onChange={event=>setEditor({...editor,name:event.target.value,error:''})} placeholder="例如：常用线路"/></label>
      {legacy?<p className="aggregate-note">原线路的模型映射和优先级保留不变。</p>:<>
        <div className="aggregate-head">
          <b>勾选模型 <small>{editor.members.length} / {MAX_AGGREGATE_NODES}</small></b>
          <button data-icon-action="" type="button" className="aggregate-icon" aria-label={searchOpen?'收起搜索':'搜索模型'} aria-expanded={searchOpen}
            onClick={()=>{setSearchOpen(!searchOpen);setQuery('')}}><IconSearch size={15}/></button>
        </div>
        {searchOpen&&<input type="search" autoFocus value={query} onChange={event=>setQuery(event.target.value)}
          aria-label="搜索已有模型" placeholder="搜索模型或供应商"/>}
        <div className="aggregate-catalog">
          {!visible.length&&<p className="model-sheet-empty">{search?'没有匹配的模型':'请先在供应商或订阅账号中启用模型。'}</p>}
          {visible.map(({vendorId,label,options})=><section className="model-sheet-group" key={vendorId}>
            <h3 className="model-vendor-heading">{label}</h3>
            {options.map(({member,name,available})=>{
              const key=memberKey(member),index=chosenKeys.indexOf(key)
              return <div className="model-sheet-row" key={key}>
                <label className="model-sheet-pick aggregate-option">
                  <span className="model-sheet-name">{name}{name!==member.model&&<small>{member.model}</small>}</span>
                  {!available&&<small className="aggregate-note">不可用</small>}
                  {index>=0&&<small className="aggregate-note" title="尝试顺序">{index+1}</small>}
                  <input type="checkbox" aria-label={label+' · '+name} checked={index>=0}
                    disabled={index<0&&(!available||editor.members.length>=MAX_AGGREGATE_NODES)}
                    onChange={event=>toggle(member,event.target.checked)}/>
                </label>
              </div>
            })}
          </section>)}
        </div>
        {!!visible.length&&<small className="aggregate-note">按勾选顺序尝试，线路不可用就直接换下一条。</small>}
      </>}
      {editor.error&&<p className="aggregate-error" role="alert">{editor.error}</p>}
      <div className="aggregate-foot">
        <button type="button" className="aggregate-action" onClick={closeEditor}>取消</button>
        <button type="submit" className="aggregate-action aggregate-save">保存</button>
      </div>
    </form>:<div className="aggregate-list">
      {!groups.length&&<p className="model-sheet-empty">暂无聚合线路</p>}
      {groups.map(group=>{
        const members=group.chain?group.nodes.map(memberOf):[]
        const isCooling=(node:RouteAggregateNode)=>Number(routeHealth?.['aggregate:'+group.id+':'+node.id])>Date.now()
        const cooling=group.nodes.filter(isCooling).length
        return <div className="aggregate-item" key={group.id} data-aggregate-id={group.id}>
          <div className="aggregate-item-head">
            <div className="aggregate-summary"><b>{group.name}</b>
              <small className="aggregate-summary-meta"><span>{group.nodes.length} 个节点</span><span>{group.chain?'按顺序切换':'保留模型映射'}</span>
                {cooling>0&&<span className="aggregate-cooling">{cooling} 个冷却中</span>}
              </small>
            </div>
            <button data-icon-action="" type="button" className="aggregate-icon" aria-label={'编辑聚合 '+group.name} onClick={()=>{
              setEditor({id:group.id,name:group.name,members,error:''})
            }}><IconEdit size={16}/></button>
            <button data-icon-action="" type="button" className="aggregate-icon" aria-label={'删除聚合 '+group.name} onClick={()=>{
              void confirmDialog({title:'删除聚合',message:'删除「'+group.name+'」？原模型和供应商不受影响。',confirmLabel:'删除',danger:true}).then(ok=>{if(ok)onRemove(group.id)})
            }}><IconTrash size={16}/></button>
          </div>
          {group.chain?<ol className="aggregate-chain" aria-label={group.name+' · 尝试顺序'}>
            {group.nodes.map((node,index)=>{
              const member=memberOf(node)
              const title=displayMember(member)
              const vendor=vendorNames.get(node.vendorId)||node.vendorId
              return <li className="aggregate-chain-step" key={node.id}>
                <span className="aggregate-chain-index" aria-hidden="true">{String(index+1).padStart(2,'0')}</span>
                <div className="aggregate-chain-copy">
                  <span className="aggregate-chain-title">{title||'未填写模型'}</span>
                  <small>{vendor}{title!==member.model&&member.model?' · '+member.model:''}</small>
                </div>
                {node.enabled===false?<span className="aggregate-step-state">已停用</span>:isCooling(node)?<span className="aggregate-step-state aggregate-cooling">冷却中</span>:null}
              </li>
            })}
          </ol>:<div className="aggregate-legacy-mapping">{group.logicalIds.map((id,index)=><span key={id+':'+index}>{id}</span>)}</div>}
        </div>
      })}
    </div>}
  </section>
}
