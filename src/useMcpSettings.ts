import {useCallback,useEffect,useRef,useState} from 'react'
import {apiFetch} from './apiBase.mjs'

export type McpLibraryItem={id:string;name:string;url:string;transport:string;enabled:boolean;provider?:'notion'|'gmail'|'latent'|'douyin';updatedAt?:string;updated_at?:string}
type Health={identity:string; status:'ok'|'fail'|'unbound'|'disabled'; count?:number}
type Snapshot={connections:McpLibraryItem[];checks:Record<string,Health>;error:string;loading:boolean}
const empty:Snapshot={connections:[],checks:{},error:'',loading:false}
const bindingsChanged='qijian:mcp-settings-bindings-changed'
export function announceMcpBindingChange(){window.dispatchEvent(new Event(bindingsChanged))}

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
        if(row.enabled===false)return [row.id,{identity:'',status:'disabled'}]
        const bound=bindings.find(entry=>entry.ids.includes(row.id))
        if(!bound)return [row.id,{identity:'',status:'unbound'}]
        const identity=JSON.stringify([row.url,row.transport,row.updatedAt??row.updated_at??'',bound.person])
        const known=session.data.checks[row.id]
        if(!(force&&(!only||only===row.id))&&known?.identity===identity)return [row.id,known]
        try{
          const r=await apiFetch('/api/mcp/'+encodeURIComponent(row.id)+'/tools',{
            method:'POST',credentials:'include',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({person:bound.person}),
          })
          const data=await r.json().catch(()=>({}))
          if(r.ok&&Array.isArray(data.tools))return [row.id,{identity,status:'ok',count:data.tools.length}]
          return [row.id,{identity,status:r.status===404?'unbound':'fail'}]
        }catch{return [row.id,{identity,status:'fail'}]}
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
  const refresh=useCallback((id?:string)=>load(true,id),[load])
  const setError=useCallback((error:string)=>{
    const session=current.current
    if(session.scope!==scope)return
    session.data={...session.data,error}
    setView({scope,data:session.data})
  },[scope])
  return {...(view.scope===scope?view.data:empty),ensure,refresh,setError}
}
