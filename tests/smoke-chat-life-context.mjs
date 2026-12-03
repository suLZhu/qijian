import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
const port=4199,origin='http://127.0.0.1:'+port,assistant='assistant-yanweixi'
const preview=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let attempts=0;;attempts++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(attempts<60&&preview.exitCode===null,'Preview did not start')
    await delay(200)
  }
  browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage();await page.setViewport({width:345,height:820})
  const requests=[]
  await page.setRequestInterception(true)
  page.on('request',async req=>{
    if(new URL(req.url()).pathname!=='/fixture/v1/chat/completions')return req.continue()
    const body=JSON.parse(req.postData())
    if(body.stream)requests.push(body)
    const content=body.stream?'当前对话回复':'{}'
    await req.respond({status:200,contentType:body.stream?'text/event-stream':'application/json',body:body.stream?'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\ndata: [DONE]\n\n':JSON.stringify({choices:[{message:{content}}]})})
  })
  await page.evaluateOnNewDocument(({origin,assistant})=>{
    if(localStorage.getItem('qj-life-fixture'))return
    const at=new Date(Date.now()-135*60*1000).toISOString(),old=new Date(Date.now()-30*60*1000).toISOString()
    const fixtures={
      'ai-home.assistants':[{id:assistant,name:'小晏',createdAt:at}],
      'ai-home.conversations':{[assistant]:[
        {id:'source',title:'接受检验',updatedAt:at,messages:[{id:'p',at,role:'user',content:'同会话上次说的话'}]},
        {id:'different',title:'另一会话',updatedAt:old,archived:true,messages:[{id:'p2',at:old,role:'user',content:'不能串到这条请求'}]},
      ]},
      'ai-home.activeConversationIds':{[assistant]:'source'},
      'ai-home.modelConfig':{[assistant]:{endpoint:origin+'/fixture/v1',model:'testing'}},
      'ai-home.apiKey':{[assistant]:'local-test-only'},
      'ai-home.chatDisplay':{toolsEnabled:false,timeEnabled:false,lastChatEnabled:true,locationEnabled:true,locationLabel:'客厅'},
    }
    for(const [k,v] of Object.entries(fixtures))localStorage.setItem(k,JSON.stringify(v))
    localStorage.setItem('qj-life-fixture','1')
  },{origin,assistant})
  await page.goto(origin,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('.qj-home-chat-entry')
  await page.click('.qj-home-chat-entry')
  await page.waitForSelector('.qj-compose-input')
  const send=async(text,count)=>{
    await page.type('.qj-compose-input',text)
    await page.click('button[aria-label="发送"]')
    await page.waitForFunction(count=>[...document.querySelectorAll('.qj-message.from')].filter(row=>row.textContent.includes('当前对话回复')).length>=count,{},count)
    await page.waitForFunction(()=>!document.querySelector('button[aria-label="停止生成"]'))
  }
  await send('第一轮检查手填地点',1)
  const context=requests[0].messages.filter(m=>m.role==='system').map(m=>m.content).join('\n')
  assert.match(context,/【聊天间隔】.*2 小时/)
  assert.match(context,/【地点标签】.*客厅/)
  assert(!JSON.stringify(requests[0]).includes('不能串到这条请求'))
  await page.evaluate(()=>{
    const k='ai-home.chatDisplay',p=JSON.parse(localStorage.getItem(k))
    localStorage.setItem(k,JSON.stringify({...p,lastChatEnabled:false,locationEnabled:false}))
  })
  await send('第二轮关闭生活提示',2)
  assert(!requests[1].messages.some(m=>m.role==='system'&&/【地点标签】|【聊天间隔】/.test(m.content)))
  console.log('Optional chat context: manual label and conversation-local interval reach actual outbound request only while enabled')
}finally{await browser?.close();preview.kill()}
