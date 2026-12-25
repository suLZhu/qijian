import test from 'node:test'
import assert from 'node:assert/strict'
import {findOldChatHook,recurringTopicHooks,chooseChatLookupQuery} from '../src/oldChatHooks.mjs'
const dec='2026-12-11T02:00:00+08:00',march=Date.parse('2027-03-09T14:00:00+08:00')
const msg=(id,content,extra={})=>({id,content,at:dec,role:'user',...extra})
const query='我今天又看到别人搞小手机了'
test('三个月后普通闲聊在本机找到带日期的旧原话，不把想做当做过',async()=>{
  const old=[{id:'old',messages:[msg('1','我也想搞小手机挣钱，哈哈')]}]
  assert.ok(recurringTopicHooks(query).includes('小手机'))
  const ctx=await findOldChatHook(old,query,[],{sessionId:'new',now:march})
  assert.match(ctx,/想搞小手机挣钱/)
  assert.match(ctx,/当地日期":"2026-12-11/)
  assert.match(ctx,/2026-12-10T18:00:00\.000Z/)
  assert.match(ctx,/不等于做过/)
  assert.equal(await findOldChatHook(old,'这个挺可爱',[],{now:march}),'')
  assert.equal(await findOldChatHook(old,query,[],{sessionId:'old',now:march}),'')
})
test('保护私密、撤回、助手推演及 core 已撤回锚点的原话',async()=>{
 const no=[{id:'old',messages:[
   msg('a','我也想搞小手机挣钱',{privacyLevel:'L3_intimate'}),
   msg('b','我想做小手机挣钱',{role:'assistant'}),
   msg('c','我想做小手机挣钱',{nonFactual:true}),
   msg('d','我想做小手机，密码存在这里'),
   msg('e','我想搞小手机挣大钱'),
   msg('f','我想搞小手机养花'),
 ]},{id:'priv',privacyLevel:'L3_intimate',messages:[msg('g','我想做小手机挣钱')]}]
 const core={records:[
  {id:'r-e',state:'retracted',anchor:{conversationId:'old',messageId:'e'},text:'我想搞小手机挣大钱'},
  {id:'r-f',state:'retracted',anchor:{conversationId:'old',messageId:'f'},text:'我想搞小手机养花'},
 ],tombstones:[]}
 assert.equal(await findOldChatHook(no,query,core,{now:march}),'')
 const noCore=await findOldChatHook(no,query,null,{now:march});assert.match(noCore,/养花/);assert.doesNotMatch(noCore,/密码|L3|挣钱/)
})


test('自然复述和短追问继承本窗话题，换话题不复用；明确只留此窗的不出窗',async()=>{
 const ask='就是我以前和你说过的小手机，网络上玩AIRP的'
 assert.ok(recurringTopicHooks(ask).includes('小手机'))
 assert.equal(chooseChatLookupQuery('你再搜一搜',[{role:'user',content:'纸风车展签写的哪四个字？'}]),'纸风车展签写的哪四个字?')
 assert.equal(chooseChatLookupQuery('好像我们在别的窗口聊过，要不你查一查',[{role:'user',content:'纸风车展签写的哪四个字？'}]),'纸风车展签写的哪四个字?')
 assert.equal(chooseChatLookupQuery('在别的窗口说过，你再查一下',[{role:'user',content:'今天吃饭了吗'}]),'')
 assert.equal(chooseChatLookupQuery('你再搜一搜',[{role:'user',content:ask},{role:'user',content:'今天吃饭了吗'}]),'')
 const original=[{id:'asked-before',messages:[msg('asked','纸风车展签写的哪四个字？',{at:'2027-03-08T02:00:00+08:00'})]},{id:'old',messages:[msg('1','纸风车展签写的是鹤踏流云。')]},{id:'private',messages:[
  msg('2','纸风车展签写的是别的词，不要把这句带到其他窗口。')
 ]}]
 const found=await findOldChatHook(original,'纸风车展签写的哪四个字？',[],{sessionId:'new',now:march})
 assert.match(found,/鹤踏流云/)
 assert.doesNotMatch(found,/别的词/)
 assert.equal(await findOldChatHook(original.slice(2),'纸风车展签写的哪四个字？',[],{sessionId:'new',now:march}),'')
})

test('跨窗钩子排除明确冷却的来源 ID，不排无关 ID；指定最近日期不回退到几月前',async()=>{
 const old=[{id:'old',messages:[
   msg('cool','我也想搞小手机挣钱，哈哈'),
   msg('other','我也想搞小手机做笔记'),
 ]}]
 const opts={sessionId:'new',now:march,timeZone:'Asia/Shanghai'}
 assert.match(await findOldChatHook(old,query,[],{...opts,excludeIds:new Set(['cool'])}),/做笔记/)
 assert.match(await findOldChatHook(old,query,[],{...opts,excludeIds:new Set(['other'])}),/挣钱/)
 assert.equal(await findOldChatHook(old,'前些天说的小手机呢',[],opts),'')
})
