import {NIGHT_WHITE_THEME_ID,loadBuiltInNightWhite} from './builtinNightWhite'
import {DEFAULT_THEME,THEMES} from './theme'

export const FLOWER_THEME_ID='flower-notes'
export const FLOWER_THEME=THEMES.find(theme=>theme.id===DEFAULT_THEME.theme)!

export const CRAYON_THEME_ID='qijian-crayon-childbook'
export const PIG_CLAW_THEME_ID='qijian-pig-claw'
export const RADIO_THEME_ID='qijian-rain-radio'

// 226 主题彻底分解：应用内只留花笺（默认）+夜白。蜡笔/噗叽/晴空电台的
// CSS/图标/字体/装饰资产全部移出主包，成为独立可导入主题包文件
// （源码在仓库 theme-packs/，构建脚本 scripts/build-theme-packs.mjs）。
// 这里只留元数据给主题页提示导入，不再有任何资产 loader。
export const BUILTIN_THEME_PACKS=[
  {id:NIGHT_WHITE_THEME_ID,name:'夜白',hint:'荧光白线',colors:['#08080b','#19191e','#7d7c88','#f1eff4'],load:loadBuiltInNightWhite},
]
export const EXPORTED_THEME_PACKS=[
  {id:PIG_CLAW_THEME_ID,name:'噗叽抓娃娃',hint:'毛绒娃娃 · 奶油橘',colors:['#fff6e8','#ffd6ad','#c2d2b5','#bd7052'],file:'栖间主题-噗叽抓娃娃.zip'},
  {id:CRAYON_THEME_ID,name:'我的蜡笔本',hint:'人物手账',colors:['#e7edf4','#f5e8d1','#224b80','#a84c3d'],file:'栖间主题-我的蜡笔本.zip'},
  {id:RADIO_THEME_ID,name:'晴空电台',hint:'雨后晴空 · 可爱像素',colors:['#F5FAFF','#9BD9F6','#CFBEFF','#E997CF'],file:'栖间主题-晴空电台.zip'},
]
export const builtInThemePack=(id:string|undefined)=>BUILTIN_THEME_PACKS.find(pack=>pack.id===id)
export const exportedThemePack=(id:string|undefined)=>EXPORTED_THEME_PACKS.find(pack=>pack.id===id)
// 旧版已装回/正用的三套包没有 css 字段：升级后皮肤规则不在包里，
// 必须明确提示重新导入新版包文件，不许静默变素胚。
export const legacyExportedPack=(pack:{id:string;css?:string}|null|undefined)=>
  !!pack&&!!exportedThemePack(pack.id)&&!pack.css
