import type {WidgetBridge} from '../phoneWidgetBridge.mjs'
import {AlbumWidget} from './album'
import {CustomSandboxWidget} from './custom'
import {GomokuGame} from './GomokuGame'
import {hasMeaningfulWidgetHtml,isGomokuTitle,widgetRenderKind} from './gomoku.mjs'
import {normalizeSandboxConfig} from '../sandboxWidget.mjs'
import type {AlbumPhoto} from '../albumStore.mjs'
import {useState,type ReactNode} from 'react'
import type {DreamNote} from '../dreamStore.mjs'
import type {PhoneSize,WidgetItem} from '../phoneGrid.mjs'
import {DreamWidget} from './dream'
import {MemoryWidget} from './memory'

type WidgetContext={person:string;id:string;note?:Pick<DreamNote,'monologue'|'summary'>;photo?:AlbumPhoto|null;open:(tab:'river'|'dream'|'album')=>void;state:WidgetItem['state'];setState:(state:WidgetItem['state'])=>void;onEvent?:WidgetBridge}
type WidgetDefinition={label:string;sizes:readonly PhoneSize[];render?:(context:WidgetContext)=>ReactNode;normalizeState?:(input:unknown)=>Record<string,unknown>}
// 36：存量 HTML 被旧版吞掉的组件恢复页——不渲染棋盘冒充，
// 一键发消息给对应助手，请他用 update 原位重发（ID/存档保留）。
export const WIDGET_REPAIR_EVENT='qijian:widget-repair-request'
function BrokenWidget({person,id,title}:{person:string;id:string;title:string}){
  const [sent,setSent]=useState(false)
  return <section className="qj-widget-broken" aria-label={title+'需要恢复'}>
    <b>{title}</b>
    <p>这个组件的内容被旧版本吞掉了，只剩标题，所以打开会串成别的样子。本地存档还在，让助手把内容重新发一次就能原位恢复，不用删掉重建。</p>
    <button type="button" disabled={sent} onClick={()=>{
      window.dispatchEvent(new CustomEvent(WIDGET_REPAIR_EVENT,{detail:{person,widgetId:id,title}}))
      setSent(true)
    }}>{sent?'已发给助手，等他重发':'一键请助手重发恢复'}</button>
  </section>
}

export const phoneWidgets:Record<string,WidgetDefinition>={
  dream:{label:'夜梦回响',sizes:['2×1','2×2','4×2','4×4'],render:({note,open})=><DreamWidget note={note} open={()=>open('dream')}/>},
  memory:{label:'记忆空间',sizes:['1×1','2×1','2×2','4×2','4×4'],render:({open})=><MemoryWidget open={()=>open('river')}/>},
  album:{label:'私人相册',sizes:['2×2','4×2','4×4'],render:({photo,open})=><AlbumWidget row={photo} open={()=>open('album')}/>},
  custom:{label:'自定义微件',sizes:['2×2','4×2','4×4'],normalizeState:input=>{
    const raw=input as Record<string,unknown>|undefined
    const title=String(raw?.title||'自定义微件').slice(0,40)
    const emoji=typeof raw?.emoji==='string'?raw.emoji.trim().slice(0,8):''
    // 225 第23条：有 html 内容的组件永不因标题变棋盘（账本标题含
    // 「五子棋」曾被转成棋盘，点开账本也是五子棋）。只有显式
    // game:'gomoku'，或标题命中且没有 html（旧版已装棋盘）才转。
    const cfg=raw?.config as {html?:unknown,js?:unknown}|undefined
    const hasHtml=hasMeaningfulWidgetHtml(cfg?.html,cfg?.js)
    if(!hasHtml&&(raw?.game==='gomoku'||isGomokuTitle(title)))return {title,...(emoji?{emoji}:{}),game:'gomoku',...(raw?.config===undefined?{}:{config:raw.config})}
    try{
      return {title,...(emoji?{emoji}:{}),config:normalizeSandboxConfig(raw?.config)}
    }catch{
      // config 读坏：原样保留 config 并标 broken 走恢复页，
      // 不换成便利贴样本、写回时也不覆盖原文。
      return {title,...(emoji?{emoji}:{}),broken:true,...(raw?.config===undefined?{}:{config:raw.config})}
    }
  },render:({person,id,state,onEvent})=>{
    const kind=widgetRenderKind(state)
    if(kind==='gomoku')return <GomokuGame key={person+':'+id} person={person} id={id} onEvent={onEvent}/>
    if(kind==='broken')return <BrokenWidget person={person} id={id} title={String((state as {title?:unknown})?.title||'自定义微件')}/>
    return <CustomSandboxWidget person={person} id={id} state={state} onEvent={onEvent}/>
  }},
}
export const defaultPhoneLayout:WidgetItem[]=[
  {id:'dream',type:'dream',size:'4×2',x:0,y:0,hidden:false,state:{}},
  {id:'memory',type:'memory',size:'1×1',x:0,y:2,hidden:false,state:{}},
  {id:'album',type:'album',size:'2×2',x:1,y:2,hidden:false,state:{}},
  {id:'custom',type:'custom',size:'2×2',x:2,y:4,hidden:true,state:{}},
]
