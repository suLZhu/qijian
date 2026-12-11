import {Capacitor,registerPlugin} from '@capacitor/core'

const pluginName='QijianThemeLauncher'
const launcher=registerPlugin(pluginName)

// Native icons are compiled resources. An imported theme ZIP cannot supply
// arbitrary launcher artwork, and only the active global pack changes it.
export function launcherVariantForTheme(id){
  return id==='qijian-crayon-childbook'?'crayon':id==='qijian-rain-radio'?'radio':id==='qijian-gingerbread-christmas'?'gingerbread':'default'
}

let scheduled=Promise.resolve(false)
let requested
let applied
export function syncThemeLauncherIcon(id){
  if(Capacitor.getPlatform()!=='android'||!Capacitor.isPluginAvailable(pluginName))return Promise.resolve(false)
  const variant=launcherVariantForTheme(id)
  requested=variant
  scheduled=scheduled.then(async()=>{
    if(variant!==requested)return false
    if(variant===applied)return true
    try{
      await launcher.setVariant({variant})
      applied=variant
      return true
    }catch{
      // The launcher can reject a component change. Keep the app usable;
      // reopening or selecting a different theme lets the app retry.
      applied=undefined
      return false
    }
  })
  return scheduled
}

// Browser tabs are separate from the Android desktop alias; keep both in sync.
export function syncThemeFavicon(id,base='/'){
  const link=globalThis.document?.querySelector('link[rel="icon"]')
  const variant=launcherVariantForTheme(id)
  if(link)link.setAttribute('href',base+(variant==='default'?'favicon.png':`brand/favicon-${variant}.png`))
}
