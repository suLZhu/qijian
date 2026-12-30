import {useEffect,useMemo,useRef,useState,type Dispatch,type SetStateAction} from 'react'
import {useDialogLayer} from './useDialogLayer'
import type {ModelProfile} from './resourceBindings.mjs'
import {vendorAllowsChat,type Vendor} from './vendors.mjs'
import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import {buildAggregatePlan,logicalModelId,routeInlineKeyVendor} from './modelRoutes.mjs'
import {activeLogicalId,fixedRouteId,selectAggregateModel,selectedAggregate,selectDirectModel,selectLogicalModel,setFixedRoute,type RouteState} from './routeState.mjs'
import {IconCheck,IconClose,IconSearch} from './icons'
import './ModelPickerSheet.css'

type Props={
  profiles:ModelProfile[]
  activeId:string
  onPick:(id:string)=>void
  onClose:()=>void
  vendors:Vendor[]
  routeState:RouteState
  setRouteState:Dispatch<SetStateAction<RouteState>>
  person:string
  subscriptions?:SubscriptionAccount[]
}
type Choice={id:string;name:string;model:string;profileId:string;logicalId:string;routeId?:string;legacyMatch?:string}
type Group={id:string;label:string;kind:'vendor'|'aggregate';chain?:true;choices:Choice[]}
const noSubscriptions:SubscriptionAccount[]=[]
const norm=(text:string)=>text.trim().toLocaleLowerCase()

