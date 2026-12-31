// 聊天块第二批：群聊对等模拟数据——真流式切块、停止保留、排队
// 落盘恢复、附件上下文、工具轮流式、旧群聊数据兼容。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {readChatStream,createStreamPainter,STREAM_PAINT_MS} from '../src/chatStream.mjs'
import {runCircleToolTurn} from '../src/circleTools.mjs'
import {circleAttachments,circleRowContextText,normalizeCircleAttachment} from '../src/circleAttachments.mjs'
import {loadCircleQueue,saveCircleQueue,enqueueCircleJob,patchCircleJob,removeCircleJob,recoverCircleQueue} from '../src/circleQueue.mjs'
import {circleConversationFor} from '../src/circleHistory.mjs'
import {scopedChatAssetIds} from '../src/backupAssistant.mjs'

const store=()=>{const rows=new Map();return{rows,getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)}}
const sseResponse=(frames,chunkBytes=7)=>{
  const bytes=new TextEncoder().encode(frames.map(f=>'data: '+f+'\n\n').join(''))
  const stream=new ReadableStream({
    start(controller){
      for(let i=0;i<bytes.length;i+=chunkBytes)controller.enqueue(bytes.slice(i,i+chunkBytes))
      controller.close()
    },
  })
  return new Response(stream,{headers:{'content-type':'text/event-stream'}})
}
const frame=delta=>JSON.stringify({choices:[{delta}]})

test('SSE 切块增量：7 字节切断行与汉字，思考/正文/工具三路拼装',async()=>{
  const deltas=[]
  const result=await readChatStream(sseResponse([
    frame({reasoning_content:'想一'}),
    frame({reasoning_content:'想',content:'你好'}),
    frame({content:'，世界'}),
    frame({tool_calls:[{index:0,id:'call-1',type:'function',function:{name:'web_',arguments:'{"q"'}}]}),
    frame({tool_calls:[{index:0,function:{name:'search',arguments:':"x"}'}}]}),
    JSON.stringify({choices:[{delta:{},finish_reason:'tool_calls'}],usage:{total_tokens:9}}),
    '[DONE]',
  ]),{onDelta:d=>deltas.push({...d})})
  assert.equal(result.content,'你好，世界')
  assert.equal(result.reasoning,'想一想')
  assert.equal(result.finishReason,'tool_calls')
  assert.deepEqual(result.toolCalls,[{id:'call-1',type:'function',function:{name:'web_search',arguments:'{"q":"x"}'}}])
  // 增量是累计上屏，不是整段等完才出现
  assert.ok(deltas.length>=3)
  assert.equal(deltas[0].reasoning,'想一')
  assert.equal(deltas.at(-1).content,'你好，世界')
})

test('90ms 节流上屏：高频增量合并，flush 补尾巴',()=>{
  let now=1000
  const timers=[]
  const painted=[]
  const painter=createStreamPainter(v=>painted.push(v),{
    now:()=>now,
    setTimeoutImpl:(fn,ms)=>{timers.push({fn,ms});return timers.length},
    clearTimeoutImpl:()=>{},
  })
  assert.equal(STREAM_PAINT_MS,90)
  painter.queue('a');painter.queue('ab');painter.queue('abc')
  assert.equal(timers.length,1)
  assert.equal(timers[0].ms,0)
  timers[0].fn()
  assert.deepEqual(painted,['abc'])
  now+=30
  painter.queue('abcd')
  assert.equal(timers[1].ms,60)
  painter.flush()
  assert.deepEqual(painted,['abc','abcd'])
  assert.equal(painter.pending,false)
})

