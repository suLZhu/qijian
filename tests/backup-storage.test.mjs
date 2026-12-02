import test from 'node:test'
import assert from 'node:assert/strict'
import {prepareBackupStorage,backupStorageMode} from '../src/backupStorage.mjs'

const a='assistant-yanweixi', b='assistant-yanshuo', id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const record={id,person:a,title:'偏好',content:'喜欢茉莉花茶',lifecycle:'active',scope:'private',embedding:[0.25,-0.5],embedModel:'vec'}

test('服务器备份转本机保留记忆、向量和密钥，保留当前连接',()=>{
 const payload={data:{storageMode:'server',server:{memory:{[a]:[record]},keys:{[a]:'key-a'}}}}
 const local={'ai-home.apiBaseOverride':'https://old.example','ai-home.local.state':'stale','ai-home.local.memoryRecords':'[]','ai-home.apiKey':'{}'}
 const result=prepareBackupStorage(payload,'full',local,true)
 assert.equal(result.crossMode,true);assert.equal(result.local['ai-home.apiBaseOverride'],undefined);assert.equal(result.local['ai-home.local.state'],undefined)
 assert.deepEqual(JSON.parse(result.local['ai-home.local.memoryRecords'])[0].embedding,[0.25,-0.5])
 assert.equal(JSON.parse(result.local['ai-home.apiKey'])[a],'key-a')
})
test('本机备份转服务器时按助手分组并保留向量',()=>{
 const payload={data:{storageMode:'local',server:{}}}
 const local={'ai-home.local.memoryRecords':JSON.stringify([record]),'ai-home.apiKey':JSON.stringify({[a]:'k'})}
 const result=prepareBackupStorage(payload,'full',local,false)
 assert.equal(result.server.memory[a][0].id,id);assert.deepEqual(result.server.memory[a][0].embedding,[0.25,-0.5]);assert.equal(result.server.keys[a],'k')
})
test('本机按助手隔离相同编号，服务器拒绝相同主键和不兼容内容',()=>{
 const payload={data:{storageMode:'server',server:{memory:{[b]:[{...record,person:b}]}}}}
 const incoming={'ai-home.local.memoryRecords':JSON.stringify([record])}
 const converted=prepareBackupStorage(payload,'memory',incoming,true)
 assert.deepEqual(JSON.parse(converted.local['ai-home.local.memoryRecords']).map(row=>row.person),[a,b])
 const duplicate={'ai-home.local.memoryRecords':JSON.stringify([record,{...record,person:b}])}
 assert.throws(()=>prepareBackupStorage({data:{storageMode:'local',server:{}}},'memory',duplicate,false),/编号冲突/)
 const local={'ai-home.local.memoryRecords':JSON.stringify([{...record,title:'x'.repeat(121)}])}
 assert.throws(()=>prepareBackupStorage({data:{storageMode:'local',server:{}}},'memory',local,false),/格式不兼容/)
})
test('兼容旧备份模式推断，同模式不改写数据',()=>{
 assert.equal(backupStorageMode({data:{server:{memory:{}}}},'full'),'server')
 assert.equal(backupStorageMode({data:{server:{}}},'full'),'local')
 const local={'ai-home.apiBaseOverride':'https://same.example'}
 assert.deepEqual(prepareBackupStorage({data:{storageMode:'server',server:{}}},'full',local,false).local,local)
})

test('迁往旧服务器时拒绝丢失虚构、回收站与人格分区状态',()=>{
  const person='assistant-test'
  const base={person,id:'00000000-0000-4000-8000-000000000199',title:'记忆',content:'内容',scope:'private',lifecycle:'active'}
  for (const extra of [{nonFactual:true},{deletedAt:'2026-01-02'},{supersededBy:'new'},{personaVersion:'2'}]) {
    const local={'ai-home.local.memoryRecords':JSON.stringify([{...base,...extra}])}
    assert.throws(()=>prepareBackupStorage({data:{storageMode:'local'}},'memory',local,false),/无法保留/)
  }
})
