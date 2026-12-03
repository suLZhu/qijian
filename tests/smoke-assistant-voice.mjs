// Built-app flow: OpenAI-style tool response → speech HTTP → IndexedDB → audio playback after reload.
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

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
  const chatRequests = [], speechRequests = [], routeErrors = []
  const sse = delta => 'data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n\n'
  const spoken = '今晚想听你说晚安。'
  const playerSelector = '.qj-message.from .qj-voice-message'
  const listenSelector = playerSelector+' audio'
  const buttonSelector = playerSelector+' button'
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
        const response = body.messages.some(m=>m.role==='tool') ? {}
          : {tool_calls:[{index:0,id:'voice-fixture-call',type:'function',function:{name:'chat_send_voice',arguments:JSON.stringify({text:spoken})}}]}
        await request.respond({status:200,contentType:'text/event-stream',body:sse(response)})
      } else if (request.url() === endpoint+'/audio/speech') {
        speechRequests.push({body:JSON.parse(request.postData()),headers:request.headers()})
        await request.respond({status:200,contentType:'application/octet-stream',body:wav})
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
  const waitForPersistedVoice = () => page.waitForFunction(()=>Object.values(JSON.parse(localStorage.getItem('ai-home.conversations')||'{}')).flat().some(conversation=>conversation.messages.some(message=>message.role==='assistant'&&message.content===''&&message.attachments?.some(a=>a.assetId&&a.preview==='/api/attachments/'+a.assetId&&a.type==='audio/wav'&&!a.dataUrl))))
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
    assert(stats.height>=32&&stats.height<=40&&stats.width>=96&&stats.width<=120,'Voice bar exceeds compact dimensions: '+JSON.stringify(stats))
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
  await verifyPlayback()
  // Reproduce a process restart after the conversation mirror is committed but
  // before the debounced local snapshot write has captured the new attachment.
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
  try { await verifyPlayback() } catch (error) {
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
  assert.deepEqual(routeErrors,[])
  console.log('Assistant voice tool, compact in-bubble controls, saved playback, reload and exclusive playback passed')
} finally {
  if(browser) await browser.close()
  preview.kill('SIGTERM')
}
