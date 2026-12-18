import type {WidgetBridge} from '../phoneWidgetBridge.mjs'
import {AlbumWidget} from './album'
import {CustomSandboxWidget} from './custom'
import {GomokuGame} from './GomokuGame'
import {isGomokuTitle} from './gomoku.mjs'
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
    if(raw?.game==='gomoku'||isGomokuTitle(title))return {title,...(emoji?{emoji}:{}),game:'gomoku',...(raw?.config===undefined?{}:{config:raw.config})}
    return {title,...(emoji?{emoji}:{}),config:normalizeSandboxConfig(raw?.config)}
  },render:({person,id,state,onEvent})=>state.game==='gomoku'?<GomokuGame key={person+':'+id} person={person} id={id} onEvent={onEvent}/>:<CustomSandboxWidget person={person} id={id} state={state} onEvent={onEvent}/>},
}
export const defaultPhoneLayout:WidgetItem[]=[
  {id:'dream',type:'dream',size:'4×2',x:0,y:0,hidden:false,state:{}},
  {id:'memory',type:'memory',size:'1×1',x:0,y:2,hidden:false,state:{}},
  {id:'album',type:'album',size:'2×2',x:1,y:2,hidden:false,state:{}},
  {id:'custom',type:'custom',size:'2×2',x:2,y:4,hidden:true,state:{}},
]