test('群聊工具轮真流式：工具轮与最终轮都增量，回复不截断',async()=>{
  const long='长'.repeat(3000)
  const deltas=[]
  let round=0
  const tools=[{type:'function',function:{name:'web_search',description:'x',parameters:{type:'object',properties:{q:{type:'string'}}}}}]
  const result=await runCircleToolTurn({
    messages:[{role:'user',content:'查一下'}],tools,roundLimit:3,
    onDelta:d=>deltas.push({...d}),
    request:async()=>{
      round++
      return round===1
        ?sseResponse([
          frame({reasoning_content:'先查'}),
          frame({tool_calls:[{index:0,id:'c1',function:{name:'web_search',arguments:'{"q":"栖间"}'}}]}),
          '[DONE]'])
        :sseResponse([
          frame({reasoning_content:'整理'}),
          frame({content:long.slice(0,1500)}),
          frame({content:long.slice(1500)}),
          JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]}),
          '[DONE]'])
    },
    execute:async(name,args)=>{assert.equal(name,'web_search');assert.equal(args.q,'栖间');return {ok:true}},
  })
  assert.equal(result.text,long)
  assert.equal(result.text.length,3000)
  assert.equal(result.reasoning,'整理')
  assert.equal(result.incomplete,false)
  assert.ok(deltas.some(d=>d.reasoning==='先查'))
  assert.ok(deltas.some(d=>d.text.length===1500))
})

test('停止保留已流文本：abort 后增量还在，length 截断标 incomplete',async()=>{
  const controller=new AbortController()
  const deltas=[]
  const stream=new ReadableStream({
    start(c){
      const enc=new TextEncoder()
      c.enqueue(enc.encode('data: '+frame({reasoning_content:'想',content:'写到一半'})+'\n\n'))
      // 不关流：等停止键 abort 后 reader 读失败
      controller.signal.addEventListener('abort',()=>c.error(controller.signal.reason),{once:true})
    },
  })
  const turn=runCircleToolTurn({
    messages:[],tools:[],signal:controller.signal,
    onDelta:d=>deltas.push({...d}),
    request:async()=>new Response(stream,{headers:{'content-type':'text/event-stream'}}),
    execute:async()=>null,
  })
  await new Promise(r=>setTimeout(r,20))
  controller.abort()
  await assert.rejects(turn,{name:'AbortError'})
  assert.equal(deltas.at(-1).text,'写到一半')
  assert.equal(deltas.at(-1).reasoning,'想')

  const cut=await runCircleToolTurn({
    messages:[],tools:[],
    request:async()=>sseResponse([
      frame({content:'被截断的回复'}),
      JSON.stringify({choices:[{delta:{},finish_reason:'length'}]}),
      '[DONE]']),
    execute:async()=>null,
  })
  assert.equal(cut.text,'被截断的回复')
  assert.equal(cut.incomplete,true)
})

test('排队落盘恢复：pending 续跑、running 待确认防重发、删消息丢弃、重复入队不重发',()=>{
  const storage=store()
  const groupKey='["a","b"]'
  let jobs=[]
  jobs=enqueueCircleJob(jobs,{id:'u1',userMessageId:'u1',targetIds:['a'],createdAt:1})
  jobs=enqueueCircleJob(jobs,{id:'u2',userMessageId:'u2',targetIds:['a','b'],fishRoundId:'f1',createdAt:2})
  jobs=enqueueCircleJob(jobs,{id:'u3',userMessageId:'u3',targetIds:['b'],createdAt:3})
  // 同一条用户消息重复入队（恢复与手发撞上）不产生第二份
  assert.equal(enqueueCircleJob(jobs,{id:'u2',userMessageId:'u2',targetIds:['a'],createdAt:4}),jobs)
  jobs=patchCircleJob(jobs,'u1','running')
  saveCircleQueue(storage,groupKey,jobs)
  const loaded=loadCircleQueue(storage,groupKey)
  assert.equal(loaded.length,3)
  const recovered=recoverCircleQueue(loaded,[{id:'u1'},{id:'u2'}])
  assert.deepEqual(recovered.review.map(j=>j.id),['u1'])
  assert.deepEqual(recovered.run.map(j=>j.id),['u2'])
  assert.equal(recovered.jobs.length,2)
  assert.deepEqual(removeCircleJob(recovered.jobs,'u2').map(j=>j.id),['u1'])
  // 坏数据不炸：整包损坏读作空队列
  storage.setItem('ai-home.companionCircle.queue.v1.'+groupKey,'{坏')
  assert.deepEqual(loadCircleQueue(storage,groupKey),[])
})

