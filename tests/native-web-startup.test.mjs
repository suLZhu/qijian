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
