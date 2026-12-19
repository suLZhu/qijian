import packagedRadio from './assets/rain-radio.zip?url'
import {packFromZip,type ThemePack} from './themePack.mjs'
import {NIGHT_WHITE_THEME_ID,loadBuiltInNightWhite} from './builtinNightWhite'
import {PIG_CLAW_THEME_ID,loadBuiltInPigClaw} from './builtinPigClaw'
import {CRAYON_THEME_ID,loadBuiltInCrayon} from './builtinCrayon'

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

// 225 第25条（顾惟定）：内置只留花笺（默认）+夜白。蜡笔/噗叽/晴空电台
// 改成主题包：不再常驻预载，主题页点按装回为导入包后轮换使用；正用着
// 升级时启动自动装回，不丢选择。包文件本体暂随应用分发供一键装回，
// 资产移出主包需有下载托管，拆下一包（见交付说明）。
export const BUILTIN_THEME_PACKS=[
  {id:NIGHT_WHITE_THEME_ID,name:'夜白',hint:'荧光白线',colors:['#08080b','#19191e','#7d7c88','#f1eff4'],load:loadBuiltInNightWhite},
]
export const EXPORTED_THEME_PACKS=[
  {id:PIG_CLAW_THEME_ID,name:'噗叽抓娃娃',hint:'毛绒娃娃 · 奶油橘',colors:['#fff6e8','#ffd6ad','#c2d2b5','#bd7052'],load:loadBuiltInPigClaw},
  {id:CRAYON_THEME_ID,name:'我的蜡笔本',hint:'人物手账',colors:['#e7edf4','#f5e8d1','#224b80','#a84c3d'],load:loadBuiltInCrayon},
  {id:RADIO_THEME_ID,name:'晴空电台',hint:'雨后晴空 · 可爱像素',colors:['#F5FAFF','#9BD9F6','#CFBEFF','#E997CF'],load:loadRadio},
]
export const builtInThemePack=(id:string|undefined)=>BUILTIN_THEME_PACKS.find(pack=>pack.id===id)
export const exportedThemePack=(id:string|undefined)=>EXPORTED_THEME_PACKS.find(pack=>pack.id===id)
