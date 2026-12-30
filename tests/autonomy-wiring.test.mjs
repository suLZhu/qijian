import test from 'node:test'
import assert from 'node:assert/strict'
import { peekCheckpoint, ackCheckpoint, failCheckpoint, sentinelEvent, readLife, ideaDue, recordProactiveSent, setAlarmPaused, LIFE_STORAGE_PREFIX } from '../src/autonomyLife.mjs'
import { circleMentionFollowUps } from '../src/circleReplyModes.mjs'
import { subscriptionNeedsRefresh, refreshSubscriptionToken } from '../src/subscriptionRefresh.mjs'
import { saveThemePacks } from '../src/themePack.mjs'
import { readFileSync } from 'node:fs'

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) } }

test('闹钟检查点失败不丢失，成功才确认', () => {
  const s = mem(), now = 1_000_000
  s.setItem(LIFE_STORAGE_PREFIX+'a', JSON.stringify({ ...readLife('a', s), checkpoint: { goal: '查岗', state: '', stopCondition: '', wakeAt: now + 60_000, reason: '查岗', setAt: now, pausedMs: 0, failures: 0 } }))
  const due = peekCheckpoint('a', now + 61_000, s)
  assert.ok(due)
  const retried = failCheckpoint('a', due, now + 61_000, s)
  assert.ok(retried.wakeAt > now + 61_000)
  assert.equal(ackCheckpoint('a', retried, s), true)
  assert.equal(peekCheckpoint('a', now + 999_000, s), null)
})

test('别查只管当晚，隔天晚安复位；息屏确认睡了；早安', () => {
  const s = mem(), t0 = 1_000_000
  sentinelEvent('a', { type: 'stop' }, t0, s)
  assert.equal(sentinelEvent('a', { type: 'goodnight' }, t0 + 3600_000, s).life.sentinel.state, 'daily')
  const next = sentinelEvent('a', { type: 'goodnight' }, t0 + 13 * 3600_000, s)
  assert.equal(next.life.sentinel.state, 'watching')
  assert.equal(sentinelEvent('a', { type: 'screen-off-no-use' }, t0 + 14 * 3600_000, s).action, 'unlock-goodnight')
  assert.equal(sentinelEvent('a', { type: 'morning' }, t0 + 22 * 3600_000, s).action, 'morning')
})

test('新想法：1 小时没找就到期，防刷屏暂停时不到期', () => {
  const s = mem(), now = 100 * 3600_000
  assert.equal(ideaDue('a', now - 59 * 60_000, now, s).due, false)
  assert.equal(ideaDue('a', now - 3600_000, now, s).due, true)
  assert.equal(ideaDue('a', now - 2 * 3600_000, now, s).due, true)
  // 连发未回暂停期间不刷屏
  const paused = mem()
  for (let i = 0; i < 5; i++) recordProactiveSent('a', now, paused)
  assert.equal(ideaDue('a', now - 2 * 3600_000, now, paused).due, false)
})

test('群聊 @对方触发接话且防循环', () => {
  const members = [{ id: 'yanweixi', name: '晏未晞' }, { id: 'yanshuo', name: '言朔' }]
  assert.deepEqual(circleMentionFollowUps(members, 'yanweixi', '@言朔 你说呢', new Set(['yanweixi'])).map(m => m.id), ['yanshuo'])
  assert.deepEqual(circleMentionFollowUps(members, 'yanshuo', '@晏未晞 嗯', new Set(['yanweixi', 'yanshuo'])), [])
})

test('订阅令牌续期判断与刷新', async () => {
  const account = { id: '1', channelId: 'gpt', loggedIn: true, refreshToken: 'r', tokenExpiresAt: new Date(0).toISOString() }
  assert.equal(subscriptionNeedsRefresh(account), true)
  const out = await refreshSubscriptionToken(account, async () => ({ access_token: 't2', refresh_token: 'r2', expires_in: 3600 }))
  assert.equal(out.token, 't2'); assert.equal(out.refreshToken, 'r2')
})

test('主题包存不下抛错不假成功', () => {
  const bad = { getItem: () => null, setItem: () => { throw Error('quota') }, removeItem: () => {} }
  assert.throws(() => saveThemePacks([{ id: 'x', name: 'x', tokens: { accent: '#fff' } }], bad), /存不下|校验/)
})

test('后台底座原生件齐全', () => {
  const manifest = readFileSync(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8')
  for (const k of ['SCHEDULE_EXACT_ALARM', 'RECEIVE_BOOT_COMPLETED', 'AutonomyWakeService', 'AutonomyWakeReceiver'])
    assert.ok(manifest.includes(k), k)
  const store = readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeStore.java', import.meta.url), 'utf8')
  assert.ok(store.includes('setExactAndAllowWhileIdle'))
})

test('哨兵到期推进不反复唤醒；面板暂停哨兵真停、恢复继续', () => {
  const s = mem(), t0 = 2_000_000
  sentinelEvent('a', { type: 'goodnight' }, t0, s)
  const dueAt = readLife('a', s).sentinel.nextCheckAt
  sentinelEvent('a', { type: 'check-due' }, dueAt + 1000, s)
  assert.ok(readLife('a', s).sentinel.nextCheckAt > dueAt + 1000)
  assert.equal(setAlarmPaused('a', 'sentinel', 'sentinel', true, dueAt + 2000, s), true)
  assert.equal(readLife('a', s).sentinel.state, 'daily')
  assert.equal(readLife('a', s).sentinel.nextCheckAt, 0)
  assert.equal(setAlarmPaused('a', 'sentinel', 'sentinel', false, dueAt + 3000, s), true)
  assert.equal(readLife('a', s).sentinel.state, 'watching')
})

test('锁屏唤醒兜底：FGS 被拒不崩、进程已死通知留驻、过期 nextAt 清除', () => {
  const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
  const receiver = read('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeReceiver.java')
  assert.ok(receiver.includes('catch (RuntimeException'), '接收器须兜住 FGS 启动拒绝')
  assert.ok(receiver.includes('postFallbackNotification'), '被拒后留可点开通知')
  const service = read('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeService.java')
  assert.ok(service.includes('STOP_FOREGROUND_DETACH'), '轻推不到 JS 时通知留驻不消失')
  assert.ok(service.includes('removeCallbacks(stopTask)'), '重复唤醒顺延同一次停机')
  const store = read('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeStore.java')
  assert.ok(store.includes('remove("nextAt")'), '无未来条目清过期 nextAt')
})

test('后台唤醒不抢屏：页面在只轻推 JS；被杀且保活开才无头拉起立刻退后台', () => {
  const service = readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeService.java', import.meta.url), 'utf8')
  assert.ok(!/startActivity\(open\)/.test(service), '唤醒服务不得 startActivity 拉前台')
  assert.ok(service.includes('beginAutonomyWake'))
  // 无头拉起双闸：页面不在 + 保活两道闸都开；拉起带 headless 标记
  assert.ok(service.includes('!pagePresent && KeepAliveStore.desired(this)'))
  assert.ok(service.includes('autonomyWakeHeadless'))
  const main = readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/MainActivity.java', import.meta.url), 'utf8')
  assert.ok(main.includes('moveTaskToBack(true)'), '无头拉起立刻退后台不抢屏')
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.ok(app.includes('qijian-autonomy-wake'))
  assert.ok(app.includes('backgroundLifeWakeRef'))
})
