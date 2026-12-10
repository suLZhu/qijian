import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {launcherVariantForTheme,syncThemeLauncherIcon} from '../src/themeLauncher.mjs'
const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
test('only the global scrapbook preset can request the preinstalled launcher; web is unchanged',async()=>{
  assert.equal(launcherVariantForTheme('qijian-crayon-childbook'),'crayon')
  assert.equal(launcherVariantForTheme('qijian-crayon-childbook-foreign'),'default')
  assert.equal(launcherVariantForTheme(),'default')
  assert.equal(await syncThemeLauncherIcon('qijian-crayon-childbook'),false)
  const app=source('src/App.tsx')
  assert.match(app,/syncThemeLauncherIcon\(activePack\?\.id\)/)
  assert.match(app,/id!==CRAYON_THEME_ID/)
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
