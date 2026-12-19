import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const packDir=mkdtempSync(join(tmpdir(),'qijian-theme-packs-'))
execFileSync('node',['scripts/build-theme-packs.mjs',packDir],{stdio:'ignore'})
const crayonZip=()=>readFileSync(join(packDir,'栖间主题-我的蜡笔本.zip'))
import {launcherVariantForTheme,syncThemeLauncherIcon} from '../src/themeLauncher.mjs'
const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
test('only the global scrapbook preset can request the preinstalled launcher; web is unchanged',async()=>{
  assert.equal(launcherVariantForTheme('qijian-crayon-childbook'),'crayon')
  assert.equal(launcherVariantForTheme('qijian-crayon-childbook-foreign'),'default')
  assert.equal(launcherVariantForTheme(),'default')
  assert.equal(await syncThemeLauncherIcon('qijian-crayon-childbook'),false)
  const app=source('src/App.tsx')
  assert.match(app,/syncThemeLauncherIcon\(activePack\?\.id\)/)
  assert.match(app,/builtInThemePack\(getActivePackId\(\)\)/)
})
test('native launcher aliases toggle only registered branded entries and never MainActivity',()=>{
  const manifest=source('android/app/src/main/AndroidManifest.xml')
  const original=manifest.match(/<activity-alias\s+android:name="\.LauncherDefault"[\s\S]*?<\/activity-alias>/)?.[0]
  const crayon=manifest.match(/<activity-alias\s+android:name="\.LauncherCrayon"[\s\S]*?<\/activity-alias>/)?.[0]
  assert.match(original,/android:enabled="true"/)
  assert.match(crayon,/android:enabled="false"/)
  assert.match(crayon,/android:icon="@mipmap\/ic_launcher_crayon"/)
  for(const alias of [original,crayon]){
    assert.match(alias,/android:targetActivity="\.MainActivity"/)
    assert.match(alias,/android.intent.category.LAUNCHER/)
  }
  const main=manifest.match(/<activity\b[^>]+android:name="\.MainActivity"[\s\S]*?<\/activity>/)?.[0]
  assert.ok(main)
  assert.doesNotMatch(main,/category.LAUNCHER/)
  assert.match(main,/subscription-return/)
  const java=source('android/app/src/main/java/com/sulzhu/aihome/ThemeLauncherPlugin.java')
  assert.match(java,/setComponentEnabledSettings\(/)
  assert.match(java,/DONT_KILL_APP/)
  assert.doesNotMatch(java,/MainActivity/)
})

test('the exported crayon pack uses stored ZIP entries for older Android WebView',async()=>{
  const {packFromZip}=await import('../src/themePack.mjs')
  const zip=crayonZip()
  const eocd=zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]))
  let offset=zip.readUInt32LE(eocd+16)
  for(let i=0;i<zip.readUInt16LE(eocd+10);i++){
    assert.equal(zip.readUInt32LE(offset),0x02014b50)
    assert.equal(zip.readUInt16LE(offset+10),0,'exported pack must not require WebView deflate')
    offset+=46+zip.readUInt16LE(offset+28)+zip.readUInt16LE(offset+30)+zip.readUInt16LE(offset+32)
  }
  const pack=await packFromZip(zip)
  assert.equal(pack.id,'qijian-crayon-childbook')
  assert.equal(pack.tokens['--home-layout'],'scrapbook')
  assert.match(pack.tokens['--home-torn-main'],/^url\("data:image\/webp/)
  assert.match(pack.tokens['--home-torn-secondary'],/^url\("data:image\/webp/)
  assert.notEqual(pack.tokens['--home-torn-main'],pack.tokens['--home-torn-secondary'])
  assert.equal(pack.font.family,'Qijian Crayon')
  assert.match(pack.font.src,/^data:font\/woff;base64,/)
  assert.ok(pack.tokens['--home-record-image'].startsWith('url("data:image/webp;base64,'))
})

test('launcher refresh never disables an alias while the app is foregrounded',()=>{
  const java=source('android/app/src/main/java/com/sulzhu/aihome/ThemeLauncherPlugin.java')
  assert.match(java,/handleOnStart\(\)\s*\{\s*activityStopped = false;/)
  assert.match(java,/handleOnStop\(\)\s*\{\s*activityStopped = true;\s*applyWhenStopped\(\)/)
  assert.match(java,/pendingVariant = variant;\s*boolean applied = applyWhenStopped\(\)/)
  assert.match(java,/private boolean applyWhenStopped\(\)\s*\{\s*if \(!activityStopped \|\| pendingVariant == null\) return false;\s*try\s*\{\s*applyVariant\(pendingVariant\);\s*pendingVariant = null;/)
  assert.equal(java.match(/applyVariant\(/g)?.length,2,'only the stopped gate may call the native writer')
})

test('scrapbook walls use the decoded image source and supply visible transparent chat trims',async()=>{
  const {packFromZip,themeWindowArt}=await import('../src/themePack.mjs')
  const p=await packFromZip(crayonZip())
  const art=themeWindowArt(p)
  assert.ok(art.record.startsWith('data:image/webp;base64,'))
  assert.ok(art.flowers.startsWith('data:image/webp;base64,'))
  assert.ok(art.record!==art.flowers)
  assert.equal(p.tokens['--send-bg'],'transparent')
  assert.equal(p.tokens['--circle-game-bg'],'transparent')
  assert.equal(p.tokens['--chat-paper-trim'],undefined)
  assert.equal(p.tokens['--bubble-stitch-layout'],undefined)
})

test('scrapbook browser favicon uses the same lighthouse art and resets to default',async()=>{
  const {syncThemeFavicon}=await import('../src/themeLauncher.mjs')
  const calls=[]
  globalThis.document={querySelector(selector){
    assert.equal(selector,'link[rel="icon"]')
    return {setAttribute:(...args)=>calls.push(args)}
  }}
  try{
    syncThemeFavicon('qijian-crayon-childbook','/test/')
    syncThemeFavicon(undefined,'/test/')
    assert.deepEqual(calls,[['href','/test/brand/favicon-crayon.png'],['href','/test/favicon.png']])
    const web=readFileSync(new URL('../public/brand/favicon-crayon.png',import.meta.url))
    assert.deepEqual(web,readFileSync(new URL('../android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_crayon.png',import.meta.url)))
  }finally{delete globalThis.document}
})

test('Rain Radio is a native adaptive icon and uses a distinct monochrome glyph',()=>{
  const resources='android/app/src/main/res/'
  const apk=source('android/app/src/main/AndroidManifest.xml')
  assert.match(apk,/<activity-alias\s+android:name="\.LauncherRadio"[\s\S]*?android:icon="@mipmap\/ic_launcher_radio"/)
  const v26=source(resources+'mipmap-anydpi-v26/ic_launcher_radio.xml')
  const v33=source(resources+'mipmap-anydpi-v33/ic_launcher_radio.xml')
  for(const xml of [v26,v33]){
    assert.match(xml,/<adaptive-icon/)
    assert.match(xml,/@color\/ic_launcher_radio_background/)
    assert.match(xml,/@drawable\/ic_launcher_radio_art/)
  }
  assert.doesNotMatch(v26,/<monochrome/)
  assert.match(v33,/<monochrome android:drawable="@drawable\/ic_launcher_radio_monochrome"/)
  assert.match(source(resources+'drawable/ic_launcher_radio_art.xml'),/#78DDFF/)
  assert.notEqual(source(resources+'drawable/ic_launcher_radio_art.xml'),source(resources+'drawable/ic_launcher_radio_monochrome.xml'))
})

test('assistant notification icons use global theme without waiting for launcher switch',()=>{
  const base='android/app/src/main/java/com/sulzhu/aihome/'
  const launcher=source(base+'ThemeLauncherPlugin.java')
  assert.match(launcher,/ThemeNotificationIcons\.remember\(getContext\(\), variant\);\s*pendingVariant = variant;/)
  const icons=source(base+'ThemeNotificationIcons.java')
  assert.match(icons,/case "crayon": return R\.drawable\.ic_stat_crayon/)
  assert.match(icons,/case "radio": return R\.drawable\.ic_stat_radio/)
  assert.match(source(base+'GenerationService.java'),/setSmallIcon\(ThemeNotificationIcons\.small\(this\)\)/)
  const notifications=source(base+'SystemNotifier.java')
  assert.match(notifications,/setSmallIcon\(ThemeNotificationIcons\.small\(c\)\)/)
  assert.match(notifications,/icon == null && !assistantId\.isEmpty\(\)\) icon = ThemeNotificationIcons\.accentBadge\(c\)/)
})
