import {useCallback,useEffect,useRef,useState} from 'react'
import {isLocalMode} from './apiBase.mjs'
import {readDreamDashboard,type DreamDashboard} from './dreamStore.mjs'
import {DREAM_UPDATED} from './dreamRunner.mjs'
export function useDreamSpace(person:string,full=false){
  const [snapshot,setSnapshot]=useState<{person:string;data:DreamDashboard|null;error:string}|null>(null)
  const version=useRef(0)
  const refresh=useCallback(async()=>{
    const ticket=++version.current
    if(!isLocalMode())return
    try{
      const result=await readDreamDashboard(person,undefined,undefined,full)
      if(ticket===version.current)setSnapshot({person,data:result,error:''})
    }catch{if(ticket===version.current)setSnapshot(previous=>({person,data:previous?.person===person?previous.data:null,error:'读取梦记与画像失败'}))}
  },[person,full])
  useEffect(()=>{
    const change=(event:Event)=>{if((event as CustomEvent).detail===person)void refresh()}
    void refresh()
    window.addEventListener(DREAM_UPDATED,change)
    return()=>{version.current++;window.removeEventListener(DREAM_UPDATED,change)}
  },[person,refresh])
  const current=snapshot?.person===person?snapshot:null
  return {data:current?.data??null,error:current?.error??'',refresh}
}
