import packagedRadio from './assets/rain-radio.zip?url'
import {packFromZip,type ThemePack} from './themePack.mjs'
import {CRAYON_THEME_ID,loadBuiltInCrayon} from './builtinCrayon'
import {GINGERBREAD_THEME_ID,loadBuiltInGingerbread} from './builtinGingerbread'

export const RADIO_THEME_ID='qijian-rain-radio'
let pending:Promise<ThemePack>|undefined
function loadRadio(){
  return pending??=(async()=>{
    const response=await fetch(packagedRadio)
    if(!response.ok)throw new Error('内置晴空电台读取失败')
    const pack=await packFromZip(await response.arrayBuffer())
    if(pack.id!==RADIO_THEME_ID)throw new Error('内置主题标识不匹配')
    return pack
  })().catch(error=>{pending=undefined;throw error})
}

export const BUILTIN_THEME_PACKS=[
  {id:CRAYON_THEME_ID,name:'我的蜡笔本',hint:'人物手账',colors:['#e7edf4','#f5e8d1','#224b80','#a84c3d'],load:loadBuiltInCrayon},
  {id:RADIO_THEME_ID,name:'晴空电台',hint:'雨后晴空 · 可爱像素',colors:['#F5FAFF','#9BD9F6','#CFBEFF','#E997CF'],load:loadRadio},
  {id:GINGERBREAD_THEME_ID,name:'姜饼屋·圣诞',hint:'墨绿雪夜灯笼糖果',colors:['#1d3529','#f5e8d1','#9e3b32','#c19a4b'],load:loadBuiltInGingerbread},
]
export const builtInThemePack=(id:string|undefined)=>BUILTIN_THEME_PACKS.find(pack=>pack.id===id)
