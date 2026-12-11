import packagedGingerbread from './assets/gingerbread-christmas.zip?url'
import {packFromZip,type ThemePack} from './themePack.mjs'

export const GINGERBREAD_THEME_ID='qijian-gingerbread-christmas'

let load:Promise<ThemePack>|undefined
export function loadBuiltInGingerbread() {
  return load??=(async()=>{
    const response=await fetch(packagedGingerbread)
    if(!response.ok)throw new Error('内置姜饼屋主题读取失败')
    const pack=await packFromZip(await response.arrayBuffer())
    if(pack.id!==GINGERBREAD_THEME_ID)throw new Error('内置主题标识不匹配')
    return pack
  })().catch(error=>{load=undefined;throw error})
}

// 姜饼屋·圣诞：逐页场景主题包，见 src/assets/gingerbread-christmas.zip
