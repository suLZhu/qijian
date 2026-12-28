import test from 'node:test'
import assert from 'node:assert/strict'
import { ledgerCallRows, requestUsageSource, usageSite } from '../src/usageLedger.mjs'
import { foldTokenLedgerStockAsync, tokenLedgerRows } from '../src/tokenLedger.mjs'

const storage = () => {
  const data = new Map()
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) }
}
const foldedRows = async (conversations, vendors) => {
  const { ledger } = await foldTokenLedgerStockAsync(storage(), {
    conversationsByAssistant: { a: conversations }, vendors, notify: false,
  })
  return tokenLedgerRows(ledger, 'a')
}

test('一次回复的多次模型调用按实际站点、模型和订阅类型分账，旧记录保留', async () => {
  const round = { model: 'same', vendorId: 'a', vendor: 'A', promptTokens: 2, completionTokens: 3 }
  const rows = await foldedRows([{ messages: [
    { role: 'assistant', usage: { rounds: [round, round, { ...round, subscription: true }, { ...round, vendorId: 'b' }] } },
    { role: 'assistant', usage: { model: 'same', completionTokens: 8 } },
  ] }])
  assert.deepEqual(rows.map(r => [r.calls, r.totalTokens, r.subscription]).sort(), [[2,10,false],[1,5,true],[1,5,false],[1,8,false]].sort())
  assert.equal(rows.find(r => r.totalTokens === 8).channel, '未记录来源')
})

test('分别汇总输入、输出和缓存，不把缓存重复计入总量', async () => {
  const rows = await foldedRows([{ messages: [{ role: 'assistant', usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 40 } }] }])
  assert.deepEqual([rows[0].promptTokens, rows[0].completionTokens, rows[0].cachedTokens, rows[0].totalTokens], [100,20,40,120])
})

test('同名模型按站点隔离，直连和聚合命中同一站同一模型合并，保留实际域名', async () => {
  const vendors = [{id:'a',name:'我的 A 中转'},{id:'b',name:'我的 B 中转'}]
  const direct = {model:'shared',vendorId:'a',vendor:vendors[0].name,endpoint:'https://user:pass@a.example:9443/v1/key?token=x',subscription:false}
  const routes = [
    {routeId:'aggregate:fav:1',vendorId:'a',label:'内部线路名',model:'shared',endpoint:'https://a.example:9443/v1',source:'api'},
    {routeId:'aggregate:fav:2',vendorId:'b',label:'内部线路名',model:'shared',endpoint:'https://b.example/v1',source:'api'},
  ]
  const source = used => requestUsageSource(new Headers(used?{'X-Route-Used':used}:{}), {routed:!!used,routes,direct,vendors})
  const rounds = [source(),source(routes[0].routeId),source(routes[1].routeId),source('lost')].map(row=>({...row,promptTokens:10}))
  const rows = await foldedRows([{messages:[{role:'assistant',usage:{at:'2026-12-01',model:'聚合名称',rounds}}]}], vendors)
  assert.deepEqual(rows.map(row=>[row.channel,row.model,row.totalTokens,row.sites]),[
    ['我的 A 中转','shared',20,['a.example:9443']],
    ['我的 B 中转','shared',10,['b.example']],
    ['未记录来源','聚合名称',10,[]],
  ])
  assert.equal(usageSite('file:///tmp/not-a-site'),'')
  assert.equal(usageSite('https://name:password@relay.example/v1/private?token=x#private'),'relay.example')
})

test('旧账没有来源不靠同名猜测；订阅、API 和重复工作流副本不会串账', async () => {
  const entry = usage => ({role:'assistant',usage})
  const paid = {vendorId:'a',vendor:'我的中转',model:'m',promptTokens:5}
  const agent = entry({...paid,ledgerRunId:'run',at:'2026-12-04'})
  const rows = await foldedRows([{messages:[
    entry({model:'m',promptTokens:3}),
    entry({...paid,subscription:true,at:'2026-12-02'}),
    agent,
    agent,
    entry({...paid,model:'n',at:'2026-12-03'}),
  ]}])
  assert.deepEqual(rows.map(r=>[r.channel,r.subscription,r.model,r.totalTokens]).sort(),[
    ['我的中转',false,'m',5],['我的中转',false,'n',5],['我的中转',true,'m',5],['未记录来源',false,'m',3],
  ].sort())
})

test('三源合并：聊天/media/agent 同 id 只算一次，失败与标签透传', () => {
  const usage = { ledgerId:'u1', at:'2026-12-23T10:00:00Z', model:'gpt-x', vendorId:'a', vendor:'A', site:'a.example', promptTokens:10, completionTokens:2 }
  const rows = ledgerCallRows({
    conversationsByAssistant: { yan: [{ messages: [{ role:'assistant', usage }] }] },
    mediaByAssistant: { yan: [
      { role:'assistant', usage },
      { role:'assistant', usage:{ at:'2026-12-23T11:00:00Z', model:'img', kind:'image', failed:true, status:500 } },
    ] },
    agentByAssistant: { yan: [{ usage }] },
    vendors: [{ id:'a', name:'A', endpoint:'https://a.example/v1' }],
  })
  assert.equal(rows.length, 2)
  const failed = rows.find(r => r.kind === 'image')
  assert.deepEqual([failed.ok, failed.failed, failed.status, failed.promptTokens], [false, true, 500, null])
})
