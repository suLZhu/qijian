// 上下文压缩：只压早段、摘要之后的消息必须全部保留、AI 能检索原文。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {createHistoryIndex} from '../src/historyIndex.mjs'
import { assistantConversationText } from '../src/assistantVoiceDelivery.mjs'
import {
  CONTEXT_LIMITS, planCompaction, buildSummaryPrompt, conversationExcerpt,
  buildSummarySystemMessage, searchMessageList,
} from '../src/contextCompression.mjs'

const messages = (n, role = 'user', text = '一段对话') =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : role, content: text + ' ' + (i + 1), at: new Date(Date.now() - (n - i) * 60000).toISOString(), id: 'm' + i }))

test('短对话不压缩', () => {
  assert.deepEqual(planCompaction(messages(10)), { needed: false, cut: 0 })
})

test('自定义上限：压掉最旧的，分块滞后保留最近 24 条（201 缓存）', () => {
  const plan = planCompaction(messages(40), { maxMessages: 32, keepMessages: 20 })
  assert.equal(plan.needed, true)
  assert.equal(plan.cut, 16) // 分块滞后向下取整到 8 的倍数
})

test('条数没超但字数超预算，也会从最旧的开始压', () => {
  const long = messages(30, 'user', '字'.repeat(2000))
  const plan = planCompaction(long)
  assert.equal(plan.needed, true)
  assert.ok(plan.cut > 0)
  const kept = long.slice(plan.cut)
  assert.ok(kept.reduce((n, m) => n + m.content.length, 0) <= CONTEXT_LIMITS.maxChars)
  assert.ok(kept.length >= 1)
})

test('摘要提示词合并已有摘要与新增旧对话', () => {
  const prompt = buildSummaryPrompt('旧摘要：用户喜欢桂花茶。', messages(3))
  assert.equal(prompt[0].role, 'system')
  assert.match(prompt[0].content, /对话压缩器/)
  assert.match(prompt[1].content, /【已有摘要】/)
  assert.match(prompt[1].content, /用户喜欢桂花茶/)
  assert.match(prompt[1].content, /【新增旧对话】/)
  assert.match(prompt[1].content, /一段对话 3/)
})

test('前情提要消息告诉模型覆盖了多少条、可以回顾原文', () => {
  const text = buildSummarySystemMessage('摘要正文', 12)
  assert.match(text, /更早的 12 条对话未逐条发送/)
  assert.match(text, /摘要正文/)
  assert.match(text, /memory_search/)
})



test('当前聊天窗旧原文召回优先找与本轮相关的细节', () => {
  const old = [
    { role: 'user', content: '周六去桂花茶店，下午三点见。', at: '2026-11-14T10:00:00.000Z' },
    { role: 'assistant', content: '记住了，三点到楼下等你。', at: '2026-11-14T10:01:00.000Z' },
    { role: 'user', content: '客厅的灯以后换成暖色。', at: '2026-11-14T10:02:00.000Z' },
  ]
  const hits = searchMessageList(old, '桂花茶三点那个安排还记得吗', 4)
  assert.ok(hits.length >= 1)
  assert.match(hits[0].content, /桂花茶|三点/)
  assert.ok(!hits.some(hit => /暖色/.test(hit.content) && hit.score >= hits[0].score))
})

test('当前聊天窗召回对空查询不返回内容', () => {
  assert.deepEqual(searchMessageList(messages(10), ''), [])
})

test('现行历史索引检索原始消息并按传入助手范围隔离', () => {
  const conversations = {
    'assistant-yanweixi': [
      { id: 'c1', title: '桂花茶', messages: [
        { id:'u1', role: 'user', content: '周六去桂花茶店吧', at: '2026-11-14T10:00:00.000Z' },
        { id:'a1', role: 'assistant', content: '好呀，三点到楼下等你', at: '2026-11-14T10:01:00.000Z' },
      ] },
      { id: 'c2', title: '新家', messages: [{ id:'u2', role: 'user', content: '客厅的灯换成暖色', at: '2026-11-13T10:00:00.000Z' }] },
    ],
    'assistant-yanshuo': [{ id: 'c3', title: '别的助手', messages: [{ id:'u3', role: 'user', content: '桂花茶只有我知道', at: '2026-11-14T11:00:00.000Z' }] }],
  }
  const index=createHistoryIndex();index.sync(conversations['assistant-yanweixi'])
  const hits=index.search('桂花茶')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].conversationId, 'c1')
  assert.ok(!JSON.stringify(hits).includes('别的助手'))
  assert.equal(index.search('桂花茶',{limit:1}).length, 1)
  assert.deepEqual(index.search(''), [])
})

