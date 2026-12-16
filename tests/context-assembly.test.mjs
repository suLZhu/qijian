import test from 'node:test'
import assert from 'node:assert/strict'
import {assembleRequestMessages,sortToolsStable,summarizeToolResult,commonPrefixRatio} from '../src/contextAssembly.mjs'

const system='身份与常驻世界书。'.repeat(200)
const history=Array.from({length:12},(_,i)=>({role:i%2?'assistant':'user',content:'历史消息'+i+' '+'内容'.repeat(50)}))
test('动态内容在尾部：同窗第二轮共同前缀覆盖 system+历史',()=>{
  const r1=assembleRequestMessages({system,summary:'旧摘要',history,dynamicTail:['时间 12:00 天气晴','召回A'],user:{role:'user',content:'第一问'}})
  const r2=assembleRequestMessages({system,summary:'旧摘要',history:[...history,{role:'user',content:'第一问'},{role:'assistant',content:'第一答'}],dynamicTail:['时间 12:05 天气雨','召回B'],user:{role:'user',content:'第二问'}})
  const {ratio,common}=commonPrefixRatio(r1,r2)
  console.log('第二轮共同前缀字符',common,'占比',(ratio*100).toFixed(1)+'%')
  assert.ok(ratio>0.6,'共同前缀占比应>60%，实际'+ratio)
  // 动态块位于历史之后、用户之前
  const idxDyn=r2.findIndex(m=>m.content==='时间 12:05 天气雨')
  assert.ok(idxDyn>history.length&&idxDyn<r2.length-1)
})
test('工具定义顺序稳定',()=>{
  const tools=[{function:{name:'b_tool'}},{function:{name:'a_tool'}},{function:{name:'c_tool'}}]
  assert.deepEqual(sortToolsStable(tools).map(t=>t.function.name),['a_tool','b_tool','c_tool'])
  assert.deepEqual(sortToolsStable([...tools].reverse()).map(t=>t.function.name),['a_tool','b_tool','c_tool'])
})
test('工具结果超长只留摘要证据',()=>{
  const out=summarizeToolResult('x'.repeat(30000))
  assert.ok(out.length<21000&&out.includes('原始 30000 字'))
  assert.equal(summarizeToolResult('短'),'短')
})
