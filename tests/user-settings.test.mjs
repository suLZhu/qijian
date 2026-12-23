import test from 'node:test'
import assert from 'node:assert/strict'
import { USER_SETTINGS_KEY, blankUserSettings, normalizeUserSettings, buildUserContext } from '../src/userSettings.mjs'

const PEOPLE = ['assistant-yanweixi', 'assistant-yanshuo']

test('用户设置：按助手归一化、非法数据补空、字段限长', () => {
  assert.equal(USER_SETTINGS_KEY, 'ai-home.userSettings')
  const out = normalizeUserSettings({
    'assistant-yanweixi': { callName: '  小顺  ', userName: 42, preferences: 'x'.repeat(900), junk: 'ignored' },
    'assistant-yanshuo': null,
    'unknown-id': { callName: '不该出现' },
  }, PEOPLE)
  assert.deepEqual(Object.keys(out), PEOPLE)
  assert.equal(out[PEOPLE[0]].callName, '小顺')
  assert.equal(out[PEOPLE[0]].userName, '42')
  assert.equal(out[PEOPLE[0]].preferences.length, 600)
  assert.deepEqual(out[PEOPLE[1]], blankUserSettings())
  assert.deepEqual(normalizeUserSettings(null, PEOPLE)[PEOPLE[0]], blankUserSettings())
})

test('用户设置：提示词只收录填过的字段，称呼优先级最高', () => {
  assert.equal(buildUserContext(blankUserSettings()), '')
  const text = buildUserContext({
    callName: '小顺', userName: '李小顺', identity: '船厂安环部',
    relationship: '搭档', preferences: '回复简短', notes: '别用客套话',
  }, { roomName: '用户' })
  assert.ok(text.startsWith('【用户设定（请始终遵守）】'))
  assert.ok(text.includes('请始终称呼用户为「小顺」'))
  assert.ok(text.includes('用户的名字是「李小顺」'))
  assert.ok(text.includes('船厂安环部') && text.includes('搭档'))
  assert.ok(text.includes('回复简短') && text.includes('别用客套话'))
  assert.ok(!text.includes('用户在应用里给自己起的名字'))
})

test('用户设置：我的头像按助手各存一份，只收图片 dataURL 且不进提示词', () => {
  const img = 'data:image/jpeg;base64,AAAA'
  const out = normalizeUserSettings({
    [PEOPLE[0]]: { avatar: img, callName: '小顺' },
    [PEOPLE[1]]: { avatar: 'javascript:alert(1)' },
  }, PEOPLE)
  assert.equal(out[PEOPLE[0]].avatar, img)
  assert.equal(out[PEOPLE[1]].avatar, '')
  assert.ok(!buildUserContext(out[PEOPLE[0]]).includes('data:image'))
  assert.equal(blankUserSettings().avatar, '')
})

test('用户设置：没填名字时才用应用昵称，且忽略默认「用户」', () => {
  assert.equal(buildUserContext({ callName: '' }, { roomName: '用户' }), '')
  assert.ok(buildUserContext({ identity: '安环部' }, { roomName: '阿顺' }).includes('阿顺'))
})


test('助手只填写自己的空称呼，不覆盖已有称呼或另一助手',async()=>{
 const {chooseAssistantCallName}=await import('../src/userSettings.mjs')
 const start={a:{...blankUserSettings()},b:{...blankUserSettings(),callName:'小顾'}}
 const result=chooseAssistantCallName(start,'a','  小懒  ')
 assert.equal(result.settings.a.callName,'小懒');assert.equal(result.settings.b.callName,'小顾')
 assert.equal(chooseAssistantCallName(result.settings,'a','其他').saved,false)
 assert.throws(()=>chooseAssistantCallName(start,'a','坏\n内容'))
})

test('助手语音 ID：按助手独立保存，清空只恢复该助手的全局音色', async()=>{
 const {readAssistantVoiceId,writeAssistantVoiceId}=await import('../src/assistantVoice.mjs')
 const values=new Map()
 const store={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}
 const [first,second]=PEOPLE
 assert.equal(readAssistantVoiceId(first,store),'')
 writeAssistantVoiceId(first,'  Speaker-A/custom.zh  ',store)
 writeAssistantVoiceId(second,'Speaker-B',store)
 assert.equal(readAssistantVoiceId(first,store),'Speaker-A/custom.zh')
 assert.equal(readAssistantVoiceId(second,store),'Speaker-B')
 writeAssistantVoiceId(first,'   ',store)
 assert.equal(readAssistantVoiceId(first,store),'')
 assert.equal(readAssistantVoiceId(second,store),'Speaker-B')
 assert.equal(values.size,1)
 assert.equal(values.has(USER_SETTINGS_KEY),false)
})

test('助手语音 ID：存储不可读时仍回退全局，存储失败不能冒充保存成功',async()=>{
 const {readAssistantVoiceId,writeAssistantVoiceId}=await import('../src/assistantVoice.mjs')
 const unreadable={getItem(){throw Error('storage disabled')}}
 const readonly={getItem(){return null},setItem(){throw Error('storage readonly')}}
 assert.equal(readAssistantVoiceId(PEOPLE[0],unreadable),'')
 assert.throws(()=>writeAssistantVoiceId(PEOPLE[0],'Voice-A',readonly),/storage readonly/)
})