// Choosing a model is intentionally not a way to edit any model, credential,
// or provider. Both direct models and named aggregate targets remain pickable.
export function ModelPickerSheet({profiles,activeId,onPick,onClose,vendors,routeState,setRouteState,person,subscriptions=noSubscriptions}:Props){
  const [searchOpen,setSearchOpen]=useState(false),[query,setQuery]=useState('')
  const dialog=useRef<HTMLElement>(null),searchInput=useRef<HTMLInputElement>(null),searchButton=useRef<HTMLButtonElement>(null)
  const dismissSearch=()=>{
    setSearchOpen(false)
    setQuery('')
    requestAnimationFrame(()=>searchButton.current?.focus())
  }
  useEffect(()=>{if(searchOpen)searchInput.current?.focus()},[searchOpen])
  useDialogLayer(dialog,searchOpen?dismissSearch:onClose,{
    initialFocus:'.model-sheet-close',overlaySelector:'.model-sheet-backdrop',
  })

  const fixed=fixedRouteId(routeState,person)
  const aggregate=selectedAggregate(routeState,person),selectedLogicalId=activeLogicalId(routeState,person)
  const groups=useMemo(()=>{
    const sources=new Map(vendors.map(vendor=>[vendor.id,vendor]))
    const direct=new Map<string,Group>()
    const chatProfiles=profiles.filter(profile=>vendorAllowsChat(profile.vendorId?sources.get(profile.vendorId):undefined))
    const keyOwners=new Map(vendors.flatMap(vendor=>(vendor.keys||[]).map(key=>[key.id,vendor] as const)))
    // 无引用旧线路内联 Key 与某家同值时按那家判定（P1-10）：
    // 隐藏/功能专用/停用的家不借孤儿线路在清单里露面照发。
    const routes=(routeState.routes||[]).filter(route=>route.enabled&&
      vendorAllowsChat(sources.get(route.vendorId))&&vendorAllowsChat(keyOwners.get(route.keyId))
      &&vendorAllowsChat(routeInlineKeyVendor(route,vendors)))
    const matches=(profile:ModelProfile,route:(typeof routes)[number])=>Boolean(route.vendorId)&&route.vendorId===profile.vendorId&&route.model===profile.model
    const add=(id:string,label:string,choice:Choice)=>{
      const group=direct.get(id)||{id,label,kind:'vendor',choices:[]}
      group.choices.push(choice)
      direct.set(id,group)
    }
    for(const profile of chatProfiles){
      if(!profile.id||!profile.model?.trim())continue
      const source=profile.vendorId?sources.get(profile.vendorId):undefined
      const label=source?.name||profile.vendor||'其他供应商'
      const legacyMatch=routes.find(route=>route.id===fixed&&matches(profile,route))
      add(profile.vendorId?'vendor:'+profile.vendorId:'manual:'+label,label,
        {id:'profile:'+profile.id,name:profile.name||profile.model,model:profile.model,profileId:profile.id,
          logicalId:logicalModelId(profile.model),legacyMatch:legacyMatch?.id})
    }
    // Already-saved standalone routes without a matching catalog profile are
    // still selectable. They never mutate or delete the user's route setup.
    for(const route of routes){
      if(!route.id||!route.model||profiles.some(profile=>matches(profile,route)))continue
      const source=route.vendorId?sources.get(route.vendorId):undefined
      // 孤儿旧线路在清单里标明身份（P1-10），不冒充独立供应商。
      const orphan=!route.vendorId&&!route.keyId
      const label=(source?.name||route.label||'独立供应商')+(orphan?'（待迁移旧线路）':'')
      const backupProfile=chatProfiles.find(profile=>logicalModelId(profile.model)===route.logicalId)
      add(route.vendorId?'vendor:'+route.vendorId:'route-label:'+label,label,
        {id:'route:'+route.id,name:route.model,model:route.model,profileId:backupProfile?.id||'',logicalId:route.logicalId,routeId:route.id})
    }
    const aggregates:Group[]=(routeState.aggregates||[]).map(group=>({
      id:group.id,label:group.name,kind:'aggregate',chain:group.chain,
      choices:group.logicalIds.filter(logicalId=>buildAggregatePlan(group,logicalId,vendors,subscriptions).length>0).map(logicalId=>({
        id:group.id+':'+logicalId,name:group.chain?group.name:logicalId,model:group.chain?group.name:logicalId,profileId:'',logicalId,
      })),
    }))
    return [...aggregates,...direct.values()].filter(group=>group.choices.length)
  },[profiles,vendors,subscriptions,routeState.routes,routeState.aggregates,fixed])

  const search=norm(query)
  const visible=search?groups.flatMap(group=>{
    if(norm(group.label).includes(search))return[group]
    const choices=group.choices.filter(choice=>[choice.name,choice.model,choice.logicalId].some(value=>norm(value).includes(search)))
    return choices.length?[{...group,choices}]:[]
  }):groups

  const pick=(group:Group,choice:Choice)=>{
    if(group.kind==='aggregate'){
      setRouteState(state=>selectAggregateModel(state,person,group.id,choice.logicalId))
      onClose()
      return
    }
    setRouteState(state=>{
      if(!choice.routeId)return selectDirectModel(state,person)
      return setFixedRoute(selectLogicalModel(state,person,choice.logicalId),person,choice.routeId)
    })
    if(choice.profileId)onPick(choice.profileId)
    else onClose()
  }

  return <div className="model-sheet-backdrop" onClick={onClose}>
    <section ref={dialog} className="model-sheet" role="dialog" aria-modal="true" aria-label="选择模型" tabIndex={-1}
      onClick={event=>event.stopPropagation()}>
      <header className="model-sheet-head">
        <button data-icon-action="" type="button" className="model-sheet-close" aria-label="关闭模型面板" onClick={onClose}><IconClose size={16}/></button>
        <b>选择模型</b>
        <button data-icon-action="" type="button" ref={searchButton} className="model-sheet-search-toggle" aria-label={searchOpen?'收起搜索':'搜索模型'}
          aria-expanded={searchOpen} onClick={()=>searchOpen?dismissSearch():setSearchOpen(true)}><IconSearch size={16}/></button>
      </header>
      {searchOpen&&<div className="model-sheet-search">
        <input id="model-sheet-search-input" ref={searchInput} type="search" value={query} onChange={event=>setQuery(event.target.value)}
          placeholder="搜索模型、供应商或聚合" aria-label="搜索模型、供应商或聚合"/>
      </div>}
      <div className="model-sheet-list">
        {!visible.length&&<p className="model-sheet-empty">{search?'没有找到匹配的模型。':'请先在设置中勾选要使用的模型。'}</p>}
        {visible.map(group=><section className="model-sheet-group" key={group.kind+':'+group.id} data-model-source={group.kind}>
          {!group.chain&&<h3 className="model-vendor-heading">{group.label}</h3>}
          {group.choices.map(choice=>{
            const selected=group.kind==='aggregate'?aggregate?.id===group.id&&selectedLogicalId===choice.logicalId:
              !aggregate&&(fixed?fixed===(choice.routeId||choice.legacyMatch):!choice.routeId&&activeId===choice.profileId)
            return <div className={'model-sheet-row'+(selected?' selected':'')} key={choice.id}>
              <button type="button" className="model-sheet-pick" aria-label={group.chain?choice.name:group.label+' · '+choice.name} aria-pressed={selected}
                title={choice.model} onClick={()=>pick(group,choice)}>
                <span className="model-sheet-name">{choice.name}
                  {choice.name!==choice.model&&<small>{choice.model}</small>}
                </span>
                {selected&&<span className="model-sheet-selected" aria-hidden="true"><IconCheck size={15}/></span>}
              </button>
            </div>
          })}
        </section>)}
      </div>
    </section>
  </div>
}
