import test from 'node:test'
import assert from 'node:assert/strict'
import {prepareBackupStorage,backupStorageMode} from '../src/backupStorage.mjs'

const a='assistant-yanweixi', b='assistant-yanshuo', id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const record={id,person:a,title:'偏好',content:'喜欢茉莉花茶',lifecycle:'active',scope:'private'}

test('服务器旧 memory 备份转本机：进 LEGACY 段待恢复迁 core，保留密钥与连接',()=>{
 const payload={data:{storageMode:'server',server:{memory:{[a]:[record]},keys:{[a]:'key-a'}}}}
 const local={'ai-home.apiBaseOverride':'https://old.example','ai-home.local.state':'stale','ai-home.local.memoryRecords':'[]','ai-home.apiKey':'{}'}
 const result=prepareBackupStorage(payload,'full',local,true)
 assert.equal(result.crossMode,true);assert.equal(result.local['ai-home.apiBaseOverride'],undefined);assert.equal(result.local['ai-home.local.state'],undefined)
 assert.equal(JSON.parse(result.local['ai-home.local.memoryRecords'])[0].id,id)
 assert.equal(result.server.memory,undefined)
 assert.equal(JSON.parse(result.local['ai-home.apiKey'])[a],'key-a')
})
test('本机转服务器：core 键两模式同形随 local，旧条目不写回旧表',()=>{
 const payload={data:{storageMode:'local',server:{}}}
 const core='{"records":[{"id":"r1","text":"喜欢茉莉花茶","state":"current"}]}'
 const local={['ai-home.memoryCore.'+a]:core,'ai-home.apiKey':JSON.stringify({[a]:'k'})}
 const result=prepareBackupStorage(payload,'full',local,false)
 assert.equal(result.local['ai-home.memoryCore.'+a],core)
 assert.equal(result.server.memory,undefined);assert.equal(result.server.keys[a],'k')
})
test('兼容旧备份模式推断，同模式不改写数据',()=>{
 assert.equal(backupStorageMode({data:{server:{memory:{}}}},'full'),'server')
 assert.equal(backupStorageMode({data:{server:{}}},'full'),'local')
 const local={'ai-home.apiBaseOverride':'https://same.example'}
 assert.deepEqual(prepareBackupStorage({data:{storageMode:'server',server:{}}},'full',local,false).local,local)
})
