import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {phoneFileTools, readPhoneFilesEnabled, runPhoneFileTool, setPhoneFilesEnabled} from '../src/phoneFiles.mjs'

test('Android file access starts off and can be revoked',()=>{
  const values=new Map()
  const storage={getItem:key=>values.get(key),setItem:(key,val)=>values.set(key,val)}
  assert.equal(readPhoneFilesEnabled(storage),false)
  assert.equal(setPhoneFilesEnabled(true,storage),true)
  assert.equal(readPhoneFilesEnabled(storage),true)
  assert.equal(setPhoneFilesEnabled(false,storage),false)
  assert.equal(setPhoneFilesEnabled(true,{...storage,setItem(){throw Error()}}),false)
  assert.deepEqual(phoneFileTools.map(t=>t.function.name),['phone_files_list','phone_file_read','phone_file_create','phone_file_replace'])
})

test('only approved foreground operations reach the native bridge with a host-chosen assistant',async()=>{
  const calls=[], prompts=[]
  let enabled=true, approved=true
  const check={available:()=>true,enabled:()=>enabled,confirm:async options=>{prompts.push(options);return approved},run:async args=>calls.push(args)}
  const run=(name,args)=>runPhoneFileTool(name,'assistant-actual',args,check)
  await run('phone_files_list',{assistant:'intruder',path:'../'})
  assert.deepEqual(calls[0],{assistant:'assistant-actual',operation:'list'})
  await run('phone_file_create',{name:'待办.md',content:'整理测试记录',assistant:'intruder'})
  assert.deepEqual(calls[1],{assistant:'assistant-actual',operation:'create',name:'待办.md',content:'整理测试记录'})
  await run('phone_file_read',{name:'待办.md',offset:100})
  assert.match(prompts.at(-1).message,/提供给当前聊天模型/)
  await run('phone_file_replace',{name:'待办.md',oldText:'测试',newText:''})
  assert.equal(calls.at(-1).operation,'replace')
  approved=false
  await assert.rejects(run('phone_file_replace',{name:'待办.md',oldText:'测试',newText:'发布'}),/取消/)
  approved=true
  for(const bad of ['../x.txt','/x.md','C:\\x.txt','nested/x.md','%2e%2e.txt','a.html','a.txt\n','_qijian_recovery_.txt']){
    await assert.rejects(run('phone_file_create',{name:bad,content:'a'}),/文件名/)
  }
  await assert.rejects(run('phone_file_replace',{name:'a.txt',oldText:'',newText:'x'}),/文本/)
  await assert.rejects(run('phone_file_create',{name:'a.txt',content:'你'.repeat(22000)}),/64 KiB/)
  await assert.rejects(runPhoneFileTool('phone_file_create','assistant-actual',{name:'a.txt',content:'x'},
    {...check,confirm:async()=>{enabled=false;return true}}),/开启/)
  enabled=true
  const controller=new AbortController()
  await assert.rejects(runPhoneFileTool('phone_file_read','assistant-actual',{name:'a.txt'},
    {...check,signal:controller.signal,confirm:async()=>{controller.abort();return true}}),/取消/)
  assert.equal(calls.length,4)
})

test('Android backs up only the backup folder and registers a separate owner-scoped phone plugin',()=>{
  const dir='../android/app/src/main/java/com/sulzhu/aihome/'
  const java=name=>readFileSync(new URL(dir+name+'.java',import.meta.url),'utf8')
  assert.match(java('MainActivity'),/registerPlugin\(PhoneFilesPlugin\.class\)/)
  assert.match(java('SystemBridge'),/BACKUP_DIR_NAME \+ "\/"/)
  assert.doesNotMatch(java('SystemBridge'),/BACKUP_DIR_NAME \+ "%"/)
  assert.match(java('PhoneFilesPlugin'),/OWNER_PACKAGE_NAME \+ "=\?/)
  assert.match(java('PhoneFilesPlugin'),/WEB_MESSAGE_LISTENER/)
  assert.match(java('PhoneFilesPlugin'),/if \(committed\) \{\s*if \(oldMoved\) safeDelete\(old\)/)
})