const IMG='11111111-2222-4333-8444-555555555555'
const STICKER='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const VOICE='12345678-1234-4234-8234-123456789abc'

test('附件对等：多图/文件/语音条同一 attachments 形态进上下文',()=>{
  const row={id:'u1',authorId:null,text:'看这些',attachments:[
    {name:'a.png',type:'image/png',size:10,assetId:IMG},
    {name:'b.jpg',type:'image/jpeg',size:10,assetId:STICKER},
    {name:'笔记.md',type:'text/markdown',size:20,textContent:'文件正文在这里'},
    {name:'语音.webm',type:'audio/webm',size:30,assetId:VOICE,voiceTranscript:'语音说的话'},
  ]}
  assert.equal(circleAttachments(row).length,4)
  const ctx=circleRowContextText(row)
  assert.match(ctx,/看这些/)
  assert.match(ctx,/【文件 笔记\.md 内容】\n文件正文在这里/)
  assert.match(ctx,/［语音条转写］语音说的话/)
  assert.equal((ctx.match(/［聊天图片］/g)||[]).length,2)
  // 没转写的语音条明示，不猜内容
  assert.match(circleRowContextText({text:'',attachments:[{name:'v.webm',type:'audio/webm',size:1,assetId:VOICE}]}),
    /未能转写/)
  // 图片/语音没有 assetId 不冒充可用附件
  assert.equal(normalizeCircleAttachment({name:'x.png',type:'image/png',size:1}),null)
  assert.equal(normalizeCircleAttachment({name:'x.txt',type:'text/plain',size:1,textContent:'hi'}).textContent,'hi')
})

test('旧群聊数据兼容：imageId/stickerId 归一、语音行进索引、备份带字节',()=>{
  const old={id:'old1',at:'2026-12-20T00:00:00.000Z',authorId:null,authorName:'用户',text:'旧图',imageId:IMG}
  assert.deepEqual(circleAttachments(old),[{name:'聊天图片',type:'image/jpeg',size:0,assetId:IMG}])
  const oldSticker={...old,id:'old2',text:'',imageId:undefined,stickerId:STICKER}
  assert.equal(circleAttachments(oldSticker)[0].sticker,true)
  const voiceOnly={id:'v1',at:old.at,authorId:null,authorName:'用户',text:'',
    attachments:[{name:'v.webm',type:'audio/webm',size:1,assetId:VOICE,voiceTranscript:'只发了语音'}]}
  const circle=circleConversationFor([old,voiceOnly],'["a","b"]')
  assert.equal(circle.messages.length,2)
  assert.match(circle.messages[1].content,/只发了语音/)
  assert.equal(circle.messages[0].id,'old1')
  const local={
    'ai-home.companionCircle.chat.v1.["assistant-aaaa","assistant-bbbb"]':JSON.stringify([old,voiceOnly]),
  }
  const assets=scopedChatAssetIds(local,'assistant-aaaa')
  assert.ok(assets.has(IMG))
  assert.ok(assets.has(VOICE))
})

test('群聊请求口径：真流式、无 max_tokens/45 秒/1800 截断第二套',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  const circle=app.slice(app.indexOf('const replyInCircle'),app.indexOf('const [workflows'))
  assert.match(circle,/stream:true/)
  assert.doesNotMatch(circle,/stream:false|max_tokens:450|45_000/)
  assert.match(circle,/visionPartForAttachment/)
  const tools=readFileSync(new URL('../src/circleTools.mjs',import.meta.url),'utf8')
  assert.match(tools,/readChatStream/)
  assert.doesNotMatch(tools,/slice\(0,1800\)|response\.json/)
  const page=readFileSync(new URL('../src/CompanionCircle.tsx',import.meta.url),'utf8')
  assert.match(page,/停止生成/)
  assert.match(page,/继续生成/)
  assert.match(page,/enqueueGroupTurn/)
  assert.doesNotMatch(page,/disabled=\{busy/)
})
