import packagedCrayon from './assets/crayon-scrapbook.zip?url'
import {packFromZip,type ThemePack} from './themePack.mjs'

export const CRAYON_THEME_ID='qijian-crayon-childbook'

let load:Promise<ThemePack>|undefined
export function loadBuiltInCrayon() {
  return load??=(async()=>{
    const response=await fetch(packagedCrayon)
    if(!response.ok)throw new Error('内置蜡笔主题读取失败')
    const pack=await packFromZip(await response.arrayBuffer())
    if(pack.id!==CRAYON_THEME_ID)throw new Error('内置主题标识不匹配')
    return pack
  })().catch(error=>{load=undefined;throw error})
}
