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
test('renderer死亡不在死WebView投递，有界计数窗持久化并可见恢复，后台死亡等待回前台',()=>{
  // 计数窗策略本身是纯 Java 真行为测（RendererRecoveryPolicyTest，
  // 含 >5s 间隔反复死亡仍有界）；此处只验 MainActivity 接线：
  // 死亡即持久化计数、决策走策略、手动重开清计数。
  const activity=source('MainActivity')
  const listener=activity.slice(activity.indexOf('public boolean onRenderProcessGone'),activity.indexOf('private void injectSafeArea'))
  assert.match(listener,/rendererGone = true/)
  assert.match(listener,/recordRendererDeath\(detail == null \|\| detail\.didCrash\(\)\)/,'P2-4: didCrash 区分崩溃与系统回收')
  assert.match(listener,/scheduleRendererRecovery\(\)/)
  assert.doesNotMatch(listener,/view\.post|if \(!recent\)/)
  assert.match(activity,/RendererRecoveryPolicy\.shouldAutoRecreate\(rendererDeaths\(\)/)
  assert.match(activity,/getSharedPreferences\(RENDERER_PREFS, MODE_PRIVATE\)/)
  assert.doesNotMatch(activity,/lastAutoRendererRecoveryAt/)
  assert.match(activity,/rendererRecoveryHandler\.post\(/)
  assert.match(activity,/Lifecycle\.State\.RESUMED/)
  assert.match(activity,/setPositiveButton\("重新打开", \(d,w\) -> \{ clearRendererDeaths\(\); persistReclaimState\(new long\[0\],/,'手动重开清崩溃计数与回收连击并落盘')
  assert.match(activity,/RENDERER_RECLAIM_STREAK_KEY/,'P1-1 连环回收连击落 SharedPreferences 跨 recreate')
  assert.doesNotMatch(activity,/private long\[\] rendererReclaimStreak =/,'连击不得是随 recreate 清零的实例字段')
  assert.match(activity,/onResume\(\)[\s\S]*?if \(rendererGone\) \{[\s\S]*?scheduleRendererRecovery\(\)/)
  assert.doesNotMatch(activity,/clearCache\(|clearHistory\(|deleteDatabase\(/)
})
test('渲染恢复期onResume/onNewIntent不丢oauth/安装续装/通知目标',()=>{
  const activity=source('MainActivity')
  const onResume=activity.slice(activity.indexOf('public void onResume()'),activity.indexOf('public void onStop()'))
  const goneBranch=onResume.slice(onResume.indexOf('if (rendererGone)'),onResume.indexOf('scheduleRendererRecovery()'))
  assert.match(goneBranch,/systemBridge\.onResume\(\)/,'恢复期回前台须先跑安装续装')
  assert.match(goneBranch,/oauthBridge\.restore\(\)/,'恢复期回前台须恢复OAuth')
  const onNewIntent=activity.slice(activity.indexOf('protected void onNewIntent'),activity.indexOf('public void onResume()'))
  assert.match(onNewIntent,/systemBridge\.handleOpenIntent\(intent\)/)
  assert.doesNotMatch(onNewIntent,/!rendererGone/,'通知目标落偏好不依赖WebView，恢复期不得跳过')
})
