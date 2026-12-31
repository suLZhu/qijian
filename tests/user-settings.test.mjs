import test from 'node:test'
import assert from 'node:assert/strict'
import { USER_SETTINGS_KEY, blankUserSettings, normalizeUserSettings } from '../src/userSettings.mjs'
const PEOPLE = ['assistant-yanweixi', 'assistant-yanshuo']
test('userSettings 冻结为头像兼容层：身份字段一律剥除', () => {
  assert.equal(USER_SETTINGS_KEY, 'ai-home.userSettings')
  const avatar = 'data:image/png;base64,' + 'A'.repeat(100)
  const out = normalizeUserSettings({
    'assistant-yanweixi': { callName: '小顺', userName: '李小顺', pronoun: '他', avatar, junk: 'ignored' },
    'assistant-yanshuo': null,
    'unknown-id': { avatar },
  }, PEOPLE)
  assert.deepEqual(Object.keys(out), PEOPLE)
  assert.deepEqual(out[PEOPLE[0]], { avatar })
  assert.deepEqual(out[PEOPLE[1]], blankUserSettings())
  assert.deepEqual(normalizeUserSettings(null, PEOPLE)[PEOPLE[0]], blankUserSettings())
  assert.equal(normalizeUserSettings({ 'assistant-yanweixi': { avatar: 'https://x/y.png' } }, PEOPLE)[PEOPLE[0]].avatar, '')
})
