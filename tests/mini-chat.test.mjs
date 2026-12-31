import test from 'node:test'
import assert from 'node:assert/strict'
import {miniChatAvatar,miniChatSnapshot} from '../src/miniChat.mjs'

test('desktop mini chat is a bounded visual projection, not a transcript or tools export',()=>{
  const initial=Array.from({length:41},(_,n)=>({role:'assistant',content:'message-'+n,reasoning:'not for overlay',toolRunId:'secret metadata'}))
  const rows=miniChatSnapshot({messages:[...initial,
    {role:'user',content:'secret',privacyLevel:'L3_intimate'},
    {role:'assistant',content:'not real',nonFactual:true},
    {role:'assistant',content:'automated',taskRunId:'internal'},
    {role:'system',content:'system prompt'},
    {role:'user',content:'',attachments:[{dataUrl:'hidden attachment'}]},
    {role:'assistant',content:'hi ![照片](https://internal.example/image.png)<tool_calls>hidden tool data</tool_calls>'},
    {role:'user',content:'z'.repeat(1700)},
  ]})
  assert.equal(rows.length,16)
  assert.equal(rows.at(-1).text.length,1600)
  assert.deepEqual(rows.slice(-3,-1),[{role:'user',text:'[附件]'},{role:'assistant',text:'hi [图片]'}])
  assert(!/secret|not for overlay|automated|message-0|system prompt|hidden/.test(JSON.stringify(rows)))
})

test('desktop mini chat rejects missing, archived and protected conversations',()=>{
  assert.equal(miniChatSnapshot(),null)
  assert.equal(miniChatSnapshot({archived:true,messages:[]}),null)
  assert.equal(miniChatSnapshot({privacyLevel:'L3_intimate',messages:[]}),null)
  assert.deepEqual(miniChatSnapshot({messages:[]}),[])
})

test('desktop mini chat displays mapped stickers and bounded explicit image attachments',()=>{
  const asset='92dfefbb-2a30-4a7e-afaa-bfea039257da', inline='data:image/gif;base64,R0lGODlh'
  const seen=[]
  const rows=miniChatSnapshot({messages:[
    {role:'assistant',content:'猜猜看 ![思考](思考) ![普通照片](https://site.example/photo.png)'},
    {role:'assistant',privacyLevel:'L3_intimate',content:'![思考](思考)'},
    {role:'user',attachments:[{name:'图片表情',sticker:true,type:'image/gif',assetId:asset,size:9},
      {name:'普通照片',type:'image/gif',assetId:'cccccccc-cccc-cccc-cccc-cccccccccccc',size:9}]},
    {role:'user',attachments:[{name:'贴纸',sticker:true,type:'image/gif',dataUrl:inline}]},
  ]},undefined,id=>{seen.push(id);return inline})
  assert.equal(rows.length,3)
  assert.equal(rows[0].text,'猜猜看  [图片]')
  assert.equal(rows[0].stickers[0].alt,'思考')
  assert.match(rows[0].stickers[0].src,/^https:\/\//)
  assert.equal(rows[1].stickers[0].src,inline)
  assert.equal(rows[2].text,'')
  assert.equal(rows[2].stickers[0].src,inline)
  assert.deepEqual(seen,[asset])
  assert(!JSON.stringify(rows).includes('site.example'))
})

test('desktop overlay gives the newest stickers priority and keeps its payload small',()=>{
  const content='![思考](思考)'
  const rows=miniChatSnapshot({messages:Array.from({length:16},()=>({role:'assistant',content}))})
  assert.equal(rows.filter(row=>row.stickers).length,6)
  assert.equal(rows[9].text,'[图片]')
  assert.equal(rows[10].stickers.length,1)
})

test('desktop mini chat avatar accepts only bounded local raster profile images',()=>{
  const avatar='data:image/jpeg;base64,AAAA'
  assert.equal(miniChatAvatar(avatar),avatar)
  for(const value of [null,'https://example.org/avatar.png','data:image/svg+xml;base64,AAAA','data:image/jpeg;base64,'+'A'.repeat(410000),'data:image/png;base64,<bad>']){
    assert.equal(miniChatAvatar(value),'')
  }
})

test('小窗忙时排队口径统一：JS 进连续队列回 queued，Java 忙时不禁用发送', async () => {
  const { readFileSync } = await import('node:fs')
  const app = readFileSync('src/App.tsx', 'utf8')
  assert.match(app, /enqueuePendingFor\(owner,id,text,\[\],null,\{preserveDraft:true,intentSource:'mini-chat'\}\),busy,queued:true/)
  const java = readFileSync('android/app/src/main/java/com/sulzhu/aihome/GenerationDesktopBubble.java', 'utf8')
  assert.match(java, /sendButton\.setEnabled\(!submitting\);/)
  assert.doesNotMatch(java, /setEnabled\(!busy/)
  assert.match(java, /已排队，对方回完一起接住/)
})
