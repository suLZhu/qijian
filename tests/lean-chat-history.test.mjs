import {test} from 'node:test'
import assert from 'node:assert/strict'
import {asksForOlderChat, leanHistoryStart, clipLeanHistoryContent} from '../src/contextCompression.mjs'
import {normalizeChatDisplay} from '../src/chatDisplayPrefs.mjs'

test('lean history selects a contiguous recent suffix, never removes archived rows',()=>{
  const history=Array.from({length:14000},(_,i)=>({role:i%2?'assistant':'user',content:'内容'+i}))
  const start=leanHistoryStart(history)
  // 201 分块滞后：起点向下取整到 8 的倍数，连着约 4 轮不动以便前缀缓存命中
  assert.equal(start,13984)
  assert.equal(history[start].content,'内容13984')
  assert.equal(history[0].content,'内容0')
  assert.equal(history.length,14000)
  assert.equal(leanHistoryStart([]),0)
})

test('huge history entries obey a total budget; truncation preserves images, ends and the original record',()=>{
  const long='上半段'+('文'.repeat(9000))+'结尾线索'
  const history=Array.from({length:12},()=>({role:'assistant',content:long}))
  assert.equal(leanHistoryStart(history),8) // 分块滞后：多带 1 条，字数仍在预算 1.5 倍内
  const img={type:'image_url',image_url:{url:'data:image/png;base64,ABCD'}}
  const existing=[{type:'text',text:long},img,{type:'text',text:'after'}]
  const rendered=clipLeanHistoryContent(existing)
  assert.deepEqual(rendered[1],img)
  assert.equal(rendered[0].text.length,2000)
  assert.match(rendered[0].text,/^上半段.*结尾线索$/s)
  assert.match(rendered[0].text,/原文仍保留/)
  assert.equal(existing[0].text,long)
  assert.equal(clipLeanHistoryContent('没事啦'),'没事啦')
})

test('long-message window: chunk lag cannot inflate lean volume past one extra long message',()=>{
  // 复刻浏览器场景夹具形态：420 条约 683 字的长消息。旧 1.5 倍放宽
  // 分块多带 5 条，轻量体积达标准 82.5%（25428/30818）；收紧后
  // 窗口回到预算内的 7 条，召回靠历史索引/旧原文召回补，不靠多带。
  const body='旧记录。'+'很长的一段日常聊天，'.repeat(75)
  const history=Array.from({length:420},(_,i)=>({role:i%2?'assistant':'user',content:body}))
  const start=leanHistoryStart(history)
  assert.equal(history.length-start,7)
  const chars=history.slice(start).reduce((sum,m)=>sum+m.content.length,0)
  assert.ok(chars<=6000,'窗口字数应在预算内，实际 '+chars)
  // 短消息仍分块滞后保前缀缓存（起点取整到 8 的倍数）。
  const short=Array.from({length:420},(_,i)=>({role:'user',content:'短句'+i}))
  assert.equal(leanHistoryStart(short)%8,0)
})

test('explicit questions about older chats reopen search without turning ordinary greetings into searches',()=>{
  assert(asksForOlderChat('你还记得我们在灯塔那次吗？'))
  assert(asksForOlderChat('帮我查聊天记录里的那句话'))
  assert(!asksForOlderChat('今天不想出门，早点吃饭'))
  assert.equal(normalizeChatDisplay({}).historyMode,'lean')
  assert.equal(normalizeChatDisplay({historyMode:'standard'}).historyMode,'standard')
})

// 233 CI assemble 重触发（Maven 429）
