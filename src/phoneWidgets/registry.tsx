import type {WidgetBridge} from '../phoneWidgetBridge.mjs'
import {CustomSandboxWidget} from './custom'
import {GomokuGame} from './GomokuGame'
import {hasMeaningfulWidgetHtml,isGomokuTitle,widgetRenderKind} from './gomoku.mjs'
import {normalizeSandboxConfig} from '../sandboxCard.mjs'
import {useState,type ReactNode} from 'react'
import type {PhoneSize,WidgetItem} from '../phoneGrid.mjs'

type WidgetContext={person:string;id:string;state:WidgetItem['state'];onEvent?:WidgetBridge;shared?:boolean;actor?:string}
type WidgetDefinition={label:string;sizes:readonly PhoneSize[];render?:(context:WidgetContext)=>ReactNode;normalizeState?:(input:unknown)=>Record<string,unknown>}
// 36：存量 HTML 被旧版吞掉的组件恢复页——不渲染棋盘冒充，
// 一键发消息给对应助手，请他用 update 原位重发（ID/存档保留）。
export const WIDGET_REPAIR_EVENT='qijian:widget-repair-request'
function BrokenWidget({person,id,title}:{person:string;id:string;title:string}){
  const [status,setStatus]=useState<'idle'|'pending'|'sent'|'failed'>('idle')
  return <section className="qj-widget-broken" aria-label={title+'需要恢复'}>
    <b>{title}</b>
    <p>这个组件的内容被旧版本吞掉了，只剩标题，所以打开会串成别的样子。本地存档还在，让助手把内容重新发一次就能原位恢复，不用删掉重建。</p>
    <button type="button" disabled={status==='pending'||status==='sent'} onClick={()=>{
      setStatus('pending')
      const request=new CustomEvent(WIDGET_REPAIR_EVENT,{cancelable:true,detail:{person,widgetId:id,title,reply:(accepted:boolean)=>setStatus(accepted?'sent':'failed')}})
      if(window.dispatchEvent(request))setStatus('failed')
    }}>{status==='pending'?'正在提交…':status==='sent'?'已发给助手，等他重发':'一键请助手重发恢复'}</button>
    {status==='failed'&&<p role="alert">请求未发出，请检查助手及模型后重试。</p>}
  </section>
}

export const phoneWidgets:Record<string,WidgetDefinition>={
  dream:{label:'夜梦回响',sizes:['2×1','2×2','4×2','4×4']},
  memory:{label:'记忆空间',sizes:['1×1','2×1','2×2','4×2','4×4']},
  album:{label:'相册',sizes:['2×2','4×2','4×4']},
  custom:{label:'自定义微件',sizes:['2×2','4×2','4×4'],normalizeState:input=>{
    const raw=input as Record<string,unknown>|undefined
    const title=String(raw?.title||'自定义微件').slice(0,40)
    const emoji=typeof raw?.emoji==='string'?raw.emoji.trim().slice(0,8):''
    const image=typeof raw?.image==='string'&&raw.image.length<=2000000&&(/^(https?:\/\/\S+|data:image\/[a-z+.-]+(;[^,]*)?,)/i.test(raw.image))?raw.image:''
    // 225 第23条：有 html 内容的组件永不因标题变棋盘（账本标题含
    // 「五子棋」曾被转成棋盘，点开账本也是五子棋）。只有显式
    // game:'gomoku'，或标题命中且没有 html（旧版已装棋盘）才转。
    const cfg=raw?.config as {html?:unknown,js?:unknown}|undefined
    const hasHtml=hasMeaningfulWidgetHtml(cfg?.html,cfg?.js)
    if(!hasHtml&&(raw?.game==='gomoku'||isGomokuTitle(title)))return {title,...(emoji?{emoji}:{}),...(image?{image}:{}),game:'gomoku',...(raw?.config===undefined?{}:{config:raw.config})}
    try{
      return {title,...(emoji?{emoji}:{}),...(image?{image}:{}),config:normalizeSandboxConfig(raw?.config)}
    }catch{
      // config 读坏：原样保留 config 并标 broken 走恢复页，
      // 不换成便利贴样本、写回时也不覆盖原文。
      return {title,...(emoji?{emoji}:{}),...(image?{image}:{}),broken:true,...(raw?.config===undefined?{}:{config:raw.config})}
    }
  },render:({person,id,state,onEvent,shared,actor})=>{
    const kind=widgetRenderKind(state)
    if(kind==='gomoku')return <GomokuGame key={person+':'+id} person={person} id={id} onEvent={onEvent}/>
    if(kind==='broken')return <BrokenWidget person={person} id={id} title={String((state as {title?:unknown})?.title||'自定义微件')}/>
    return <CustomSandboxWidget person={person} id={id} state={state} onEvent={onEvent} shared={shared} actor={actor}/>
  }},
}
