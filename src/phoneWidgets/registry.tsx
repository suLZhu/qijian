import type {WidgetBridge} from '../phoneWidgetBridge.mjs'
import {AlbumWidget} from './album'
import {CustomSandboxWidget} from './custom'
import {GomokuGame} from './GomokuGame'
import {hasMeaningfulWidgetHtml,isGomokuTitle,widgetRenderKind} from './gomoku.mjs'
import {normalizeSandboxConfig} from '../sandboxWidget.mjs'
import type {AlbumPhoto} from '../albumStore.mjs'
import type {ReactNode} from 'react'
import type {DreamNote} from '../dreamStore.mjs'
import type {PhoneSize,WidgetItem} from '../phoneGrid.mjs'
import {DreamWidget} from './dream'
import {MemoryWidget} from './memory'

type WidgetContext={person:string;id:string;note?:Pick<DreamNote,'monologue'|'summary'>;photo?:AlbumPhoto|null;open:(tab:'river'|'dream'|'album')=>void;state:WidgetItem['state'];setState:(state:WidgetItem['state'])=>void;onEvent?:WidgetBridge}
type WidgetDefinition={label:string;sizes:readonly PhoneSize[];render?:(context:WidgetContext)=>ReactNode;normalizeState?:(input:unknown)=>Record<string,unknown>}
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
    return {title,...(emoji?{emoji}:{}),config:normalizeSandboxConfig(raw?.config)}
  },render:({person,id,state,onEvent})=>widgetRenderKind(state)==='gomoku'?<GomokuGame key={person+':'+id} person={person} id={id} onEvent={onEvent}/>:<CustomSandboxWidget person={person} id={id} state={state} onEvent={onEvent}/>},
}
export const defaultPhoneLayout:WidgetItem[]=[
  {id:'dream',type:'dream',size:'4×2',x:0,y:0,hidden:false,state:{}},
  {id:'memory',type:'memory',size:'1×1',x:0,y:2,hidden:false,state:{}},
  {id:'album',type:'album',size:'2×2',x:1,y:2,hidden:false,state:{}},
  {id:'custom',type:'custom',size:'2×2',x:2,y:4,hidden:true,state:{}},
]
