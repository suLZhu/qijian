import test from 'node:test'
import assert from 'node:assert/strict'
import {circleReplyHint} from '../src/circleReply.mjs'
import {readChatStream} from '../src/chatStream.mjs'
import {runCircleToolTurn} from '../src/circleTools.mjs'
import {linkAbortSignals,requestDeadline} from '../src/requestAbort.mjs'

test('旧 WebView 的群聊仍可合并取消信号，并保留原始原因',()=>{
  const parent=new AbortController(),timer=new AbortController()
  const link=linkAbortSignals([parent.signal,timer.signal])
  const reason=new DOMException('取消','AbortError')
  parent.abort(reason)
  assert.equal(link.signal.reason,reason)
  assert.equal(linkAbortSignals([parent.signal]).signal.reason,reason)
  const disposed=linkAbortSignals([timer.signal])
  disposed.dispose();timer.abort()
  assert.equal(disposed.signal.aborted,false)
})

test('群聊请求到期可识别超时，上游原文不会传到界面',async()=>{
  const deadline=requestDeadline(new AbortController().signal,5)
  try{
    await new Promise(resolve=>deadline.signal.addEventListener('abort',resolve,{once:true}))
    assert.match(circleReplyHint(deadline.signal.reason),/超时/)
  }finally{deadline.dispose()}
  await assert.rejects(runCircleToolTurn({messages:[],tools:[],request:async()=>Response.json({error:'secret'},{status:401}),execute:async()=>null}),
    error=>/HTTP 401/.test(error.message)&&!error.message.includes('secret'))
  assert.equal((await readChatStream(Response.json({choices:[{message:{content:[{text:'甲'},{text:'乙'}]}}]}))).content,'甲乙')
  assert.doesNotMatch(circleReplyHint(new Error('key=secret')),/secret/)
  await assert.rejects(runCircleToolTurn({messages:[],tools:[],request:async()=>Response.json({choices:[]}),execute:async()=>null}),/没有返回可显示的文字/)
})
