import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {addAlbumPhoto,editAlbumPhoto,listAlbum,albumAsset,albumPath,fetchAlbumOriginal,publishAlbumOriginals} from '../src/albumStore.mjs'
import {albumChatContext,handleWidgetRequest,widgetMessage,widgetStorageKey} from '../src/widgetContext.mjs'
import {buildSandboxDocument,normalizeSandboxConfig} from '../src/sandboxCard.mjs'
import {warmupLocalMemory} from '../src/memoryDatabase.mjs'
import {OUTBOX,DIRECTORY_STATE_KEY} from '../src/memoryJournal.mjs'
// 测试夹具：普通网页写法（不再从生产代码借旧 data-action 协议样本）。
const sampleWidget=Object.freeze({
  html:'<p>便利贴</p><textarea id="note" aria-label="便签"></textarea><button id="save">保存</button><small id="status"></small>',
  css:'textarea{box-sizing:border-box;width:100%;resize:vertical;background:var(--field);color:var(--ink);border:1px solid var(--line)} p{margin:0 0 4px}',
  js:'const note=document.getElementById("note"); qijian.get("note").then(value=>{note.value=value||""}); document.getElementById("save").addEventListener("click",async()=>{await qijian.set("note",note.value); document.getElementById("status").textContent="已保存";});',
})
const values=new Map()
globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}
const png=new Blob([new Uint8Array([137,80,78,71,13,10,26,10,1,2,3])],{type:'image/png'})

test('相册原件、元数据与助手隔离，回收站可恢复，近期批注只含文本',async()=>{
  const row=await addAlbumPhoto('a',png,{note:'春天',date:'2026-03-01'})
  await assert.rejects(addAlbumPhoto('a',new Blob(['not really png'],{type:'image/png'})),/格式/)
  assert.deepEqual(await listAlbum('b'),[])
  await assert.rejects(editAlbumPhoto('b',row.id,{note:'越界'}),/不存在/)
  await editAlbumPhoto('a',row.id,{note:'银杏',pinned:true})
  const latest=await albumChatContext('a',row.activityAt)
  assert.deepEqual(latest.rows,[{date:'2026-03-01',note:'银杏',action:'更新批注'}])
  assert.equal(await albumChatContext('b',0),null)
  await editAlbumPhoto('a',row.id,{trash:true})
  assert.equal(await albumChatContext('a',0),null)
  assert.equal((await listAlbum('a'))[0].deletedAt>0,true)
  await editAlbumPhoto('a',row.id,{trash:false})
  assert.equal((await listAlbum('a'))[0].pinned,true)
  assert.equal((await albumAsset(row)).size,png.size)
})

test('SAF 写入图片原件并校验回读，增量只写元数据',async()=>{
  values.set(DIRECTORY_STATE_KEY,JSON.stringify({binding:'test',epoch:crypto.randomUUID()}))
  const row=await addAlbumPhoto('c',png)
  const db=await warmupLocalMemory()
  const events=await new Promise(resolve=>{
    const read=db.transaction(OUTBOX).objectStore(OUTBOX).getAll()
    read.onsuccess=()=>resolve(read.result)
  })
  assert.equal(events.at(-1).table,'albums')
  assert.equal(events.at(-1).value.digest,row.digest)
  assert.ok(!('blob' in events.at(-1).value))
  const path=await albumPath(row),files=new Map()
  const bridge={hasBinary:async(_,path)=>files.has(path),writeBinary:async(_,path,data)=>files.set(path,data),readBinary:async(_,path)=>files.get(path)}
  await publishAlbumOriginals(bridge,'test',[row],db)
  assert.match(path,/^albums\/assistant-[0-9a-f]{32}\/[a-f0-9-]+\.png$/)
  assert.deepEqual(await (await fetchAlbumOriginal(bridge,'test',row)).arrayBuffer(),await png.arrayBuffer())
  files.set(path,btoa('damaged'))
  await assert.rejects(fetchAlbumOriginal(bridge,'test',row),/校验/)
})

