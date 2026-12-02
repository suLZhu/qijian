import type {ReactNode} from 'react'
import type {DreamNote} from '../dreamStore.mjs'
import type {PhoneSize,WidgetItem} from '../phoneGrid.mjs'
import {DreamWidget} from './dream'
import {MemoryWidget} from './memory'

type WidgetContext={note?:DreamNote;open:(tab:'river'|'dream')=>void;state:WidgetItem['state'];setState:(state:WidgetItem['state'])=>void}
type WidgetDefinition={label:string;sizes:readonly PhoneSize[];render?:(context:WidgetContext)=>ReactNode;normalizeState?:(input:unknown)=>Record<string,unknown>}
export const phoneWidgets:Record<string,WidgetDefinition>={
  dream:{label:'夜梦回响',sizes:['2×1','2×2','4×2','4×4'],render:({note,open})=><DreamWidget note={note} open={()=>open('dream')}/>},
  memory:{label:'记忆空间',sizes:['1×1','2×1','2×2','4×2','4×4'],render:({open})=><MemoryWidget open={()=>open('river')}/>},
  album:{label:'私人相册',sizes:['1×1','2×2','4×2','4×4']},
  custom:{label:'自定义微件',sizes:['1×1','2×1','2×2','4×2','4×4']},
}
export const defaultPhoneLayout:WidgetItem[]=[
  {id:'dream',type:'dream',size:'4×2',x:0,y:0,hidden:false,state:{}},
  {id:'memory',type:'memory',size:'1×1',x:0,y:2,hidden:false,state:{}},
  {id:'album',type:'album',size:'1×1',x:1,y:2,hidden:true,state:{}},
  {id:'custom',type:'custom',size:'1×1',x:2,y:2,hidden:true,state:{}},
]
