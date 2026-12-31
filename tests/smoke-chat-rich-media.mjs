// Built app: real chat send → mocked model tool → mocked image gateway → app
// attachment store and reload; separately exercise HTML, table and code paint.
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {sandboxAuthorFrame} from './sandbox-proxy.mjs'

const port=4196
const origin='http://127.0.0.1:'+port
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jv9sAAAAASUVORK5CYII='
const preview=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&preview.exitCode===null,'Vite preview failed')
    await delay(250)
  }
  browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
  const page=await browser.newPage();await page.setViewport({width:360,height:820})
  page.setDefaultTimeout(14000)
  const draws=[],issues=[],imageTools=[],enabledChatTools=[],voiceFallbackRequests=[]
  const rich=['| 项目 | 值 |','| --- | --- |','| 咖啡 | 28 |','','<span style="color:teal">这段变色</span>','','```js','const n = 9;','```','','```html','<style>h1{color:teal;background-image:url(/preview-forbidden)}</style><h1>可视化卡片</h1><script>throw Error("sandbox escaped")</script>','```'].join('\n')
  const sse=(...chunks)=>chunks.map(delta=>'data: '+JSON.stringify({choices:[{delta}]})+'\n\n').join('')+'data: [DONE]\n\n'
  page.on('pageerror',error=>issues.push(error.message))
  await page.setRequestInterception(true)
  page.on('request',async request=>{
    const path=new URL(request.url()).pathname
    try{
      if(path==='/preview-forbidden'){issues.push('unsafe preview attempted network');return request.abort()}
      if(path==='/mock-image/v1/images/generations'){
        draws.push({auth:request.headers().authorization,payload:JSON.parse(request.postData())})
        return request.respond({status:200,contentType:'application/json',body:JSON.stringify({data:[{b64_json:png}]})})
      }
      if(path!=='/mock-chat/v1/chat/completions')return request.continue()
      const body=JSON.parse(request.postData())
      if(!body.stream)return request.respond({status:200,contentType:'application/json',body:'{"choices":[{"message":{"content":"{}"}}]}'})
      const tool=body.messages.find(m=>m.role==='tool'&&m.tool_call_id==='paint-tool')
      const text=String(body.messages.findLast(m=>m.role==='user')?.content||'')
      let answer=''
      enabledChatTools.push(body.tools?.map(t=>t.function.name)||[])
      if(tool){imageTools.push(JSON.parse(tool.content));answer=sse({})}
      else if(text.includes('生成一张图'))answer=sse({tool_calls:[{index:0,id:'paint-tool',type:'function',function:{name:'chat_send_image',arguments:JSON.stringify({prompt:'蓝色小猫'})}}]})
      else if(text.includes('当前未配置可用的听觉识别能力')){voiceFallbackRequests.push(text);answer=sse({content:'这段语音没听清，可以换成文字再说一次。'})}
      else answer=sse({content:rich})
      await request.respond({status:200,contentType:'text/event-stream',body:answer})
    }catch(error){issues.push(error.message);await request.abort().catch(()=>{})}
  })
  await page.evaluateOnNewDocument(origin=>{
    if(window.top!==window||localStorage.getItem('rich-smoke-initialized'))return
    const id='assistant-yanweixi'
    const seed={
      'ai-home.assistants':[{id,name:'助手甲',createdAt:'2026-01-01'}],
      'ai-home.modelConfig':{[id]:{endpoint:origin+'/mock-chat/v1',model:'chat-test'}},
      'ai-home.apiKey':{[id]:'mock-chat-key'},
      'ai-home.vendors':[{id:'paint',name:'图片测试站',endpoint:origin+'/mock-image/v1',keys:[{id:'paint-key',value:'mock-image-key'}]}],
      'ai-home.media.image':{vendor:'paint',model:'paint-model',path:'images/generations'},
      ['ai-home.chat.voiceReplies.'+id]:'false',
      'ai-home.chatDisplay':{toolsEnabled:true,timeEnabled:false},
    }
    for(const [k,v] of Object.entries(seed))localStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v))
    localStorage.setItem('rich-smoke-initialized','true')
  },origin)
  async function chat(){
    await page.waitForSelector('.qj-home-chat-entry');await page.click('.qj-home-chat-entry');await page.waitForSelector('.qj-compose-input')
  }
  async function send(text){
    await page.type('.qj-compose-input',text);await page.click('button[aria-label="发送"]')
  }
  const image='.qj-message.from .qj-message-attachment img'
  const iframe='.qj-html-preview iframe'
  await page.goto(origin,{waitUntil:'domcontentloaded'});await chat()
  await send('请生成一张图')
  await page.waitForFunction(sel=>document.querySelector(sel)?.naturalWidth===1,{},image)
  await page.waitForFunction(()=>!document.querySelector('button[aria-label="停止生成"]'))
  assert.equal(draws.length,1)
  assert.deepEqual(draws[0],{auth:'Bearer mock-image-key',payload:{model:'paint-model',prompt:'蓝色小猫'}})
  assert.deepEqual(imageTools,[{ok:true,imageAttached:true}])
  assert(enabledChatTools[0].includes('chat_send_image'))
  assert(!enabledChatTools[0].includes('chat_send_voice'))
  assert.equal(await page.$$eval('.qj-message.mine',rows=>rows.length),1)
  await send('显示一份网页、表格和高亮')
  await page.waitForSelector(iframe)
  const frame=await sandboxAuthorFrame(await page.$(iframe))
  await frame.waitForSelector('h1')
  assert.equal(await frame.$eval('h1',el=>el.textContent),'可视化卡片')
  assert.equal(await frame.$eval('h1',el=>getComputedStyle(el).color),'rgb(0, 128, 128)')
  assert.equal(await page.$eval('.qj-ai-bubble .rich-text table td',el=>el.textContent),'咖啡')
  assert.equal(await page.$eval('.qj-ai-bubble code .qj-syntax-keyword',el=>el.textContent),'const')
  assert.equal(await page.$eval(iframe,el=>el.contentDocument),null)
  // The recording persists without ASR, but the model gets one explicit
  // unavailable marker instead of hearing imaginary words or dropping the turn.
  await page.waitForFunction(()=>!document.querySelector('button[aria-label="停止生成"]'))
  const rounds=enabledChatTools.length
  await page.click('button[aria-label="语音输入"]');await page.waitForSelector('button[aria-label="按住说话"]');await page.evaluate(()=>document.querySelector('button[aria-label="按住说话"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})))
  await page.waitForSelector('.qj-compose-wave')
  await delay(400)
  await page.click('button[aria-label="停止录音"]')
  await page.waitForFunction(()=>[...document.querySelectorAll('.qj-compose-recorder button')].some(b=>b.textContent.trim()==='发送'))
  await page.evaluate(()=>[...document.querySelectorAll('.qj-compose-recorder button')].find(b=>b.textContent.trim()==='发送').click())
  await page.waitForSelector('.qj-message.mine .qj-voice-message')
  await page.waitForFunction(()=>document.querySelector('.qj-chat')?.textContent.includes('这段语音没听清')&&
    !document.querySelector('button[aria-label="停止生成"]'))
  assert.equal(enabledChatTools.length,rounds+1)
  assert.equal(voiceFallbackRequests.length,1)
  assert.match(voiceFallbackRequests[0],/无法获取语音内容.*不要猜测内容/)
  await page.reload({waitUntil:'domcontentloaded'});await chat()
  await page.waitForFunction(sel=>document.querySelector(sel)?.naturalWidth===1,{},image)
  await page.waitForSelector(iframe)
  await page.waitForSelector('.qj-message.mine .qj-voice-message')
  assert.equal(draws.length,1)
  assert.deepEqual(issues,[])
  console.log('Chat rich media: assistant image, HTML isolation, rich formatting, unrecognized voice fallback and reload passed')
}finally{await browser?.close();preview.kill()}
