import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {ACTIVE_PACK_KEY,PACKS_KEY,retireBuiltInThemeSelection,saveThemePacks} from '../src/themePack.mjs'
import {launcherVariantForTheme} from '../src/themeLauncher.mjs'
const id='qijian-gingerbread-christmas'
const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
function storage(entries=[]){
 const data=new Map(entries)
 return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}
}
test('retired Gingerbread no longer ships or changes the launcher, but old shortcuts can still start the app',()=>{
 assert.equal(existsSync(new URL('../src/assets/gingerbread-christmas.zip',import.meta.url)),false)
 assert.doesNotMatch(source('src/builtinThemes.ts'),/loadBuiltInGingerbread|姜饼屋/)
 assert.equal(launcherVariantForTheme(id),'default')
 const manifest=source('android/app/src/main/AndroidManifest.xml')
 const alias=manifest.match(/<activity-alias\s+android:name="\.LauncherGingerbread"[\s\S]*?<\/activity-alias>/)?.[0]
 assert.match(alias,/android:icon="@mipmap\/ic_launcher"/)
 assert.match(source('android/app/src/main/java/com/sulzhu/aihome/ThemeLauncherPlugin.java'),/RADIO_ALIAS, GINGERBREAD_ALIAS/)
})
for(const id of ['qijian-gingerbread-christmas','qijian-night-white']){
test('upgrade clears only the retired built-in selection '+id+'; other themes and records stay',()=>{
 const s=storage([[ACTIVE_PACK_KEY,id],['ai-home.imageStickers','preserve me'],['ai-home.conversations','preserve chats']])
 saveThemePacks([{format:'qijian-theme-pack',version:1,id:'custom-pack',name:'我的纸',tokens:{accent:'#778888'}}],s)
 const before=s.getItem(PACKS_KEY)
 assert.equal(retireBuiltInThemeSelection(s),true)
 assert.equal(s.getItem(ACTIVE_PACK_KEY),null)
 assert.equal(s.getItem(PACKS_KEY),before)
 assert.equal(s.getItem('ai-home.imageStickers'),'preserve me')
 assert.equal(s.getItem('ai-home.conversations'),'preserve chats')
 s.setItem(ACTIVE_PACK_KEY,'qijian-rain-radio')
 assert.equal(retireBuiltInThemeSelection(s),false)
 assert.equal(s.getItem(ACTIVE_PACK_KEY),'qijian-rain-radio')
})
test('an actual user-imported pack sharing '+id+' is not deleted or deselected',()=>{
 const s=storage([[ACTIVE_PACK_KEY,id]])
 saveThemePacks([{format:'qijian-theme-pack',version:1,id,name:'自己的主题',tokens:{accent:'#444488'}}],s)
 assert.equal(retireBuiltInThemeSelection(s),false)
 assert.equal(s.getItem(ACTIVE_PACK_KEY),id)
})
}
