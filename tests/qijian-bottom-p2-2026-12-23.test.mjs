import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {nextInboxPollDelay} from '../src/inboxPoll.mjs'
import {localDayKey,dayKeyInTimeZone} from '../src/timeContext.mjs'
import {configuredTimeZone} from '../src/chatInjectionPrefs.mjs'

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')

test('收件箱轮询退避：失败指数退避封顶，成功回基础间隔',()=>{
  assert.equal(nextInboxPollDelay(0),12000)
  assert.equal(nextInboxPollDelay(1),24000)
  assert.equal(nextInboxPollDelay(3),96000)
  assert.equal(nextInboxPollDelay(99),120000)
  const app=read('src/App.tsx')
  assert.match(app,/nextInboxPollDelay\(failures\)/)
  assert.doesNotMatch(app,/setInterval\(poll,12000\)/)
})

test('日期口径：本地日不走 UTC 切片，配置时区单独算',()=>{
  // 上海凌晨 1 点 = UTC 前一天 17 点，本地日应是上海的今天
  const at=Date.parse('2026-12-23T01:00:00+08:00')
  assert.equal(dayKeyInTimeZone(at,'Asia/Shanghai'),'2026-12-23')
  assert.equal(dayKeyInTimeZone(at,'UTC'),'2026-12-22')
  assert.match(localDayKey(at),/^\d{4}-\d{2}-\d{2}$/)
  assert.equal(localDayKey('not-a-date'),'')
  for(const path of ['src/albumStore.mjs','src/privateAlbum.mjs','src/StudyRoom.tsx','src/PhotoAlbum.tsx','src/ToolDashboard.tsx','src/AppLayout.tsx','src/CompanionCircle.tsx'])
    assert.doesNotMatch(read(path),/\.slice\(0, ?10\)/,path)
})

test('面板闸门时区与 App 同口径（全局+助手注入时区）',()=>{
  const store={data:{'ai-home.timeZone':JSON.stringify('America/New_York'),
    'ai-home.chatInjectionByAssistant':JSON.stringify({'assistant-yanweixi':{timeZone:'Asia/Tokyo'}})},
    getItem(k){return this.data[k]??null}}
  assert.equal(configuredTimeZone('assistant-yanweixi',store),'Asia/Tokyo')
  assert.equal(configuredTimeZone('assistant-yanshuo',store),'America/New_York')
  assert.match(read('src/PulseControls.tsx'),/autonomyGateState\(pulse,\{timeZone:configuredTimeZone\(person\)\}\)/)
  assert.match(read('src/WorkflowPanel.tsx'),/autonomyGate\(person\.id,\{timeZone:configuredTimeZone\(person\.id\)\}\)/)
})

test('查岗接线：status 白名单、群聊锁工具、投递复检、相册 assetId 白名单',()=>{
  const app=read('src/App.tsx')
  assert.match(app,/const appLockStatusTool=/)
  assert.match(app,/!appLockStatusTool&&!weatherTool/)
  assert.match(app,/circleLockTools/)
  assert.match(app,/投递前自主生活闸门已关闭/)
  assert.match(app,/messagesAllowed/)
  assert.match(app,/allowedAssetIds\.includes\(query\.assetId\)/)
  assert.match(app,/claimCrossUnlockGroupLine/)
  assert.match(app,/name:'get_weather'/)
})

test('原生查岗：互动开关、精确 ID、双人名单、审计单账',()=>{
  const activity=read('android/app/src/main/java/com/sulzhu/aihome/AppLockActivity.java')
  assert.match(activity,/playEnabled\(this\) && AutonomousAppLock\.remaining/)
  const lock=read('android/app/src/main/java/com/sulzhu/aihome/AutonomousAppLock.java')
  assert.match(lock,/"assistant-yanweixi"\.equals\(owner\)/)
  assert.doesNotMatch(lock,/contains\("yanweixi"\)|contains\("yanshuo"\)/)
  assert.match(lock,/packages\." \+ owner/)
  assert.match(lock,/packagesFor\(c, owner\)\.contains\(pkg\)/)
  assert.doesNotMatch(read('src/autonomousAppLock.mjs'),/recordLockAudit/)
  assert.doesNotMatch(read('src/appLockPlay.mjs'),/LOCK_PLAY_LINES|recordLockAudit/)
})

test('孤儿死代码已删，写死名字只剩注释',()=>{
  for(const path of ['src/SettingsControls.tsx','src/workflowBuiltinTools.mjs','src/workflowBuiltinTools.d.mts'])
    assert.equal(existsSync(new URL('../'+path,import.meta.url)),false,path)
  assert.doesNotMatch(read('src/emotionState.mjs'),/classifyTurnEmotion|buildEmotionRequest/)
  assert.equal(existsSync(new URL('../src/injectionCooldown.mjs',import.meta.url)),false,'injectionCooldown 整删')
  assert.doesNotMatch(read('src/UiControls.tsx'),/UiSwitch|UiTag|UiFilterRow|UiEmpty/)
  for(const path of ['src/StudyRoom.tsx','src/CandyCabinet.tsx','src/studyRoom.mjs','src/capabilities.mjs'])
    assert.doesNotMatch(read(path).split('\n').filter(line=>!line.trim().startsWith('//')).join('\n'),/顾惟/,path)
})
