// Built-app flow: OpenAI-style tool response → speech HTTP → IndexedDB → audio playback after reload.
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const port = 4189
const origin = 'http://127.0.0.1:'+port
const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'], {stdio:'inherit'})
let browser
const wav = Buffer.alloc(44+1600)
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
  const listenSelector = 'audio[aria-label="播放语音消息"]'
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
  const verifyPlayback = async()=>{
    await page.waitForFunction(selector=>document.querySelector(selector)?.src.startsWith('blob:'),{},listenSelector)
    const duration = await page.$eval(listenSelector,async audio=>{
      if(!audio.controls) throw Error('Missing playback controls')
      const decoded = await fetch(audio.src)
      if(decoded.headers.get('content-type')!=='audio/wav') throw Error('Wrong persisted audio MIME')
      await audio.play()
      audio.pause()
      return audio.duration
    })
    assert(duration>0,'Voice bytes did not decode')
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
  assert.deepEqual(routeErrors,[])
  console.log('Assistant voice tool, saved playback and reload passed')
} finally {
  if(browser) await browser.close()
  preview.kill('SIGTERM')
}