test('摘录保留早期背景及最近进展，编辑后按现有原文重算', async () => {
  const { conversationExcerpt } = await import('../src/contextCompression.mjs')
  const rows = Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: '原话-' + i + '。' + '长'.repeat(500) }))
  const summary = conversationExcerpt(rows)
  assert.match(summary, /原话-0。/)
  assert.match(summary, /原话-39。/)
  assert.ok(summary.length < 2000)
  rows[0].content = '改过的称呼'
  assert.doesNotMatch(conversationExcerpt(rows), /原话-0。/)
  assert.match(conversationExcerpt(rows), /改过的称呼/)
})

 test('摘录覆盖早期、中段和最近内容，不宣称是完整总结', async () => {
  const { conversationExcerpt } = await import('../src/contextCompression.mjs')
  const rows = Array.from({length:40},(_,i)=>({role:'user',content:'记录编号 '+i}))
  const excerpt=conversationExcerpt(rows)
  assert.match(excerpt,/记录编号 0/); assert.match(excerpt,/记录编号 39/)
  assert.ok([10,19,27].some(i=>excerpt.includes('记录编号 '+i)))
  assert.match(buildSummarySystemMessage(excerpt,40),/部分摘录/)
})
 test('当前聊天召回英文不区分大小写',()=>{
  assert.equal(searchMessageList([{role:'user',content:'My project is called Qijian'}],'qijian')[0]?.content,'My project is called Qijian')
})

test('语音台词作为助手上下文回退，不改可见正文或重复注入', () => {
  const voiceOnly={role:'assistant',content:'',attachments:[
    {type:'audio/wav',voiceTranscript:'今晚在港口见。'},
    {type:'text/plain',voiceTranscript:'不应被当作语音'},
  ]}
  assert.equal(assistantConversationText(voiceOnly),'今晚在港口见。')
  assert.equal(assistantConversationText({...voiceOnly,content:'旧版已有正文'}),'旧版已有正文')
  assert.equal(assistantConversationText({...voiceOnly,role:'user'}),'')
  assert.equal(voiceOnly.content,'')
  assert.match(buildSummaryPrompt('',[voiceOnly])[1].content,/今晚在港口见/)
  assert.match(conversationExcerpt([voiceOnly]),/今晚在港口见/)
  assert.doesNotMatch(conversationExcerpt([voiceOnly]),/不应被当作语音/)
})

test('聊天原文没有时间时不能拿会话更新时间冒充原文日期',()=>{
  const index=createHistoryIndex();index.sync([{id:'c1',updatedAt:'2026-12-06T10:00:00Z',messages:[{id:'m',role:'user',content:'走过花园'}]}]);const hits=index.search('花园')
  assert.equal(hits[0].at,'')
})


test('换一种说法时可以查当前窗口，但聊天工具无法查其他窗口',async()=>{
 const {searchCurrentConversation,asksForOlderChat}=await import('../src/contextCompression.mjs')
 assert.equal(asksForOlderChat('就是我以前和你说过的小手机，网络上玩AIRP的'),true)
 const history=[{role:'user',content:'当前窗口的小手机尺寸',at:'2026-12-11'}]
 const hits=searchCurrentConversation({person:'assistant-one',sessionId:'current',history,query:'小手机'})
 assert.deepEqual(hits.map(h=>[h.conversationId,h.content]),[['current','当前窗口的小手机尺寸']])
 assert.deepEqual(searchCurrentConversation({person:'assistant-one',sessionId:'',history,query:'小手机'}),[])
})


test('本窗检索能理解整句细节问法，不要求逐字匹配问题',async()=>{
 const {searchCurrentConversation,asksForCurrentDetail}=await import('../src/contextCompression.mjs')
 const query='纸风车展签写的哪四个字？'
 const original='纸风车展签写的是鹤踏流云。这个只有我们这个窗口聊过，不写进记忆。'
 assert.equal(asksForCurrentDetail(query),true)
 const hits=searchCurrentConversation({person:'assistant-one',sessionId:'fixture',history:[
  {role:'user',content:original},{role:'assistant',content:'纸风车展签写的是错误结果',nonFactual:true},
 ],query})
 assert.equal(hits[0].content,original)
 assert.deepEqual(searchCurrentConversation({person:'assistant-one',sessionId:'another',history:[],query}),[])
})
