import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const source=(name)=>readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/'+name+'.java',import.meta.url),'utf8')
test('native white-screen recovery probes the root and can reload builtin assets without clearing data',()=>{
  const monitor=source('WebStartupRecovery'),activity=source('MainActivity')
  assert.match(monitor,/qijian-boot-recovery/)
  assert.match(monitor,/handler\.postDelayed\(unresponsive, 2500\)/)
  assert.match(monitor,/bridge\.setServerAssetPath\(Bridge\.DEFAULT_WEB_ASSET_DIR\)/)
  assert.doesNotMatch(monitor,/clearCache|clearStorage|deleteDatabase|\.clear\(/)
  assert.match(activity,/onResume\(\)[\s\S]*?webStartupRecovery\.start\(/)
  assert.match(activity,/onStop\(\)[\s\S]*?webStartupRecovery\.stop\(/)
})
test('renderer死亡不在死WebView投递，重复死亡跨Activity节流并可见恢复，后台死亡等待回前台',()=>{
  const activity=source('MainActivity')
  const listener=activity.slice(activity.indexOf('public boolean onRenderProcessGone'),activity.indexOf('private void injectSafeArea'))
  assert.match(listener,/rendererGone = true/)
  assert.match(listener,/scheduleRendererRecovery\(\)/)
  assert.doesNotMatch(listener,/view\.post|if \(!recent\)/)
  assert.match(activity,/static long lastAutoRendererRecoveryAt/)
  assert.match(activity,/rendererRecoveryHandler\.post\(/)
  assert.match(activity,/Lifecycle\.State\.RESUMED/)
  assert.match(activity,/setPositiveButton\("重新打开"/)
  assert.match(activity,/onResume\(\)[\s\S]*?if \(rendererGone\) \{[\s\S]*?scheduleRendererRecovery\(\)/)
  assert.doesNotMatch(activity,/clearCache\(|clearHistory\(|deleteDatabase\(/)
})
