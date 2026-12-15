import test from 'node:test'
import assert from 'node:assert/strict'
import {circleConversationFor,conversationsWithCircle} from '../src/circleHistory.mjs'
import {createHistoryIndex,historyPreflight} from '../src/historyIndex.mjs'
import {circleMemoryContext} from '../src/circleMemory.mjs'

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
test('私聊隐私不泄漏群聊：群聊记忆上下文排除私密与他人记录',()=>{
 const records=[
  {assistantId:'yan',person:'yan',scope:'private',lifecycle:'active',title:'冰灯',keywords:'冰灯',summary:'普通约定：周六江边冰灯',content:'普通约定：周六江边冰灯',currentState:{summary:'普通约定：周六江边冰灯'}},
  {assistantId:'yan',person:'yan',scope:'private',lifecycle:'active',title:'冰灯',keywords:'冰灯',privacyLevel:'L3_intimate',summary:'私密标记冰灯',content:'私密标记冰灯',currentState:{summary:'私密标记冰灯'}},
  {assistantId:'shuo',person:'shuo',scope:'private',lifecycle:'active',title:'冰灯',keywords:'冰灯',summary:'他人标记冰灯',content:'他人标记冰灯',currentState:{summary:'他人标记冰灯'}},
 ]
 const ctx=circleMemoryContext(records,'yan','冰灯')
 assert.match(ctx,/普通约定/)
 assert.doesNotMatch(ctx,/私密标记|他人标记/)
})
