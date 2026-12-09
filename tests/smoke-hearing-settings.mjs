// Real App settings entry with Chromium microphone + two distinct gateways mocked at the network boundary.
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const port=4227,origin='http://127.0.0.1:'+port
const a='assistant-yanweixi',b='assistant-yanshuo'
const outDir=process.env.QIJIAN_SMOKE_OUT_DIR
const serve=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort',...(outDir?['--outDir',outDir]:[])],{stdio:'inherit'})
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&serve.exitCode===null,'Vite did not start')
    await delay(200)
  }
  browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:[
    '--no-sandbox','--disable-dev-shm-usage','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'
  ]})
  const page=await browser.newPage()
  await page.setViewport({width:320,height:780})
  await page.setRequestInterception(true)
  const requests=[],errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('request',async req=>{
    const path=new URL(req.url()).pathname
    let delayed=false
    try{
      if(path.endsWith('/audio/transcriptions')){
        const data=await req.fetchPostData()
        requests.push({path,data,key:req.headers().authorization})
        const index=requests.length
        delayed=index===3
        if(delayed)await delay(700)
        return await req.respond({status:index===2?401:200,contentType:'application/json',body:JSON.stringify({text:path.startsWith('/yan')?'听见栖间':'聞こえました'})})
      }
      return await req.continue()
    }catch(error){if(!delayed)errors.push(error.message);await req.abort().catch(()=>{})}
  })
  await page.evaluateOnNewDocument(({a,b,origin})=>{
    if(window.top!==window||localStorage.getItem('ai-home.vendors'))return
    localStorage.setItem('ai-home.assistants',JSON.stringify([{id:a,name:'甲',createdAt:'2026-01-01'},{id:b,name:'乙',createdAt:'2026-01-01'}]))
    localStorage.setItem('ai-home.vendors',JSON.stringify([
      {id:'yan-stt',name:'甲站点',endpoint:origin+'/yan/v1',keys:[{id:'yan-key',value:'fixture-a'}],models:[{id:'whisper-fixture',name:'甲 Whisper'}]},
      {id:'shuo-stt',name:'乙站点',endpoint:origin+'/shuo/v1',keys:[{id:'shuo-key',value:'fixture-b'}]},
    ]))
    localStorage.setItem('ai-home.hearing.'+a,JSON.stringify({mode:'transcribe',vendor:'yan-stt',model:'whisper-old',path:'audio/transcriptions',someLegacyFlag:true}))
    localStorage.setItem('ai-home.hearing.'+b,JSON.stringify({mode:'transcribe',vendor:'shuo-stt',model:'whisper-jp',path:'audio/transcriptions',language:'ja',prompt:'栞ちゃん'}))
  },{a,b,origin})
  await page.goto(origin,{waitUntil:'domcontentloaded'})
  async function clickText(selector,text){
    await page.waitForFunction((selector,text)=>[...document.querySelectorAll(selector)].some(e=>e.textContent.trim()===text),{},selector,text)
    await page.evaluate((selector,text)=>[...document.querySelectorAll(selector)].find(e=>e.textContent.trim()===text).click(),selector,text)
  }
  async function type(selector,text){
    await page.focus(selector)
    await page.$eval(selector,input=>input.select())
    await page.keyboard.type(text)
  }
  const setting='.hearing-settings'
  const status=async text=>await page.waitForFunction(text=>document.querySelector('.hearing-test-result')?.textContent.includes(text),{},text)
  const model=async()=>page.$eval(setting+' input[placeholder=whisper-1]',input=>input.value)
  const selectAssistant=async expected=>{
    await page.click('.qj-topbar [aria-label="切换助手"]')
    await page.waitForFunction(expected=>document.querySelector('.hearing-settings input[placeholder=whisper-1]')?.value===expected,{},expected)
  }
  await page.waitForSelector('.qj-shade-trigger',{visible:true})
  await page.waitForSelector('.qj-launch-splash',{hidden:true})
  await page.click('.qj-shade-trigger')
  await page.waitForFunction(()=>{const shade=document.querySelector('.qj-home-shade');return shade&&shade.getBoundingClientRect().top>=0})
  await page.click('.qj-shade-actions [aria-label="设置"]')
  await clickText('.qj-row span','模型功能')
  await clickText('.qj-settings-tabs button','听觉')
  await page.waitForSelector(setting)
  assert.equal(await model(),'whisper-old')
  await page.click(setting+' [aria-label="识别模型预设"]')
  await clickText('.soft-select-option','甲 Whisper')
  assert.equal(await model(),'whisper-fixture')
  await type(setting+' input[placeholder=whisper-1]','whisper-custom')
  await page.click(setting+' button[aria-label="识别语言"]')
  await clickText('.soft-select-option','中文')
  await type(setting+' textarea[placeholder^="人名"]','Qijian')
  await page.click(setting+' button[type=submit]')
  await page.waitForFunction(()=>[...document.querySelectorAll('.hearing-settings [role=status]')].some(e=>e.textContent==='配置已保存'))
  const press=async(touch=false)=>{
    const button=await page.$('.hearing-hold-to-test')
    await button.scrollIntoView()
    const {x,y}=await button.clickablePoint()
    if(touch)await page.touchscreen.touchStart(x,y)
    else {await page.mouse.move(x,y);await page.mouse.down()}
    await page.waitForFunction(()=>document.querySelector('.hearing-hold-to-test')?.textContent.includes('录音中'))
    await delay(400)
    if(touch)await page.touchscreen.touchEnd()
    else await page.mouse.up()
  }
  await press()
  await status('听见栖间')
  assert.equal(requests[0].key,'Bearer fixture-a')
  assert.match(requests[0].data,/name="language"\r\n\r\nzh/)
  assert.match(requests[0].data,/name="prompt"\r\n\r\nQijian/)
  assert.match(requests[0].data,/name="model"\r\n\r\nwhisper-custom/)
  await selectAssistant('whisper-jp')
  assert.equal(await model(),'whisper-jp')
  assert.equal(await page.$('.hearing-test-result'),null)
  await press(true)
  await status('鉴权失败')
  assert.equal(requests[1].key,'Bearer fixture-b')
  assert.match(requests[1].data,/name="language"\r\n\r\nja/)
  assert.match(requests[1].data,/name="prompt"\r\n\r\n栞ちゃん/)
  await press()
  for(let i=0;requests.length<3&&i<50;i++)await delay(20)
  assert.equal(requests.length,3)
  await selectAssistant('whisper-custom')
  await delay(750)
  assert.equal(await model(),'whisper-custom')
  assert.equal(await page.$('.hearing-test-result'),null)
  assert.deepEqual(await page.evaluate(({a,b})=>[a,b].map(id=>JSON.parse(localStorage.getItem('ai-home.hearing.'+id))),{a,b}),[
    {mode:'transcribe',vendor:'yan-stt',model:'whisper-custom',path:'audio/transcriptions',someLegacyFlag:true,language:'zh',prompt:'Qijian'},
    {mode:'transcribe',vendor:'shuo-stt',model:'whisper-jp',path:'audio/transcriptions',language:'ja',prompt:'栞ちゃん'},
  ])
  assert.deepEqual(errors,[])
  console.log('PASS: ASR app settings save; Chromium hold/release uploads real audio; language/hints; 401; cancelled stale response; assistant isolation')
}finally{await browser?.close();serve.kill()}
