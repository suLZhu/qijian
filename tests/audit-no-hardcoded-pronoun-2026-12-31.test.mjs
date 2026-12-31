// 硬编码「他」指顾惟整批改「用户」：顾惟已定不要身份代词、
// 不设定这个东西，身份卡代词空着不是缺陷。模型面（系统提示/
// 工具描述/群聊/capabilities/自主提示）不再硬编码他指用户；
// 助手自己的代词、其他/他人/他们等正常文本不误伤。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildCapabilities } from '../src/capabilities.mjs'
import { OWN_TIME_PERMISSION, LIFE_WORKFLOW_PERMISSION } from '../src/autonomyLife.mjs'
import { TAGLET_CARD_PROMPT } from '../src/tagletCards.mjs'
import { blankIdentityCard, identityContext } from '../src/memoryCore.mjs'
import { homeToolSchemas } from '../src/homeLife.mjs'
import { circleIdentityContext } from '../src/circleIdentity.mjs'

const standaloneTa = text => String(text)
  .replace(/其他|他人|他们|他俩/g, '')
  .includes('他')

test('capabilities 全文无硬编码他指用户', () => {
  const cap = buildCapabilities({ toolNames: ['web_search', 'fridge_notes'] })
  const all = [cap.intro, cap.mcpNote,
    ...cap.categories.flatMap(row => [row.what, row.tryIt])].join('\n')
  assert.equal(standaloneTa(all), false, all.match(/.{0,20}他.{0,20}/)?.[0])
  assert.match(all, /用户/)
})

test('自主/工作流/卡片/速查提示无硬编码他指用户', () => {
  for (const [name, text] of [
    ['OWN_TIME_PERMISSION', OWN_TIME_PERMISSION],
    ['LIFE_WORKFLOW_PERMISSION', LIFE_WORKFLOW_PERMISSION],
    ['TAGLET_CARD_PROMPT', TAGLET_CARD_PROMPT],
    ['GUIDE_BRIEF', readFileSync('src/guide.mjs', 'utf8')],
  ]) assert.equal(standaloneTa(text), false, name + ': ' + text.match(/.{0,20}他.{0,20}/)?.[0])
})

test('工具描述（冰箱贴/邮局/收藏柜）无硬编码他指用户', () => {
  const all = JSON.stringify(homeToolSchemas())
  assert.equal(standaloneTa(all), false, all.match(/.{0,20}他.{0,20}/)?.[0])
})

test('身份卡代词空着：明说用人名或用户、不猜他/她，不当缺陷', () => {
  const text = identityContext(blankIdentityCard())
  assert.match(text, /用户代词未确认：提及用户用人名或「用户」，不要用他\/她猜/)
})

test('群聊身份提示：他只指另一位助手，不指用户', () => {
  const text = circleIdentityContext(
    { id: 'a1', name: '晏未晞' },
    [{ id: 'a1', name: '晏未晞' }, { id: 'a2', name: '言朔' }])
  assert.match(text, /speaker 为「用户」的是用户说的话/)
  assert.doesNotMatch(text, /把用户的话当成|不要把他的话当成用户或你自己的。.*用户说/)
})

test('App 模型面抽查：系统提示与工具描述已改用户', () => {
  const app = readFileSync('src/App.tsx', 'utf8')
  for (const phrase of ['只有用户明确设为禁止的工具', '能看用户的账号信息',
    '用户连发了', '给用户打来电', '用户暂停的不能自己恢复', '回来跟用户说']) {
    assert.ok(app.includes(phrase), phrase)
  }
  for (const phrase of ['只有他明确设为禁止', '他连发了', '给他打来电', '回来跟他说']) {
    assert.ok(!app.includes(phrase), phrase)
  }
})
