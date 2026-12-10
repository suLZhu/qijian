import test from 'node:test'
import assert from 'node:assert/strict'
import {projectTraceResult,summarizeTraceResult,traceDetailText} from '../src/toolTracePresentation.mjs'

const mcp=value=>JSON.stringify({content:[{type:'text',text:JSON.stringify(value)}]})
test('工具摘要按真实返回显示数量，不把空列表当成无结果记录',()=>{
  assert.equal(summarizeTraceResult(mcp({items:[]})),'返回 0 条记录')
  assert.equal(summarizeTraceResult(mcp({items:[]}),'review_drift_bottles'),'返回 0 个漂流瓶')
  assert.equal(summarizeTraceResult(mcp({threads:[{},{}]})),'返回 2 篇帖子')
  assert.equal(summarizeTraceResult(mcp({ok:true}),'create_reply'),'已发布回复')
  assert.equal(summarizeTraceResult('一段任意工具正文'),'已收到工具结果')
})
test('HTTP 成功不等于业务成功：等待写入确认与失败分开显示',()=>{
  assert.match(summarizeTraceResult(mcp({status:'write_confirmation_required',ok:true})),/还没有执行写入/)
  assert.equal(summarizeTraceResult(mcp({ok:false,items:[]})),'工具返回了错误')
  assert.equal(summarizeTraceResult({isError:true,content:[{type:'text',text:'出错了'}]}),'工具返回了错误')
})
test('群聊仅保留计数和状态，不保留原始参数、正文或任意 collection',()=>{
  assert.deepEqual(projectTraceResult(mcp({threads:[{text:'群聊不留正文'}],other:'私密内容'})),{count:1,collection:'threads'})
  assert.deepEqual(projectTraceResult({count:1,collection:'外部原始数据'}),{count:1,collection:undefined})
  assert.deepEqual(projectTraceResult(mcp({text:'普通正文'})),{received:true})
})
test('按需详情使用纯文本，嵌套字段、凭据、思考块和附件被清理',()=>{
  const detail=traceDetailText({arguments:{thread_id:42,password:'abcd',query:'公开内容'},status:'succeeded',
    resultSummary:mcp({items:[],secret:'private-raw',answer:'<think>internal-only</think>Bearer abcdefgh1234 data:image/png;base64,YQ=='})})
  assert.match(detail,/调用参数[\s\S]*42[\s\S]*公开内容[\s\S]*执行结果[\s\S]*items/)
  assert.doesNotMatch(detail,/abcd|private-raw|internal-only|abcdefgh|base64/)
})
