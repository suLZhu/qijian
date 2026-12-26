import {useCallback,useEffect,useRef,useState} from 'react'
import {apiFetch} from './apiBase.mjs'
import {clearChatMcpCatalogCache} from './chatMcpMount.mjs'

export type McpLibraryItem={id:string;name:string;url:string;transport:string;enabled:boolean;provider?:'notion'|'gmail'|'latent'|'douyin';updatedAt?:string;updated_at?:string;hasToken?:boolean;headerNames?:string[]}
type Health={identity:string; status:'ok'|'fail'|'unbound'|'disabled'|'retired'; count?:number; detail?:string}
type Snapshot={connections:McpLibraryItem[];checks:Record<string,Health>;error:string;loading:boolean}
const empty:Snapshot={connections:[],checks:{},error:'',loading:false}
const bindingsChanged='qijian:mcp-settings-bindings-changed'
export function announceMcpBindingChange(){clearChatMcpCatalogCache();window.dispatchEvent(new Event(bindingsChanged))}

export function useMcpSettings(scope:string,people:string[]){
  const peopleKey=JSON.stringify([...new Set(people.filter(Boolean))].sort())
  const [view,setView]=useState({scope,data:empty})
  const current=useRef({scope,data:empty,completed:'',bindingRevision:0,controller:null as AbortController|null})
  const latest=useRef(scope)
  latest.current=scope
  useEffect(()=>{
    const changed=()=>{current.current.bindingRevision++}
    window.addEventListener(bindingsChanged,changed)
    return()=>window.removeEventListener(bindingsChanged,changed)
  },[])
  useEffect(()=>{
    if(current.current.scope!==scope){
      current.current.controller?.abort()
      current.current={scope,data:empty,completed:'',bindingRevision:0,controller:null}
      setView({scope,data:empty})
    }
    return()=>{
      const session=current.current
      if(session.scope!==scope)return
      session.controller?.abort()
      session.controller=null
      session.completed=''
      session.data=empty
    }
  },[scope])
  const load=useCallback(async (force=false,only?:string)=>{
    let session=current.current
    if(session.scope!==scope){
      session.controller?.abort()
      session={scope,data:empty,completed:'',bindingRevision:0,controller:null}
      current.current=session
    }
    const signature=peopleKey+'\0'+session.bindingRevision
    if(!force&&(session.completed===signature||session.controller))return
    session.controller?.abort()
    const controller=new AbortController(), {signal}=controller
    session.controller=controller
    const active=()=>latest.current===scope&&session.controller===controller
    const show=(data:Snapshot)=>{if(active()){session.data=data;setView({scope,data})}}
    show({...session.data,error:'',loading:true})
    const timer=window.setTimeout(()=>controller.abort(),12000)
    try {
      const response=await apiFetch('/api/mcp',{credentials:'include',signal})
      const payload=await response.json()
      if(!response.ok)throw Error(payload.error||'读取 MCP 服务失败')
      const connections:McpLibraryItem[]=Array.isArray(payload.connections)?payload.connections:[]
      const knownChecks=Object.fromEntries(connections.flatMap(row=>{
        const existing=session.data.checks[row.id]
        return existing&&(!force||(only&&only!==row.id))?[[row.id,existing]]:[]
      }))
      show({connections,checks:knownChecks,error:'',loading:true})
      const bindings=connections.some(row=>row.enabled!==false)?await Promise.all((JSON.parse(peopleKey) as string[]).map(async person=>{
        const response=await apiFetch('/api/mcp/bindings?person='+encodeURIComponent(person),{credentials:'include',signal})
        const data=await response.json()
        if(!response.ok||!Array.isArray(data.connectionIds))throw Error('读取 MCP 绑定失败')
        return {person,ids:data.connectionIds as string[]}
      })):[]
      const checks=Object.fromEntries(await Promise.all(connections.map(async (row):Promise<[string,Health]>=>{
        if(row.provider==='latent')return [row.id,{identity:'',status:'retired',detail:'已退役，去设置→记忆一次性导入'}]
        if(row.enabled===false)return [row.id,{identity:'',status:'disabled'}]
        // 健康检查查全部绑定助手（不只第一个）：任一绑定拉不到目录都明示，
        // 未绑定如实显示未绑定，不冒充未挂载状态。
        const boundPeople=bindings.filter(entry=>entry.ids.includes(row.id)).map(entry=>entry.person)
        if(!boundPeople.length)return [row.id,{identity:'',status:'unbound'}]
        const identity=JSON.stringify([row.url,row.transport,row.updatedAt??row.updated_at??'',boundPeople])
        const known=session.data.checks[row.id]
        if(!(force&&(!only||only===row.id))&&known?.identity===identity)return [row.id,known]
        const results=await Promise.all(boundPeople.map(async person=>{
          try{
            const r=await apiFetch('/api/mcp/'+encodeURIComponent(row.id)+'/tools',{
              method:'POST',credentials:'include',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({person}),
            })
            const data=await r.json().catch(()=>({}))
            return r.ok&&Array.isArray(data.tools)?{person,ok:true,count:data.tools.length}:{person,ok:false,count:0}
          }catch{return {person,ok:false,count:0}}
        }))
        const failed=results.filter(r=>!r.ok)
        if(!failed.length)return [row.id,{identity,status:'ok',count:results[0]?.count}]
        return [row.id,{identity,status:'fail',count:results.find(r=>r.ok)?.count,
          detail:failed.length+'/'+results.length+' 位绑定助手目录拉取失败'}]
      })))
      show({connections,checks,error:'',loading:false})
    }catch(error){
      show({...session.data,error:signal.aborted?'读取 MCP 服务超时':error instanceof Error?error.message:'读取 MCP 服务失败',loading:false})
    }finally{
      window.clearTimeout(timer)
      if(active()){session.completed=signature;session.controller=null}
    }
  },[scope,peopleKey])
  const ensure=useCallback(()=>load(),[load])
  const refresh=useCallback((id?:string)=>{clearChatMcpCatalogCache();return load(true,id)},[load])
  const setError=useCallback((error:string)=>{
    const session=current.current
    if(session.scope!==scope)return
    session.data={...session.data,error}
    setView({scope,data:session.data})
  },[scope])
  return {...(view.scope===scope?view.data:empty),ensure,refresh,setError}
}
