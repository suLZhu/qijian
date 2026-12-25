import test from 'node:test'
import assert from 'node:assert/strict'
import {circleConversationFor,conversationsWithCircle,conversationsForCircle,labelledPrivateConversations} from '../src/circleHistory.mjs'
import {createHistoryIndex,historyPreflight} from '../src/historyIndex.mjs'
import {blankMemoryState,appendRecord,surfaceRecords} from '../src/memoryCore.mjs'

const rows=[
 {id:'g1',at:'2026-12-01T10:00:00Z',authorId:null,authorName:'顾惟',text:'周六去江边看冰灯，热可可我请'},
 {id:'g2',at:'2026-12-01T10:01:00Z',authorId:'yan',authorName:'晏未晞',text:'好，我带围巾'},
 {id:'g3',at:'2026-12-01T10:02:00Z',authorId:'shuo',authorName:'言朔',text:'我负责订票'},
]
test('群聊进私聊历史索引：双方私聊都能召回群聊约定且分清说话人',()=>{
 const circle=circleConversationFor(rows,'["shuo","yan"]')
 assert.equal(circle.title,'三人群聊')
 const index=createHistoryIndex()
 index.sync([{id:'private-yan',title:'私聊',messages:[{id:'p1',role:'user',at:'2026-12-02T10:00:00Z',content:'今天天气不错'}]},circle])
 const hits=index.search('江边冰灯热可可')
 assert.ok(hits.some(h=>h.sessionId.startsWith('circle:')&&h.content.includes('群聊·顾惟')))
 const pre=historyPreflight(index,'周六江边冰灯怎么安排',[])
 assert.match(pre.context,/冰灯/)
 const ctx=index.readContext(circle.id,'g1',2)
 assert.equal(ctx.length,3)
 assert.match(ctx[2].content,/群聊·言朔/)
})
test('conversationsWithCircle 从本地群聊键读取，删除后同步即移除',()=>{
 const key='ai-home.companionCircle.chat.v1.'+JSON.stringify(['shuo','yan'])
 const storage={getItem:k=>k===key?JSON.stringify(rows):null}
 const merged=conversationsWithCircle([], [{id:'yan'},{id:'shuo'}],storage)
 assert.equal(merged.length,1)
 assert.equal(merged[0].messages.length,3)
 const empty={getItem:()=>JSON.stringify([])}
 assert.equal(conversationsWithCircle([], [{id:'yan'},{id:'shuo'}],empty).length,0)
})
test('私聊群聊相通：群聊侧共享池可召回两位私聊原文且分清出处',()=>{
 const byAssistant={
  yan:[{id:'py',title:'和晏未晞',messages:[
   {id:'py1',role:'user',at:'2026-12-02T10:00:00Z',content:'周六江边冰灯的票我买好了，藏在书里'},
   {id:'py2',role:'assistant',at:'2026-12-02T10:01:00Z',content:'那我带热可可'}]}],
  shuo:[{id:'ps',title:'和言朔',messages:[
   {id:'ps1',role:'user',at:'2026-12-03T10:00:00Z',content:'冰灯那天记得提醒我带相机'}]}],
 }
 const storage={getItem:()=>JSON.stringify(rows)}
 const pool=conversationsForCircle(byAssistant,[{id:'yan',name:'晏未晞'},{id:'shuo',name:'言朔'}],storage)
 const index=createHistoryIndex()
 index.sync(pool,{allow:(conv,msg)=>msg.privacyLevel!=='L3_intimate'})
 const hits=index.search('江边冰灯票书里')
 assert.ok(hits.some(h=>h.content.includes('【私聊·用户对晏未晞】')))
 const hits2=index.search('冰灯相机提醒')
 assert.ok(hits2.some(h=>h.content.includes('【私聊·用户对言朔】')))
 const pre=historyPreflight(index,'周六江边冰灯票在哪',[],{excludeIds:new Set(['g1','g2','g3'])})
 assert.match(pre.context,/私聊·用户对晏未晞/)
 const ctx=index.readContext('py','py1',1)
 assert.match(ctx[1].content,/【私聊·晏未晞】/)
 // 删除私聊消息后重新同步即从共享池移除
 byAssistant.yan[0].messages=byAssistant.yan[0].messages.slice(1)
 index.sync(conversationsForCircle(byAssistant,[{id:'yan',name:'晏未晞'},{id:'shuo',name:'言朔'}],storage))
 assert.equal(index.search('藏在书里').length,0)
})
test('群聊 core 相通：两位成员普通记录可浮现，L3 排除',()=>{
 let yan=blankMemoryState(), shuo=blankMemoryState()
 yan=appendRecord(yan,{text:'普通约定：周六江边冰灯',level:'L1'}).state
 yan=appendRecord(yan,{text:'私密标记冰灯',level:'L3'}).state
 shuo=appendRecord(shuo,{text:'言朔的冰灯约定',level:'L1'}).state
 const later=Date.now()+3*3600000
 const hits=[...surfaceRecords(yan,{query:'冰灯',allowL3:false,at:later}).surfaced,...surfaceRecords(shuo,{query:'冰灯',allowL3:false,at:later}).surfaced]
 const texts=hits.map(h=>h.text).join(' ')
 assert.match(texts,/普通约定/)
 assert.match(texts,/言朔的冰灯/)
 assert.doesNotMatch(texts,/私密标记/)
})

test('私聊标记副本保留原 id、原文与私密字段，销毁校验对得上',()=>{
 const [conv]=labelledPrivateConversations([{id:'c1',title:'窗',messages:[
  {id:'m1',role:'user',at:'2026-12-01T00:00:00Z',content:'原话一句',privacyLevel:'L3_intimate'}]}],{id:'yan',name:'晏未晞'})
 assert.equal(conv.id,'c1')
 assert.equal(conv.messages[0].rawContent,'原话一句')
 assert.equal(conv.messages[0].privacyLevel,'L3_intimate')
 assert.match(conv.messages[0].content,/【私聊·用户对晏未晞】原话一句/)
})
