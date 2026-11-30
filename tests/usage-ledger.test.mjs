import test from 'node:test'
import assert from 'node:assert/strict'
import { usageRows } from '../src/usageLedger.mjs'

test('一次回复的多次模型调用按实际站点、模型和订阅类型分账，旧记录保留', () => {
  const round = { model: 'same', vendorId: 'a', vendor: 'A', promptTokens: 2, completionTokens: 3 }
  const rows = usageRows([{ messages: [
    { role: 'assistant', usage: { rounds: [round, round, { ...round, subscription: true }, { ...round, vendorId: 'b' }] } },
    { role: 'assistant', usage: { model: 'same', completionTokens: 8 } },
  ] }])
  assert.deepEqual(rows.map(r => [r.calls, r.tokens, r.subscription]), [[2,10,false],[1,5,true],[1,5,false],[1,8,false]])
  assert.equal(rows[3].vendor, '未记录来源')
})


test('分别汇总输入、输出和缓存，不把缓存重复计入总量',()=>{
 const rows=usageRows([{messages:[{role:'assistant',usage:{promptTokens:100,completionTokens:20,cachedTokens:40}}]}])
 assert.deepEqual([rows[0].promptTokens,rows[0].completionTokens,rows[0].cachedTokens,rows[0].tokens],[100,20,40,120])
})
