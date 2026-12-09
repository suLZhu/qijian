import test from 'node:test'
import assert from 'node:assert/strict'
import {messageWithVision,stableAttachmentReference,visionPartForAttachment,historyVisionMessageIndexes,historicalMessageWithoutVision} from '../src/visionAttachments.mjs'

test('image sticker data URL is actually sent as image_url', async()=>{
  const url='data:image/webp;base64,AAAA'
  const result=await messageWithVision('user','这个呢？',[{name:'图片表情1.webp',type:'image/webp',dataUrl:url}],async()=>{throw Error('should not fetch')})
  assert.equal(result.content[1].image_url.url,url)
  assert.equal(result.content[0].text,'这个呢？')
})
test('history rehydrates stable asset instead of only its filename',async()=>{
  const url='data:image/png;base64,AA=='
  const oldFileReader=globalThis.FileReader
  globalThis.FileReader=class {readAsDataURL(){this.result=url;this.onload()}}
  try{
    const msg=await messageWithVision('user','看上次的图',[{name:'test.png',type:'image/png',assetId:'image-123'}],async path=>{
      assert.equal(path,'/api/attachments/image-123')
      return {ok:true,blob:async()=>({size:123,type:'image/png'})}
    })
    assert.equal(msg.content[1].image_url.url,url)
  }finally{globalThis.FileReader=oldFileReader}
})
test('missing image bytes emit explicit missing-content warning, not a claim of seeing image',async()=>{
  const msg=await messageWithVision('user','看图',[{name:'lost.gif',type:'image/gif'}],async()=>{throw Error('unexpected')})
  assert.match(msg.content,/图片原始数据已丢失/)
  assert.match(msg.content,/请勿猜测/)
})
test('stable reference excludes stale blob URLs',()=>{
  assert.equal(stableAttachmentReference({preview:'blob:123'}),'')
  assert.equal(stableAttachmentReference({assetId:'a1'}),'/api/attachments/a1')
})


test('history vision budget keeps only newest image message',()=>{
  const messages=[
    {role:'user',content:'旧图',attachments:[{name:'old.png',type:'image/png'}]},
    {role:'assistant',content:'看到了'},
    {role:'user',content:'新图',attachments:[{name:'new.png',type:'image/png'}]},
  ]
  assert.deepEqual([...historyVisionMessageIndexes(messages,1)],[2])
})

test('older image history becomes a lightweight textual marker',()=>{
  const out=historicalMessageWithoutVision({role:'user',content:'之前这张',attachments:[{name:'huge.png',type:'image/png'}]})
  assert.equal(out.role,'user')
  assert.match(String(out.content),/较早图片未重复发送/)
  assert.match(String(out.content),/huge\.png/)
})

test('pure image has no blank text element, JPEG alias normalizes and unsupported formats explain failure',async()=>{
 const photo={type:'image/jpg',name:'photo.jpg',dataUrl:'data:image/jpg;base64,AAAA'}
 const result=await messageWithVision('user','',[photo],()=>{throw Error('embedded data should not be fetched')})
 assert.deepEqual(result.content,[{type:'image_url',image_url:{url:'data:image/jpeg;base64,AAAA'}}])
 const missing=await messageWithVision('user','',[{type:'image/heic',name:'test.heic'}],()=>{throw Error()})
 assert.match(missing.content,/图片格式不受支持.*test\.heic/)
})