test('微件消息来源和授权必须匹配，KV 按实例与助手隔离并限额',async()=>{
  const frame={},other={}
  const data={channel:'qijian-sandbox-v2',kind:'request',token:'token',id:1,op:'context'}
  assert.equal(widgetMessage({source:frame,origin:'null',data},frame,'token'),data)
  assert.equal(widgetMessage({source:other,origin:'null',data},frame,'token'),null)
  assert.equal(widgetMessage({source:frame,origin:'https://other.test',data},frame,'token'),null)
  assert.equal(widgetMessage({source:frame,origin:'null',data},frame,'different'),null)
  const a={person:'a',id:'first'}
  await assert.rejects(handleWidgetRequest(data,a),/未授权/)
  const read=async()=>({emotion:null,memories:['摘要'],dream:{nonFactual:true},album:{secret:true}})
  assert.deepEqual(await handleWidgetRequest(data,{...a,approved:true,read}),{emotion:null,memories:['摘要'],dream:{nonFactual:true}})
  await handleWidgetRequest({op:'set',key:'note',value:'便签'},a)
  assert.equal(await handleWidgetRequest({op:'get',key:'note'},a),'便签')
  for(const b of [{person:'b',id:'first'},{person:'a',id:'second'}])assert.equal(await handleWidgetRequest({op:'get',key:'note'},b),null)
  await assert.rejects(handleWidgetRequest({op:'set',key:'__proto__',value:{}},a),/键/)
  await assert.rejects(handleWidgetRequest({op:'set',key:'large',value:'账'.repeat(23000)},a),/64 KB/)
})
test('账本沿用旧存档键，可写大于旧上限的记录，超限或存储失败不覆盖存档',async()=>{
  const person='ledger-fixture',id='old-widget',key=widgetStorageKey(person,id)
  const store=new Map([[key,'{"balance":35}']])
  const entries=Array.from({length:340},(_,i)=>({when:'2026-12-03',note:'午餐 '+i,amount:-35}))
  const storage={getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)}
  const options={person,id,storage}
  assert.equal(await handleWidgetRequest({op:'get',key:'balance'},options),35)
  await handleWidgetRequest({op:'set',key:'entries',value:entries},options)
  assert.deepEqual(await handleWidgetRequest({op:'get',key:'entries'},options),entries)
  assert.equal(await handleWidgetRequest({op:'get',key:'entries'},{...options,partition:{workspaceId:'second',userId:'local',personaVersion:'1'}}),null)
  const corruptedKey=widgetStorageKey(person,'corrupted')
  store.set(corruptedKey,'[')
  await assert.rejects(handleWidgetRequest({op:'set',key:'balance',value:50},{...options,id:'corrupted'}),/原数据已保留/)
  assert.equal(store.get(corruptedKey),'[')
  const record=store.get(key)
  await assert.rejects(handleWidgetRequest({op:'set',key:'balance',value:50},{...options,storage:{...storage,setItem(){throw Error('storage full')}}}),/原存档未改动/)
  assert.equal(store.get(key),record)
})
test('真沙盒文档禁联网/子框架/Worker，用户脚本在卡内 DOM 跑且闭合标签被转义',()=>{
  const document=buildSandboxDocument({prepared:{html:sampleWidget.html,styles:[],scripts:[],links:[]},
    css:sampleWidget.css,js:'// </script> literal',token:'test',theme:{'--ink':'#111','--evil':'bad'}})
  assert.match(document,/connect-src 'none'/)
  assert.match(document,/frame-src 'none'/)
  assert.match(document,/worker-src 'none'/)
  assert.match(document,/img-src data: blob:/)
  assert.doesNotMatch(document,/new Worker/)
  assert.match(document,/<\\\/script> literal/)
  assert.ok(!document.includes('--evil'))
  assert.throws(()=>normalizeSandboxConfig({html:''}))
})

test('沙盒 CSS 文本保留子级选择器、范围查询及嵌入样式的媒体属性',()=>{
  const css='.tile > span {color:blue} @media (width > 250px) {.tile {gap:8px}}'
  const styles=[{css:'.tile {display:grid}',media:'(min-width:200px)'}]
  const html=buildSandboxDocument({prepared:{html:sampleWidget.html,styles,scripts:[],links:[]},css,js:sampleWidget.js,token:'test',theme:{}})
  assert.ok(html.includes(css))
  assert.ok(html.includes('<style media="(min-width:200px)">.tile {display:grid}</style>'))
  assert.match(html,/style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'/)
})

test('微件授权不会随普通整机备份导出或恢复，数据键仍可备份',async()=>{
  const {collectBackupLocal,localKeysForRestore}=await import('../src/backups.mjs')
  const local={'ai-home.widgetContext.widget.grant':'configuration','ai-home.widgetContext.widget':'{"note":"hello"}'}
  const storage={length:2,key:index=>Object.keys(local)[index],getItem:key=>local[key]??null}
  for(const value of [collectBackupLocal(storage,'full'),localKeysForRestore({app:'qijian',kind:'full',data:{local}},'full')]){
    assert.equal(value['ai-home.widgetContext.widget.grant'],undefined)
    assert.equal(value['ai-home.widgetContext.widget'],local['ai-home.widgetContext.widget'])
  }
})
