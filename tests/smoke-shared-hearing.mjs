// Actual built-app chat recorder and phone call both use the same assistant's
// speech recognition config without the legacy passive-listening toggle.
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
const port=4201,origin='http://127.0.0.1:'+port,owner='assistant-yanweixi'
const outDir=process.env.QIJIAN_SMOKE_OUT_DIR
const preview=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort',...(outDir?['--outDir',outDir]:[])],{stdio:'inherit'})
const wav=Buffer.alloc(44+16000)
wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8)
wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32)
wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40)
const text1='第一段录音已识别',text2='电话的录音已识别'
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&preview.exitCode===null,'Vite did not start')
    await delay(200)
  }
  browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:[
    '--no-sandbox','--disable-dev-shm-usage','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required'
  ]})
  const page=await browser.newPage();await page.setViewport({width:360,height:820});page.setDefaultTimeout(14000)
  const recognition=[],turns=[],speeches=[],issues=[]
  page.on('pageerror',error=>issues.push(error.message))
  await page.setRequestInterception(true)
  page.on('request',async req=>{
    const path=new URL(req.url()).pathname
    try{
      if(path==='/io/v1/audio/transcriptions'){
        const payload=await req.fetchPostData()
        recognition.push({headers:req.headers(),payload})
        await delay(650) // Message must be visible before transcription returns.
        return req.respond({status:200,contentType:'application/json',body:JSON.stringify({text:recognition.length===1?text1:text2})})
      }
      if(path==='/io/v1/audio/speech'){
        speeches.push(JSON.parse(req.postData()))
        return req.respond({status:200,contentType:'audio/wav',body:wav})
      }
      if(path==='/chat/v1/chat/completions'){
        const body=JSON.parse(req.postData())
        if(!body.stream)return req.respond({status:200,contentType:'application/json',body:'{"choices":[{"message":{"content":"{}"}}]}'})
        turns.push(body)
        return req.respond({status:200,contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content:'我听见了。'}}]})+'\n\ndata: [DONE]\n\n'})
      }
      return req.continue()
    }catch(error){issues.push(error.message);await req.abort().catch(()=>{})}
  })
  await page.evaluateOnNewDocument(({origin,owner})=>{
    if(window.top!==window)return
    // The fake microphone supplies real encoded bytes. Simulate a quiet
    // input that never crosses the phone's automatic turn threshold.
    if(window.AnalyserNode){
      AnalyserNode.prototype.getFloatTimeDomainData=function(array){array.fill(0.006)}
    }
    if(localStorage.getItem('qj-shared-hearing'))return
    const vendor={id:'speech',name:'识别测试商',endpoint:origin+'/io/v1',keys:[{id:'stt',value:'speech-fixture-key'}]}
    const entries={
      'ai-home.assistants':[{id:owner,name:'助手甲',createdAt:'2026-01-01'}],
      'ai-home.vendors':[vendor],
      'ai-home.modelConfig':{[owner]:{endpoint:origin+'/chat/v1',model:'chat-fixture'}},
      'ai-home.apiKey':{[owner]:'chat-fixture-key'},
      ['ai-home.hearing.'+owner]:{vendor:vendor.id,model:'speech-recognizer',path:'audio/transcriptions',mode:'transcribe',language:'ja',prompt:'音声試験'},
      ['ai-home.hearing.enabled.'+owner]:false,
      'ai-home.media.audio':{vendor:vendor.id,model:'speech-output',voice:'sample',path:'audio/speech'},
      'ai-home.chatDisplay':{toolsEnabled:false,timeEnabled:false},
    }
    for(const [k,v] of Object.entries(entries))localStorage.setItem(k,JSON.stringify(v))
    localStorage.setItem('qj-shared-hearing','1')
  },{origin,owner})
  await page.goto(origin,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('.qj-home-chat-entry');await page.click('.qj-home-chat-entry')
  await page.click('button[aria-label="语音输入"]');await page.waitForSelector('button[aria-label="按住说话"]');await page.evaluate(()=>document.querySelector('button[aria-label="按住说话"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})));await page.waitForSelector('.qj-compose-wave');await delay(380)
  await page.click('button[aria-label="停止录音"]')
  await page.waitForFunction(()=>[...document.querySelectorAll('.qj-compose-recorder button')].some(b=>b.textContent.trim()==='发送'))
  await page.evaluate(()=>[...document.querySelectorAll('.qj-compose-recorder button')].find(b=>b.textContent.trim()==='发送').click())
  await page.waitForSelector('.qj-message.mine .qj-voice-message')
  assert.equal(turns.length,0)
  assert.equal(await page.$$eval('.qj-message.mine',rows=>rows.length),1)
  await page.waitForFunction(()=>document.querySelector('.qj-message.from')?.textContent.includes('我听见了'))
  assert.equal(turns.length,1)
  assert.match(turns[0].messages.filter(m=>m.role==='user').at(-1)?.content,new RegExp(text1))
  assert.equal(turns[0].messages.filter(m=>m.role==='user').length,1,'语音不能被模型收到两次')
  assert.equal(await page.$$eval('.qj-message.mine',rows=>rows.length),1,'画面也不得重复发一条')
  assert(await page.$('.qj-message.mine .qj-voice-message button[aria-expanded=false]'))
  await page.click('.qj-topbar button[aria-label="打开小手机"]')
  await page.click('.phone-launcher-dock button[aria-label="通话"]')
  await page.waitForSelector('button[aria-label="发起通话"]');await page.click('button[aria-label="发起通话"]')
  await page.waitForFunction(()=>[...document.querySelectorAll('.voice-call button')].some(button=>button.textContent.trim()==='说完了'))
  await delay(500)
  assert.equal(recognition.length,1,'低音量录音应等待用户手动结束')
  await page.evaluate(()=>[...document.querySelectorAll('.voice-call button')].find(button=>button.textContent.trim()==='说完了').click())
  await page.waitForFunction(()=>document.querySelector('.voice-call')?.textContent.includes('正在播放回复'))
  assert.equal(recognition.length,2)
  assert.deepEqual(recognition.map(r=>r.headers.authorization),['Bearer speech-fixture-key','Bearer speech-fixture-key'])
  assert(recognition.every(row=>row.payload.includes('speech-recognizer')&&row.payload.includes('filename=')&&/multipart\/form-data/.test(row.headers['content-type'])))
  assert(recognition.every(row=>/name="language"\r\n\r\nja/.test(row.payload)&&/name="prompt"\r\n\r\n音声試験/.test(row.payload)))
  assert.equal(turns.length,2)
  assert.match(turns[1].messages.filter(m=>m.role==='user').at(-1)?.content,new RegExp(text2))
  assert.equal(turns[1].messages.filter(m=>m.role==='user'&&m.content.includes(text1)).length,1,'已识别语音应保留在后续上下文')
  assert.deepEqual(speeches,[{model:'speech-output',voice:'sample',input:'我听见了。'}])
  await page.click('button[aria-label="关闭通话"]')
  assert.deepEqual(issues,[])
  console.log('Same configured recognition provider transcribed chat voice and phone voice, preserved audio/history, and played a call reply')
}finally{await browser?.close();preview.kill()}