test('history prefers an embedded thumbnail and caches successful stable fetches by chat only', async()=>{
  const {createHistoryVisionCache,historicalMessageWithVision}=await import('../src/visionAttachments.mjs')
  const url='data:image/png;base64,AA=='
  let now=0, reads=0
  const cache=createHistoryVisionCache({ttlMs:10,now:()=>now})
  const previous=globalThis.FileReader
  globalThis.FileReader=class {readAsDataURL(){this.result=url;this.onload()}}
  const item={role:'user',content:'看看',attachments:[{type:'image/png',assetId:'asset'}]}
  const opts={scope:'assistant/one',cache,fetchAttachment:async()=>{
    reads++;return new Response(new Blob(['bytes'],{type:'image/png'}))
  }}
  try{
    assert.equal((await historicalMessageWithVision({...item,attachments:[{...item.attachments[0],thumbnail:url}]},opts)).message.content[1].image_url.url,url)
    assert.equal(reads,0)
    for(let i=0;i<2;i++)assert.equal((await historicalMessageWithVision(item,opts)).message.content[1].image_url.url,url)
    assert.equal(reads,1)
    await historicalMessageWithVision(item,{...opts,scope:'assistant/two'})
    assert.equal(reads,2)
    now=11
    await historicalMessageWithVision(item,opts)
    assert.equal(reads,3)
  }finally{globalThis.FileReader=previous}
})

test('missing and timed-out history get distinct upstream/UI warnings; successful siblings survive',async()=>{
  const {historicalMessageWithVision}=await import('../src/visionAttachments.mjs')
  const url='data:image/png;base64,AA=='
  let signal
  const out=await historicalMessageWithVision({role:'user',content:'上次这张',attachments:[
    {type:'image/png',preview:url},
    {type:'image/jpeg',assetId:'slow'},
  ]},{timeoutMs:8,fetchAttachment:async(_path,s)=>{signal=s;return new Promise(()=>{})}})
  assert.equal(signal.aborted,true)
  assert.match(out.message.content[0].text,/历史图片读取状态：历史图片读取超时.*请明确告知用户/)
  assert.equal(out.message.content[1].image_url.url,url)
  assert.match(out.notice,/读取超时.*已跳过/)
  const missing=await historicalMessageWithVision({role:'user',content:'上次那张',attachments:[{type:'image/jpeg',assetId:'gone'}]},{
    fetchAttachment:async()=>new Response(null,{status:404})
  })
  assert.match(missing.message.content,/历史图片文件不可用.*不要猜测/)
  assert.match(missing.notice,/文件不可用，已切换纯文本/)
})

test('stopping the parent send aborts historical image work without returning a degraded request',async()=>{
  const {historicalMessageWithVision}=await import('../src/visionAttachments.mjs')
  const stop=new AbortController()
  let signal
  const p=historicalMessageWithVision({role:'user',attachments:[{type:'image/png',assetId:'pending'}]},{
    signal:stop.signal, fetchAttachment:async(_path,s)=>{signal=s;return new Promise(()=>{})}
  })
  stop.abort(new Error('cancelled turn'))
  assert.equal(signal.aborted,true)
  await assert.rejects(p,/cancelled turn/)
})

test('on-device thumbnails supply old images without the original and respect scope and expiry', async()=>{
  const {createHistoryVisionCache,historicalMessageWithVision}=await import('../src/visionAttachments.mjs')
  const message={role:'user',content:'这张图',attachments:[{type:'image/png',assetId:'one'}]}
  const url='data:image/webp;base64,AAAA'
  let reads=0,originals=0,fresh=true
  const opts={scope:'assistant/session-one',cache:createHistoryVisionCache(),
    async readThumbnail(scope,ref){
      reads++
      assert.equal(ref,'/api/attachments/one')
      if(fresh&&scope==='assistant/session-one')return url
      return ''
    },
    async fetchAttachment(){originals++;return new Response(null,{status:404})},
  }
  const cached=await historicalMessageWithVision(message,opts)
  assert.equal(cached.message.content[1].image_url.url,url)
  assert.equal(originals,0)
  const other=await historicalMessageWithVision(message,{...opts,scope:'assistant/session-two'})
  assert.match(other.notice,/历史图片文件不可用/)
  fresh=false
  const expired=await historicalMessageWithVision(message,opts)
  assert.match(expired.notice,/历史图片文件不可用/)
  assert.equal(reads,3)
  assert.equal(originals,2)
})
