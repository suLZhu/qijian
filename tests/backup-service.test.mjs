import {createHash} from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {buildBackupPayload} from '../src/backupService.mjs'
import {readFileSync} from 'node:fs'

function storage(entries) { const m=new Map(Object.entries(entries)); return {get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null} }
test('瘦整体备份收集聊天文字与附件引用，不带会话令牌', async () => {
  const payload=await buildBackupPayload('full',['a'],{storage:storage({'ai-home.messages':'history','ai-home.sessionToken':'private'}),localMode:true,collectMemorySnapshot:async()=>({memories:[],emotions:[]}),collectIndexed:async()=>({attachments:[{id:'a'}],customAssets:{background:'b'}})})
  assert.equal(payload.data.local['ai-home.messages'],'history')
  assert.equal(payload.data.local['ai-home.sessionToken'],undefined)
  assert.equal(payload.data.indexed.attachments.length,1)
  assert.equal(payload.data.slim,1)
  assert.equal(payload.data.indexed.customAssets,undefined,'主题素材不进瘦包')
})
test('199 备份按时间计划：安装/更新不触发自动备份', () => {
  const service=readFileSync(new URL('../src/backupService.mjs',import.meta.url),'utf8')
  assert.doesNotMatch(service,/savePreUpdateBackup/)
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.doesNotMatch(app,/__aihomePrepareUpdateBackup|savePreUpdateBackup|backing-up/)
  assert.match(app,/自动备份：启动 10 秒后查是否到期/)
  const java=readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java',import.meta.url),'utf8')
  assert.doesNotMatch(java,/notifyUpdateProgress\(0, "backing-up"/)
  assert.match(java,/startUpdateDownload\(apkUrl\)/)
})
test('服务器模式停用新备份收集，旧包跨模式恢复不受影响（拍板I）', async () => {
  for (const kind of ['full', 'chat', 'memory', 'mcp'])
    await assert.rejects(buildBackupPayload(kind, ['a'], { storage: storage({}), localMode: false }), /服务器模式已停用新备份收集/)
})
test('模型/世界书/MCP 本机也停用新备份（拍板E）', async () => {
  for (const kind of ['models', 'world', 'mcp'])
    await assert.rejects(buildBackupPayload(kind, [], { storage: storage({}), localMode: true }), /已停用新备份/)
})
