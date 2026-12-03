// Production app path: selected assistant → saved Voice ID or global fallback → official request shape.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import puppeteer from 'puppeteer-core'

const origin='http://127.0.0.1:4193', endpoint=origin+'/tts-chat-fixture/v1'
const preview=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4193','--strictPort'],{stdio:'inherit'})
const first='assistant-yanweixi', second='assistant-yanshuo'
const sample=Buffer.alloc(44+8000)
sample.write('RIFF',0);sample.writeUInt32LE(sample.length-8,4);sample.write('WAVEfmt ',8)
sample.writeUInt32LE(16,16);sample.writeUInt16LE(1,20);sample.writeUInt16LE(1,22)
sample.writeUInt32LE(8000,24);sample.writeUInt32LE(16000,28);sample.writeUInt16LE(2,32);sample.writeUInt16LE(16,34)
sample.write('data',36);sample.writeUInt32LE(sample.length-44,40)
const calls=[]
let browser
try {
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&preview.exitCode===null,'TTS test preview unavailable');await delay(200)
  }
  browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await page.setViewport({width:365,height:800})
  page.setDefaultTimeout(14000)
  const cors={'access-control-allow-origin':origin,'access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'xi-api-key, content-type'}
  await page.setRequestInterception(true)
  page.on('request',async request=>{
    try {
      const url=new URL(request.url())
      if(request.url()===endpoint+'/chat/completions'){
        const body=JSON.parse(request.postData())
        if(body.stream===false){await request.respond({status:200,contentType:'application/json',body:'{"choices":[{"message":{"content":"{}"}}]}'});return}
        const delta=body.messages.some(m=>m.role==='tool') ? {content:'语音条已发送。今晚见！'} :
          {tool_calls:[{index:0,id:'tts-voice',type:'function',function:{name:'chat_send_voice',arguments:JSON.stringify({text:'*挥手* 今晚见！（轻声）🙂'})}}]}
        await request.respond({status:200,contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n\n'})
      }else if(url.hostname==='api.elevenlabs.io'){
        if(request.method()==='OPTIONS'){await request.respond({status:204,headers:cors});return}
        calls.push({path:url.pathname,method:request.method(),key:request.headers()['xi-api-key'],authorization:request.headers().authorization,body:JSON.parse(request.postData())})
        await request.respond({status:200,contentType:'audio/wav',headers:cors,body:sample})
      } else await request.continue()
    }catch(error){console.error(error);try{await request.abort()}catch{}}
  })
  await page.evaluateOnNewDocument(({endpoint,first,second})=>{
    if(localStorage.getItem('tts-preset-smoke-seeded'))return
    const rows=[[first,'测试甲'],[second,'测试乙']]
    const values={
      'ai-home.assistants':rows.map(([id,name])=>({id,name,createdAt:'2020-01-01'})),
      'ai-home.modelConfig':Object.fromEntries(rows.map(([id])=>[id,{endpoint,model:'fixture-chat'}])),
      'ai-home.apiKey':Object.fromEntries(rows.map(([id])=>[id,'credential-fixture-only'])),
      'ai-home.chatDisplay':{toolsEnabled:true,timeEnabled:false},
      'ai-home.media.audio':{provider:'elevenlabs',elevenLabs:{voiceId:'global-voice-id'}},
    }
    for(const [key,value] of Object.entries(values))localStorage.setItem(key,JSON.stringify(value))
    localStorage.setItem('ai-home.speech.elevenlabs-key','elevenlabs-test-value-not-real')
    localStorage.setItem('ai-home.assistant.voice-id.'+encodeURIComponent(first),'only-first-voice')
    localStorage.setItem('tts-preset-smoke-seeded','yes')
  },{endpoint,first,second})
  await page.goto(origin,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('.qj-home-chat-entry')
  await page.click('.qj-home-chat-entry')
  const sendVoice=async()=>{
    await page.waitForSelector('.qj-compose-input')
    await page.type('.qj-compose-input','发条语音')
    await page.click('button[aria-label="发送"]')
    await page.waitForSelector('.qj-message.from .qj-voice-message audio')
    await page.waitForFunction(()=>!document.querySelector('button[aria-label="停止生成"]'))
    assert.equal(await page.$eval('.qj-message.from .qj-ai-bubble',node=>node.querySelector('.rich-text')?.textContent||''),'')
    assert.equal(await page.$('.qj-voice-transcript'),null)
  }
  await sendVoice()
  await page.$$eval('.qj-chat-switch button',items=>items.find(button=>button.textContent.trim()==='测试乙').click())
  await page.waitForFunction(()=>document.querySelector('.qj-chat-switch button[aria-pressed="true"]')?.textContent.trim()==='测试乙')
  await sendVoice()
  assert.deepEqual(calls,['only-first-voice','global-voice-id'].map(voice=>({
    path:'/v1/text-to-speech/'+voice,method:'POST',key:'elevenlabs-test-value-not-real',
    authorization:undefined,body:{text:'今晚见！',model_id:'eleven_flash_v2_5'},
  })))
  console.log('ElevenLabs request shape, role override, global fallback and cleaned voice-only playback assets passed')
} finally {
  await browser?.close()
  preview.kill('SIGTERM')
}
