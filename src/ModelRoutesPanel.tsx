import { useEffect, useState } from 'react'
import {recordFailure} from './useFailureNotice'
import { pushBackHandler } from './backStack.mjs'
import './ModelRoutesPanel.css'
import { SoftSelect } from './SoftSelect'
import { buildAggregatePlan } from './modelRoutes.mjs'
import { vendorAllowsChat, resolveChatAccess } from './vendors.mjs'
import { AGGREGATE_CHAIN_TARGET, DEFAULT_ROUTE_COOLDOWN_MS, MAX_AGGREGATE_GROUPS, MAX_AGGREGATE_NODES, type RouteAggregate, type RouteAggregateNode } from './routeState.mjs'
import type { ModelProfile } from './resourceBindings.mjs'
import type { SubscriptionAccount } from './subscriptionChannels.mjs'
import type { Vendor } from './vendors.mjs'
import { IconEdit, IconPlus, IconSearch, IconTrash } from './icons'
import './ModelPickerSheet.css'
import { confirmDialog } from './uiDialog'

type AggregateProps={
  groups:RouteAggregate[]
  vendors:Vendor[]
  profiles:ModelProfile[]
  subscriptions:SubscriptionAccount[]
  routeHealth?:Record<string,number>
  onSave:(group:RouteAggregate)=>void
  onRemove:(groupId:string)=>void
}
type Member={vendorId:string;model:string;keyId:string;enabled:boolean}
type Editor={id:string;name:string;members:Member[];cooldownMin:number;error:string}
const memberKey=({vendorId,model}:Pick<Member,'vendorId'|'model'>)=>JSON.stringify([vendorId,model])
const target=AGGREGATE_CHAIN_TARGET
const memberOf=(node:RouteAggregateNode):Member=>({vendorId:node.vendorId,model:node.models[target]||Object.values(node.models)[0]||'',keyId:node.keyId||'',enabled:node.enabled!==false})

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
  // 供应商本身能不能参与聊天：停用/隐藏/功能专用、没地址、没可用
  // Key/订阅凭据的标不可用。不能再拿假模型名探 buildAggregatePlan
  // ——目录里没有的模型现在真拦（复扫 P1-4），探针会全灭。
  const availableVendors=new Set(vendors.filter(v=>
    vendorAllowsChat(v)&&/^https?:\/\//i.test(v.endpoint||'')
    &&!resolveChatAccess(vendors,subscriptions,v.id,'','').error
    &&resolveChatAccess(vendors,subscriptions,v.id,'','').apiKeys.length>0,
  ).map(v=>v.id))
  const catalog=new Map<string,{member:Member;name:string;available:boolean}[]>()
  const displayMember=(member:Member)=>profilesByModel.get(memberKey(member))?.name||member.model
  const chosenKeys=editor?.members.map(memberKey)||[]
  function addOption(member:Member,name:string,available:boolean){
    const options=catalog.get(member.vendorId)||[]
    options.push({member,name,available})
    catalog.set(member.vendorId,options)
  }
  for(const row of profilesByModel.values()){
    const member:Member={vendorId:row.vendorId!,model:row.model,keyId:'',enabled:true}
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
    if(checked&&members.length<MAX_AGGREGATE_NODES)members.push({...member,keyId:'',enabled:true})
    return {...draft,members,error:''}
  })
  const submit=()=>{
    if(!editor)return
    const name=editor.name.trim()
    const fail=(error:string)=>setEditor(draft=>draft?{...draft,error:recordFailure(error,'聚合线路')}:null)
    if(!name)return fail('请填写线路名称')
    if(groups.some(group=>group.id!==editor.id&&group.name.toLocaleLowerCase()===name.toLocaleLowerCase()))return fail('已有同名线路，请换个名称')
    const cooldownMs=Math.min(1800000,Math.max(15000,Math.round(editor.cooldownMin*60000)||DEFAULT_ROUTE_COOLDOWN_MS))
    if(legacy&&previous){
      const nodes=previous.nodes.map(node=>{
        const member=editor.members.find(m=>m.vendorId===node.vendorId)
        return member?{...node,keyId:member.keyId,enabled:member.enabled}:node
      })
      onSave({...previous,name,nodes,cooldownMs});closeEditor();return
    }
    if(!editor.members.length)return fail('请至少勾选一个模型')
    const oldNodes=new Map(previous?.nodes.map(node=>[memberKey(memberOf(node)),node]))
    const nodes=editor.members.map(member=>{
      const old=oldNodes.get(memberKey(member))
      return {id:old?.id||crypto.randomUUID(),vendorId:member.vendorId,keyId:member.keyId,enabled:member.enabled,models:{[target]:member.model}}
    })
    const group:RouteAggregate={id:editor.id,name,chain:true,logicalIds:[target],nodes,cooldownMs}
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
        onClick={()=>setEditor({id:crypto.randomUUID(),name:'',members:[],cooldownMin:DEFAULT_ROUTE_COOLDOWN_MS/60000,error:''})}><IconPlus size={17}/></button>}
    </header>
    {editor?<form className="aggregate-editor" aria-label="编辑聚合线路" onSubmit={event=>{event.preventDefault();submit()}}>
      <label className="aggregate-name"><span>线路名称</span><input value={editor.name} maxLength={60}
        onChange={event=>setEditor({...editor,name:event.target.value,error:''})} placeholder="例如：常用线路"/></label>
      {legacy?<p className="aggregate-note">原线路的模型映射保留不变；下面仍可改每个节点的启用、Key 和冷却。</p>:<>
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

      <div className="aggregate-node-controls">
        <b>节点设置</b>
        {editor.members.length===0?<p className="aggregate-note">勾选模型后，这里可以单独停用某个节点、指定用哪把 Key。</p>:
          editor.members.map((member,index)=>{
            const vendor=vendors.find(v=>v.id===member.vendorId)
            return <div className="aggregate-node-row" key={memberKey(member)+index}>
              <span>{index+1}. {vendor?.name||member.vendorId} · {member.model||'（映射模型）'}</span>
              <label><input type="checkbox" checked={member.enabled} onChange={e=>setEditor(d=>d?{...d,members:d.members.map((m,i)=>i===index?{...m,enabled:e.target.checked}:m)}:d)}/> 启用</label>
              <SoftSelect ariaLabel={'节点 Key '+(index+1)} value={member.keyId}
                options={[{value:'',label:'自动（备用先用）'},...(vendor?.keys||[]).map(k=>({value:k.id,label:k.label||k.id}))]}
                onChange={keyId=>setEditor(d=>d?{...d,members:d.members.map((m,i)=>i===index?{...m,keyId}:m)}:d)}/>
            </div>
          })}
        <label className="aggregate-name"><span>失败冷却（分钟，0.25–30）</span>
          <input type="number" min={0.25} max={30} step={0.25} value={editor.cooldownMin}
            onChange={e=>setEditor({...editor,cooldownMin:Number(e.target.value)})}/></label>
        <p className="aggregate-note">一家失败先换它自己的下一把 Key，全换完才换下一家；模型在思考时不算故障、不冷却。</p>
      </div>
      {editor.error&&<p className="aggregate-error" role="alert">{editor.error}</p>}
      <div className="aggregate-foot">
        <button type="button" className="aggregate-action" onClick={closeEditor}>取消</button>
        <button type="submit" className="aggregate-action aggregate-save">保存</button>
      </div>
    </form>:<div className="aggregate-list">
      {!groups.length&&<p className="model-sheet-empty">暂无聚合线路</p>}
      {groups.map(group=>{
        const isCooling=(node:RouteAggregateNode)=>Number(routeHealth?.['aggregate:'+group.id+':'+node.id])>Date.now()
        const cooling=group.nodes.filter(isCooling).length
        return <div className="aggregate-item" key={group.id} data-aggregate-id={group.id}>
          <div className="aggregate-item-head">
            <div className="aggregate-summary"><b>{group.name}</b>
              <small className="aggregate-summary-meta"><span>{group.nodes.length} 个节点</span><span>{group.chain?'按顺序切换':'保留模型映射'}</span><span>冷却 {Math.round((group.cooldownMs||DEFAULT_ROUTE_COOLDOWN_MS)/60000*10)/10} 分钟</span>
                {cooling>0&&<span className="aggregate-cooling">{cooling} 个冷却中</span>}
              </small>
            </div>
            <button data-icon-action="" type="button" className="aggregate-icon" aria-label={'编辑聚合 '+group.name} onClick={()=>{
              setEditor({id:group.id,name:group.name,members:group.nodes.map(memberOf),cooldownMin:Math.round((group.cooldownMs||DEFAULT_ROUTE_COOLDOWN_MS)/60000*10)/10,error:''})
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
                  <small>{vendor}{title!==member.model&&member.model?' · '+member.model:''}{node.keyId?' · 指定 Key':''}</small>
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
