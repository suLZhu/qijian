// Production app + mock gateways: exercise real Send, browser-local /api/chat,
// fetch deadlines/branch selection, cooldown persistence and request diagnostics.
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {DIAG_STORAGE_KEY} from '../src/requestDiag.mjs'
const port=4195,origin='http://127.0.0.1:'+port
const preview=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&preview.exitCode===null,'Vite preview did not start')
    await delay(250)
  }
  browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await page.setViewport({width:390,height:844})
  const calls=[],errors=[]
  let b=0,c=0
  page.on('pageerror',error=>errors.push(error.message))
  await page.setRequestInterception(true)
  const sse=label=>'data: '+JSON.stringify({choices:[{delta:{content:label}}]})+'\n\ndata: [DONE]\n\n'
  page.on('request',async request=>{
    const route=new URL(request.url()).pathname.match(/^\/gate\/([abc])\/v1\/chat\/completions$/)?.[1]
    if(!route)return request.continue()
    try{
      const payload=JSON.parse(request.postData())
      if(payload.stream!==true){
        return request.respond({status:200,contentType:'application/json',body:'{"choices":[{"message":{"content":"{}"}}]}'})
      }
      calls.push([route,payload.model,request.headers().authorization])
      const error=route==='a'?[402,'余额不足 SECRET-NEVER-LOG']:route==='b'&&++b===2?[429,'busy']:route==='c'&&++c===2?[503,'busy']:null
      if(error)return request.respond({status:error[0],contentType:'application/json',body:JSON.stringify({error:{message:error[1]}})})
      await request.respond({status:200,contentType:'text/event-stream',body:sse('实际回复 '+route)})
    }catch(error){errors.push(error.message);await request.abort().catch(()=>{})}
  })
  await page.evaluateOnNewDocument(origin=>{
    if(localStorage.getItem('aggregate-smoke'))return
    const owner='assistant-yanweixi',id='group'
    const vendors=['a','b','c'].map(key=>({id:key,name:'站 '+key,endpoint:origin+'/gate/'+key+'/v1',keys:[{id:key+'-key',value:'fixture-key-'+key}],...(key==='b'?{providerType:'antigravity',apiProtocol:'openai'}:{})}))
    const seed={
      'ai-home.assistants':[{id:owner,name:'助手甲',createdAt:'2026-01-01'}],
      'ai-home.vendors':vendors,
      'ai-home.routeState':{routes:[],active:{[owner]:'logical'},fixed:{},aggregate:{[owner]:id},aggregates:[
        {id,name:'常用聚合',logicalIds:['logical'],cooldownMs:180000,nodes:vendors.map(v=>({id:v.id,vendorId:v.id,keyId:v.keys[0].id,models:{logical:'physical-'+v.id}}))}
      ]},
      'ai-home.chatDisplay':{toolsEnabled:false,timeEnabled:false},
    }
    for(const [key,value] of Object.entries(seed))localStorage.setItem(key,JSON.stringify(value))
    localStorage.setItem('aggregate-smoke','yes')
  },origin)
  await page.goto(origin,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('.qj-home-chat-entry')
  await page.click('.qj-home-chat-entry')
  await page.waitForSelector('.qj-compose-input')
  await page.waitForFunction(()=>document.querySelector('.qj-compose-model')?.getAttribute('aria-label')?.includes('logical'))
  async function turn(text,result){
    await page.type('.qj-compose-input',text)
    await page.click('button[aria-label="发送"]')
    await page.waitForFunction(result=>document.querySelector('.qj-main')?.innerText.includes(result)||document.querySelector('.qj-chat-error')?.innerText.includes(result),{},result)
    await page.waitForFunction(()=>!document.querySelector('button[aria-label="停止生成"]'))
  }
  await turn('第一轮','实际回复 b')
  assert.deepEqual(calls,[['a','physical-a','Bearer fixture-key-a'],['b','physical-b','Bearer fixture-key-b']])
  await turn('第二轮','实际回复 c')
  assert.deepEqual(calls.slice(2),[['b','physical-b','Bearer fixture-key-b'],['c','physical-c','Bearer fixture-key-c']])
  await turn('第三轮','聚合线路未完成')
  assert.deepEqual(calls.slice(4),[['c','physical-c','Bearer fixture-key-c']])
  await turn('都在冷却','冷却中')
  assert.equal(calls.length,5)
  const diag=await page.evaluate(key=>localStorage.getItem(key),DIAG_STORAGE_KEY)
  assert.ok(diag)
  assert.match(diag,/额度、权限或渠道受限/)
  assert.match(diag,/冷却中/)
  assert(!diag.includes('SECRET-NEVER-LOG'))
  assert(!diag.includes('fixture-key'))
  assert.deepEqual(errors,[])
  console.log('Aggregate browser smoke passed: mapped IDs, Antigravity gateway node, persistent cooldown, exhaustion and diagnostics')
}finally{await browser?.close();preview.kill()}
