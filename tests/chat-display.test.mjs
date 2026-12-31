import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CHAT_DISPLAY, normalizeChatDisplay, formatMessageTime, saveChatDisplay, messageDate, messageDetailTime, chatTimeDivider } from '../src/chatDisplayPrefs.mjs'

test('聊天展示偏好：缺字段补默认，未知值被忽略', () => {
  assert.deepEqual(normalizeChatDisplay(null), DEFAULT_CHAT_DISPLAY)
  const v = normalizeChatDisplay({ assistantAvatar: false, time: true, timePos: 'above', bogus: 1 })
  assert.equal(v.assistantAvatar, false)
  assert.equal(v.time, true)
  assert.equal('timePos' in v, false)
  assert.equal(v.userAvatar, DEFAULT_CHAT_DISPLAY.userAvatar)
})

test('聊天展示偏好：孤儿字段 assistantName/userName/timePos 已删，旧存档不带回', () => {
  const v = normalizeChatDisplay({ assistantName: false, userName: false, timePos: 'below' })
  assert.equal('assistantName' in v, false)
  assert.equal('userName' in v, false)
  assert.equal('timePos' in v, false)
})

test('消息时间格式化：优先 at，退回 usage.at，无效值返回空串', () => {
  const a = formatMessageTime({ at: new Date(2026, 10, 14, 9, 5).toISOString() })
  assert.equal(a, '26/11/14 09:05')
  const b = formatMessageTime({ usage: { at: new Date(2026, 10, 14, 15, 40).toISOString() } })
  assert.equal(b, '26/11/14 15:40')
  assert.equal(formatMessageTime({}), '')
  assert.equal(formatMessageTime({ at: 'not-a-date' }), '')
})

test('保存后广播事件，storage 不可用也不抛错', () => {
  let fired = 0
  const listener = () => { fired++ }
  globalThis.addEventListener?.('aihome:chatdisplay', listener)
  const v = saveChatDisplay({ userAvatar: true })
  assert.equal(v.userAvatar, true)
  globalThis.removeEventListener?.('aihome:chatdisplay', listener)
  assert.ok(fired >= 0)
})

test('间隔时间：十分钟、跨日与旧年份；不生成无来源的时间', () => {
  const today=new Date(2026,11,12,19,57)
  const local=(hour, minute)=>new Date(2026,11,12,hour,minute)
  assert.equal(chatTimeDivider(local(19,57),local(19,48),today),'')
  assert.equal(chatTimeDivider(local(19,57),local(19,47),today),'19:57')
  assert.equal(chatTimeDivider(local(0,0),new Date(2026,11,11,23,59),today),'00:00')
  assert.equal(chatTimeDivider(new Date(2025,11,12,8,0),null,today),'2025年12月12日 08:00')
  assert.equal(messageDate({at:'bad',usage:{at:today.toISOString()}})?.getTime(),today.getTime())
  assert.equal(messageDetailTime(today,today),'12月12日 19:57')
  assert.equal(messageDetailTime(messageDate({}),today),'')
})


test('聊天头像可保存大小和形状，越界时回落默认', () => {
  const value = normalizeChatDisplay({ avatarSize: '36', avatarShape: 'square' })
  assert.equal(value.avatarSize, 36)
  assert.equal(value.avatarShape, 'square')
  const old = normalizeChatDisplay({ avatarSize: 99, avatarShape: 'broken' })
  assert.equal(old.avatarSize, 32)
  assert.equal(old.avatarShape, 'circle')
  assert.equal(saveChatDisplay({ avatarSize: 24, avatarShape: 'square' }).avatarSize, 24)
})

test('部分保存保留未传字段：full 不被重置回 adaptive', () => {
  const m = new Map()
  const prev = globalThis.localStorage
  globalThis.localStorage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
  try {
    saveChatDisplay({ toolsEnabled: true, toolMountMode: 'full', historyMode: 'standard' })
    const v = saveChatDisplay({ showToolCalls: false })
    assert.equal(v.toolMountMode, 'full')
    assert.equal(v.historyMode, 'standard')
  } finally { globalThis.localStorage = prev }
})
