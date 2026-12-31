import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const source=(name)=>readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/'+name+'.java',import.meta.url),'utf8')
test('native white-screen recovery probes the root and can reload builtin assets without clearing data',()=>{
  // 判定真行为测在 WebStartupProbePolicyTest（落闩/真白屏两次
  // EMPTY/超时延长窗/非前台顺延/稍后抑制/迟到 true 自关）；
  // 此处只验接线形状：策略驱动、force 重布防、前台门、停表对称。
  const monitor=source('WebStartupRecovery'),activity=source('MainActivity'),policy=source('WebStartupProbePolicy')
  assert.match(monitor,/qijian-boot-recovery/)
  assert.match(monitor,/WebStartupProbePolicy\.onResult\(/)
  assert.match(monitor,/WebStartupProbePolicy\.PROBE_TIMEOUT_MS/)
  assert.doesNotMatch(monitor,/postDelayed\(unresponsive, 2500\)/,'单次 2.5s 超时直弹的旧形状不得回来')
  assert.match(monitor,/bridge\.setServerAssetPath\(Bridge\.DEFAULT_WEB_ASSET_DIR\)/)
  assert.match(monitor,/start\(true\)/,'重载内置界面显式 force 重新布防')
  assert.match(monitor,/hasWindowFocus\(\)/,'probe/show 前台门查窗口焦点')
  assert.match(monitor,/Lifecycle\.State\.RESUMED/,'probe/show 前台门查 RESUMED')
  assert.match(monitor,/NativeRecoveryDialog\.show\(host,\s*"栖间页面未加载"/)
  assert.doesNotMatch(monitor,/AlertDialog/,'未加载框不得是裸 AlertDialog 白框')
  assert.doesNotMatch(monitor,/clearCache|clearStorage|deleteDatabase|\.clear\(/)
  assert.doesNotMatch(monitor+policy,/getSharedPreferences|aihome\.renderer/,'看门狗不写偏好、不碰回收计数落盘')
  const windowMs=Number(policy.match(/WINDOW_MS = ([\d_]+)L/)[1].replaceAll('_',''))
  assert.ok(windowMs>=30_000&&windowMs<=45_000,'未证明加载探活窗 30-45s 量级，实际 '+windowMs)
  assert.match(activity,/onResume\(\)[\s\S]*?webStartupRecovery\.start\(/)
  assert.match(activity,/onPause\(\)[\s\S]*?webStartupRecovery\.pause\(\)/,'onPause 停表与 onStop 对称')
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
  assert.match(activity,/NativeRecoveryDialog\.show\(this,\s*"栖间页面需要重开"[\s\S]*?"重新打开", \(\) -> \{ clearRendererDeaths\(\); persistReclaimState\(new long\[0\], System\.currentTimeMillis\(\)\); recreate\(\); \},\s*false,/,'主题恢复框不可取消，手动重开清崩溃计数与回收连击并落盘')
  assert.doesNotMatch(activity,/AlertDialog/,'渲染恢复框不得是裸 AlertDialog 白框')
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

test('悬浮窗失焦时暂停探活，恢复焦点时重开计时并作废旧回执',()=>{
  const activity=source('MainActivity')
  const focus=activity.slice(activity.indexOf('public void onWindowFocusChanged'),activity.indexOf('public void onPause()'))
  assert.match(focus,/if \(!hasFocus\) \{ stopWatchdog\(\); return; \}/)
  assert.match(focus,/if \(rendererGone\) scheduleRendererRecovery\(\);\s*else \{ startWatchdog\(\); injectSafeArea\(\); \}/)
  assert.match(activity,/isRecoveryForeground\(\) \{[\s\S]*?hasWindowFocus\(\)[\s\S]*?Lifecycle\.State\.RESUMED/)
  const watchdog=activity.slice(activity.indexOf('private void startWatchdog()'),activity.indexOf('private void onPageFrozen'))
  assert.match(watchdog,/watchdogLastPongAt = watchdogLastTickAt = SystemClock\.elapsedRealtime\(\)/)
  assert.match(watchdog,/RendererRecoveryPolicy\.watchdogAction\(/)
  assert.match(watchdog,/WatchdogAction\.RESET_PROBE/)
  assert.match(watchdog,/epoch == watchdogEpoch && isRecoveryForeground\(\)/)
  assert.match(activity,/if \(!isRecoveryForeground\(\)\) \{ stopWatchdog\(\); return; \}/)
})

test('原生 IME inset 每帧合并最新值而非重放旧尺寸',()=>{
  const activity=source('MainActivity')
  const inset=activity.slice(activity.indexOf('private void injectSafeArea()'),activity.indexOf('private void setDarkBarIcons'))
  assert.match(inset,/safeAreaDispatchQueued/)
  assert.match(inset,/postOnAnimation\(/)
  assert.match(inset,/getPropertyValue\(k\)!==v/)
  assert.ok(inset.indexOf('postOnAnimation')<inset.indexOf('String js'),'IME 值须在合并派发时读取')
})
