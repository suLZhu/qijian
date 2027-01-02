// Built-app flow: OpenAI-style tool response → speech HTTP → IndexedDB → audio playback after reload.
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {toResponsesRequest} from '../src/server/subscriptionChat.mjs'

const port = 4189
const origin = 'http://127.0.0.1:'+port
const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'], {stdio:'inherit'})
let browser
const wav = Buffer.alloc(44+64000)
wav.write('RIFF',0); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8)
wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22)
wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28); wav.writeUInt16LE(2,32)
wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(wav.length-44,40)

try {
  for (let i=0;;i++) {
    try { if ((await fetch(origin+'/')).ok) break } catch {}
    assert(i<60&&preview.exitCode===null, 'Voice smoke preview did not start')
    await delay(250)
  }
  const executablePath = process.env.CHROME_BIN || '/usr/bin/google-chrome'
  browser = await puppeteer.launch({ executablePath, headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage()
  await page.setViewport({ width:393,height:852 })
  page.setDefaultTimeout(12000)
  const endpoint = origin+'/voice-fixture/v1'
  const chatRequests = [], speechRequests = [], transcriptionRequests=[], routeErrors = []
  const sse = (...deltas) => deltas.map(delta=>'data: '+JSON.stringify({choices:[{delta}]})+'\n\n').join('')+'data: [DONE]\n\n'
  const spoken = '今晚想听你说晚安。'
  const action = '（晏未晞把手机拿起来）'
  const announcement = '我已经发了一条语音，点开听就好。'
  const fallbackSpoken = '语音失败也请记得晚安。'
  const preservedText = '这条是普通文字，照常显示。'
  const playerSelector = '.qj-message.from .qj-voice-message'
  const listenSelector = playerSelector+' audio'
  const buttonSelector = playerSelector+' .qj-voice-button'
  await page.setRequestInterception(true)
  page.on('request', async request => {
    try {
      if (request.url() === endpoint+'/chat/completions') {
        const body = JSON.parse(request.postData())
        if (body.stream === false) {
          await request.respond({status:200,contentType:'application/json',body:JSON.stringify({choices:[{message:{content:'{}'}}]})})
          return
        }
        chatRequests.push(body)
        const user=body.messages.findLast(message=>message.role==='user')
        const input=typeof user?.content==='string'?user.content:''
        const fail=input.includes('模拟语音供应商失败')
        const plain=input.includes('只回普通文字')
        const usedVoice=body.messages.some(m=>m.role==='tool')
        const call={tool_calls:[{index:0,id:'voice-fixture-call',type:'function',function:{name:'chat_send_voice',
          arguments:JSON.stringify({text:fail?fallbackSpoken:action+'\n'+spoken})}}]}
        const response=plain?sse({content:preservedText})
          :usedVoice?(fail?sse({}):sse({content:spoken+'\n'+announcement,reasoning_content:'单独保留的思考内容。'}))
          :fail?sse(call):sse({content:action},call)
        await request.respond({status:200,contentType:'text/event-stream',body:response})
      } else if (request.url() === endpoint+'/audio/speech') {
        const body=JSON.parse(request.postData())
        speechRequests.push({body,headers:request.headers()})
        if(body.input===fallbackSpoken)await request.respond({status:503,contentType:'application/json',body:'{"error":"test TTS unavailable"}'})
        else await request.respond({status:200,contentType:'application/octet-stream',body:wav})
      } else if(request.url()===endpoint+'/audio/transcriptions') {
        transcriptionRequests.push(request.url())
        await request.respond({status:400,body:'unexpected transcription request'})
      } else await request.continue()
    } catch (error) { routeErrors.push(error.message) }
  })
  await page.evaluateOnNewDocument(endpoint=>{
    if (localStorage.getItem('voice-smoke-initialized')) return
    const id = 'assistant-yanweixi'
    const seed = {
      'ai-home.assistants':[{id,name:'小晏',createdAt:'2020-01-01'}],
      'ai-home.modelConfig':{[id]:{endpoint,model:'fixture-chat'}},
      'ai-home.apiKey':{[id]:'fixture-chat-key'},
      'ai-home.vendors':[{id:'voice-fixture',name:'本地测试语音',endpoint,keys:[{id:'voice-key',value:'fixture-voice-key',enabled:true}]}],
      'ai-home.media.audio':{vendor:'voice-fixture',model:'fixture-tts',voice:'fixture-voice',path:'audio/speech'},
      'ai-home.chatDisplay':{toolsEnabled:true,timeEnabled:false},
    }
    for (const [key,value] of Object.entries(seed)) localStorage.setItem(key,JSON.stringify(value))
    localStorage.setItem('voice-smoke-initialized','1')
  },endpoint)
  const openChat = async()=>{
    await page.waitForSelector('.qj-home-chat-entry')
    await page.click('.qj-home-chat-entry')
    await page.waitForSelector('.qj-compose-input')
  }
  await page.goto(origin+'/',{waitUntil:'domcontentloaded'})
  await openChat()
  await page.type('.qj-compose-input','用语音说晚安')
  await page.click('button[aria-label="发送"]')
  await page.waitForSelector(listenSelector)
  await page.waitForFunction(()=>!document.querySelector('button[aria-label="停止生成"]'))
  assert.equal(chatRequests.length,2)
  assert.ok(chatRequests[0].tools.some(t=>t.function.name==='chat_send_voice'))
  assert.equal(JSON.parse(chatRequests[1].messages.find(m=>m.tool_call_id==='voice-fixture-call').content).ok,true)
  assert.deepEqual(speechRequests.map(r=>r.body),[{model:'fixture-tts',voice:'fixture-voice',input:spoken}])
  assert.equal(speechRequests[0].headers.authorization,'Bearer fixture-voice-key')
  const waitForPersistedVoice = () => page.waitForFunction(async spoken=>{
    // The authoritative chat store is now the chunked IndexedDB, not the
    // retired localStorage mirror. Read the newest committed generation.
    if(localStorage.getItem('ai-home.chatStorage.v1')!=='indexed')return false
    const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('qijian-local-chats',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
    try{
      const table=db.transaction('snapshots','readonly').objectStore('snapshots')
      const get=key=>new Promise((resolve,reject)=>{const req=table.get(key);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
      const manifests=(await Promise.all([get('current'),get('previous')])).filter(Boolean).sort((a,b)=>b.generation-a.generation)
      const latest=manifests[0]
      if(!latest)return false
      const messages=latest.streams? (await Promise.all(latest.streams.flatMap(stream=>stream.refs.filter(ref=>!ref.cold).map(ref=>get(ref.key))))).flatMap(chunk=>chunk?.messages||[]):Object.values(latest.conversations||{}).flatMap(list=>list.flatMap(c=>c.messages||[]))
      return messages.some(message=>message.role==='assistant'&&message.content===''&&message.attachments?.some(a=>a.assetId&&a.type==='audio/wav'&&!a.dataUrl&&a.voiceTranscript===spoken))
    }finally{db.close()}
  },{},spoken)
  const verifyHiddenTranscript = async(index=0)=>{
    const player=(await page.$$(playerSelector))[index]
    const message=await player.evaluateHandle(el=>el.closest('.qj-message'))
    assert.equal(await message.evaluate(el=>el.querySelector('.qj-voice-transcript')),null)
    const transcriptToggle=await message.$('button[aria-expanded="false"]')
    assert(transcriptToggle,'Expected an explicit saved-transcript toggle')
    assert.equal(await transcriptToggle.evaluate(el=>el.getAttribute('aria-label')),'转文字')
    const visible=await message.evaluate(el=>el.innerText)
    assert(!visible.includes(spoken)&&!visible.includes(action)&&!visible.includes(announcement),'Voice duplicated its spoken transcript or preamble')
    assert((await message.evaluate(el=>el.querySelector('details.reasoning')?.textContent))?.includes('单独保留的思考内容。'),'Voice suppressed separate reasoning')
    await transcriptToggle.click()
    await page.waitForFunction((el,spoken)=>el.querySelector('.qj-voice-transcript')?.textContent.trim()===spoken,{},message,spoken)
    const hide=await message.$('button[aria-expanded="true"]')
    assert(hide)
    assert.equal(await hide.evaluate(el=>el.getAttribute('aria-label')),'收起文字')
    await hide.click()
    await page.waitForFunction(el=>!el.querySelector('.qj-voice-transcript'),{},message)
  }
  const verifyPlayback = async(index=0)=>{
    await page.waitForFunction(({playerSelector,index})=>{
      const player=document.querySelectorAll(playerSelector)[index]
      return player?.querySelector('audio')?.src.startsWith('blob:')&&player.querySelector('.qj-voice-duration')?.textContent==='4″'
    },{},{playerSelector,index})
    const player = (await page.$$(playerSelector))[index]
    const button = await player.$('button')
    const stats = await player.evaluate(el=>{
      const audio=el.querySelector('audio'),button=el.querySelector('button')
      const {width,height}=button.getBoundingClientRect()
      return {width,height,nativeControls:audio.controls,hidden:audio.hidden,paused:audio.paused,inBubble:!!el.closest('.qj-ai-bubble'),outsideBubble:!!el.closest('.qj-message-attachment')}
    })
    assert(stats.inBubble&&!stats.outsideBubble,'Voice bar is not inside the assistant bubble')
    assert(!stats.nativeControls&&stats.hidden&&stats.paused,'Native player is visible or started without a click')
    assert(stats.height>=44&&stats.height<=48&&stats.width>=160&&stats.width<=166,'Flower Notes voice bar exceeds approved frog-player dimensions: '+JSON.stringify(stats))
    await button.click()
    await page.waitForFunction(el=>!el.querySelector('audio').paused&&el.querySelector('button').getAttribute('aria-label')?.startsWith('暂停'),{},player)
    const duration = await player.$eval('audio',async audio=>{
      const decoded=await fetch(audio.src)
      if(decoded.headers.get('content-type')!=='audio/wav')throw Error('Wrong persisted audio MIME')
      return audio.duration
    })
    assert.equal(duration,4,'Voice bytes did not decode')
    await button.focus()
    await page.keyboard.press('Space')
    await page.waitForFunction(el=>el.querySelector('audio').paused&&el.querySelector('button').getAttribute('aria-label')?.startsWith('播放'),{},player)
  }
  await waitForPersistedVoice()
  await verifyHiddenTranscript()
  await verifyPlayback()
  // Reproduce a restart with a deliberately stale legacy snapshot. The
  // committed dedicated chat store must remain the authoritative source.
  await page.evaluateOnNewDocument(()=>{
    const key = 'ai-home.local.state'
    const stale = JSON.parse(localStorage.getItem(key)||'{}')
    for (const conv of Object.values(stale.conversations||{}).flat()) {
      for (const message of conv.messages||[]) if (message.role==='assistant') delete message.attachments
    }
    localStorage.setItem(key,JSON.stringify(stale))
  })
  await page.reload({waitUntil:'domcontentloaded'})
  await openChat()
  try { await verifyHiddenTranscript(); await verifyPlayback() } catch (error) {
    const actual = await page.evaluate(() => ({
      audio: [...document.querySelectorAll('audio')].map(el=>el.src),
      text: document.querySelector('.qj-chat')?.innerText?.slice(0,420),
      conversations: localStorage.getItem('ai-home.conversations'),
      active: localStorage.getItem('ai-home.activeConversationIds'),
    }))
    throw new Error('Voice did not survive page reload: '+JSON.stringify(actual),{cause:error})
  }
  assert.equal(speechRequests.length,1,'Reload should not resynthesize voice')
  await page.type('.qj-compose-input','再发一次语音')
  await page.click('button[aria-label="发送"]')
  await page.waitForFunction(selector=>document.querySelectorAll(selector).length===2,{},buttonSelector)
  await verifyPlayback(1)
  const [first,second] = await page.$$(buttonSelector)
  await first.click()
  await page.waitForFunction(selector=>[...document.querySelectorAll(selector)].map(a=>a.paused).join(',')==='false,true',{},listenSelector)
  await second.click()
  await page.waitForFunction(selector=>[...document.querySelectorAll(selector)].map(a=>a.paused).join(',')==='true,false',{},listenSelector)
  assert.equal(speechRequests.length,2)
  assert(chatRequests[2].messages.some(message=>message.role==='assistant'&&message.content===spoken),'Next chat turn lost voice-only dialogue context')
  // GPT subscription adapter receives the exact browser-generated next-turn
  // request; voice history is text, never a stray function result or binary.
  const nextSubscription=toResponsesRequest(chatRequests[2])
  assert(nextSubscription.input.some(row=>row.role==='assistant'&&row.content?.some(part=>part.type==='output_text'&&part.text.includes(spoken))))
  assert(!nextSubscription.input.some(row=>row.type==='function_call'||row.type==='function_call_output'))
  assert(nextSubscription.input.every(row=>row.content?.length&&row.content.every(part=>typeof part.text==='string'&&part.text.length>0)))

  await page.type('.qj-compose-input','模拟语音供应商失败')
  await page.click('button[aria-label="发送"]')
  await page.waitForFunction(expected=>[...document.querySelectorAll('.qj-message.from .rich-text')].some(el=>el.textContent.includes(expected)&&el.textContent.includes('语音没发成')),{},fallbackSpoken)
  assert.equal(await page.$$(playerSelector).then(rows=>rows.length),2,'Failed synthesis produced a voice bar')
  assert.equal(speechRequests.length,3)
  await page.type('.qj-compose-input','只回普通文字')
  await page.click('button[aria-label="发送"]')
  await page.waitForFunction(expected=>[...document.querySelectorAll('.qj-message.from .rich-text')].some(el=>el.textContent.trim()===expected),{},preservedText)
  assert.equal(speechRequests.length,3)
  assert.deepEqual(transcriptionRequests,[],'Saved transcripts may not trigger ASR')
  assert.deepEqual(routeErrors,[])
  console.log('Voice-only delivery, opt-in saved transcript, replay/reload, fallback and ordinary text passed')
} finally {
  if(browser) await browser.close()
  preview.kill('SIGTERM')
}
