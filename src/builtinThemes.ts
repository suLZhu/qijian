import {DEFAULT_THEME,THEMES} from './theme'
import {BUILTIN_THEMES,IMPORTABLE_THEME_PACKS} from './themeCatalog.mjs'

export const FLOWER_THEME_ID=BUILTIN_THEMES[0].id
export const FLOWER_THEME=THEMES.find(theme=>theme.id===DEFAULT_THEME.theme)!

export const CRAYON_THEME_ID='qijian-crayon-childbook'
export const PIG_CLAW_THEME_ID='qijian-pig-claw'
export const RADIO_THEME_ID='qijian-rain-radio'

// 花笺是唯一内置；其余主题仅保留可选的外部导入文件。
// 目录单一源在 themeCatalog.mjs，capabilities/工具描述同源生成。
export const EXPORTED_THEME_PACKS=IMPORTABLE_THEME_PACKS
export const exportedThemePack=(id:string|undefined)=>EXPORTED_THEME_PACKS.find(pack=>pack.id===id)
// 旧版已装回/正用的三套包没有 css 字段：升级后皮肤规则不在包里，
// 必须明确提示重新导入新版包文件，不许静默变素胚。
export const legacyExportedPack=(pack:{id:string;css?:string}|null|undefined)=>
  !!pack&&!!exportedThemePack(pack.id)&&!pack.css
