import test from 'node:test'
import assert from 'node:assert/strict'
import { usageRows, groupUsageRows, requestUsageSource, usageSite } from '../src/usageLedger.mjs'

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

test('同名模型按站点隔离，直连和聚合命中同一站同一模型合并，保留实际域名', () => {
  const vendors = [{id:'a',name:'我的 A 中转'},{id:'b',name:'我的 B 中转'}]
  const direct = {model:'shared',vendorId:'a',vendor:vendors[0].name,endpoint:'https://user:pass@a.example:9443/v1/key?token=sensitive',subscription:false}
  const routes = [
    {routeId:'aggregate:fav:1',vendorId:'a',label:'内部线路名',model:'shared',endpoint:'https://a.example:9443/v1',source:'api'},
    {routeId:'aggregate:fav:2',vendorId:'b',label:'内部线路名',model:'shared',endpoint:'https://b.example/v1',source:'api'},
  ]
  const source = used => requestUsageSource(new Headers(used?{'X-Route-Used':used}:{}), {routed:!!used,routes,direct,vendors})
  const rounds = [source(),source(routes[0].routeId),source(routes[1].routeId),source('lost')].map(row=>({...row,promptTokens:10}))
  const rows = usageRows([{messages:[{role:'assistant',usage:{at:'2026-12-01',model:'聚合名称',rounds}}]}],vendors)
  assert.deepEqual(rows.map(row=>[row.vendor,row.model,row.tokens,row.sites]),[
    ['我的 A 中转','shared',20,['a.example:9443']],
    ['我的 B 中转','shared',10,['b.example']],
    ['未记录来源','未标记模型',10,[]],
  ])
  assert.equal(usageSite('file:///tmp/not-a-site'),'')
  assert.equal(usageSite('https://name:password@relay.example/v1/private?token=secret#private'),'relay.example')
})

test('旧账没有来源不靠同名猜测；订阅、API 和重复工作流副本不会串账', () => {
  const entry = (usage) => ({role:'assistant',usage})
  const paid={vendorId:'a',vendor:'我的中转',model:'m',promptTokens:5}
  const agent=entry({...paid,ledgerRunId:'run',at:'2026-12-04'})
  const rows=usageRows([{messages:[
    entry({model:'m',promptTokens:3}),
    entry({...paid,subscription:true,at:'2026-12-02'}),
    agent,
    agent,
    entry({...paid,model:'n',at:'2026-12-03'}),
  ]}])
  const groups=groupUsageRows(rows)
  assert.deepEqual(groups.map(g=>[g.vendor,g.subscription,g.rows.map(r=>r.tokens)]),[
    ['我的中转',false,[5,5]],['我的中转',true,[5]],['未记录来源',false,[3]],
  ])
  assert.equal(rows[0].key,JSON.stringify(['a','m',false]))
})
