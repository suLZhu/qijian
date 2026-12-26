import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import puppeteer from 'puppeteer-core'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'
const port=4198
const origin='http://127.0.0.1:'+port
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let attempt=0;;attempt++){
    try{if((await fetch(origin+'/')).ok)break}catch{}
    assert(attempt<60&&server.exitCode===null,'Verification server did not start')
    await delay(200)
  }
  const executablePath=process.env.CHROME_BIN||'/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
  await page.setViewport({width:393,height:852})
  page.setDefaultTimeout(12000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(origin+'/tests/browser/phone-widget-realtime.html')
  const moves=selector=>page.$$eval(selector+' [data-stone]',nodes=>nodes.map(el=>el.getAttribute('aria-label')))
  const cell=(scope,row,column)=>scope+' button[aria-label="第'+row+'行第'+column+'列"]'
  const waitMoves=(scope,count)=>page.waitForFunction((scope,count)=>document.querySelectorAll(scope+' [data-stone]').length===count,{},scope,count)
  const events=()=>page.evaluate(()=>window.widgetFixture.events)
  await page.waitForFunction(()=>window.widgetFixture?.events.find(row=>row.kind==='app_opened'&&row.game==='gomoku'))
  assert.equal((await events()).filter(row=>row.game==='gomoku'&&row.kind==='app_opened').length,1)
  assert.equal((await moves('#chat')).length,0,'Opening cannot play a move')
  await page.click(cell('#chat',1,1))
  await page.evaluate(()=>window.widgetFixture.mount(false))
  await waitMoves('#phone',2)
  await page.evaluate(()=>window.widgetFixture.mount(true))
  await waitMoves('#chat',2)
  assert.deepEqual(await moves('#chat'),await moves('#phone'))
  assert.equal((await events()).filter(row=>row.game==='gomoku'&&row.kind==='user_action').length,1)
  for(let column=2;column<=4;column++){
    await page.click(cell('#phone',1,column))
    await waitMoves('#chat',column*2)
  }
  await page.click(cell('#chat',1,5))
  await page.waitForFunction(()=>document.querySelector('#phone [role=status]')?.textContent==='黑棋获胜')
  await page.waitForFunction(()=>document.querySelector('#phone .qj-gomoku-comment')?.textContent==='这局下得漂亮。')
  const finished=(await events()).filter(row=>row.kind==='game_finished'&&row.game==='gomoku')
  assert.equal(finished.length,2,'A write failure must retry exactly the same game result')
  assert.equal(finished[0].eventId,finished[1].eventId)
  assert.equal(finished[1].state.winner,'black')
  assert(await page.evaluate(()=>window.widgetFixture.cache().gomokuV1?.finishReported))
  await page.click('#phone .qj-gomoku-bar button')
  await page.evaluate(()=>{window.widgetFixture.invalid=true})
  const turnCount=async()=> (await events()).filter(row=>row.game==='gomoku'&&row.kind==='user_action').length
  const beforeFailure=await turnCount()
  const waitWhiteFailure=()=>page.waitForFunction(()=>['#chat','#phone'].every(scope=>{
    const root=document.querySelector(scope)
    return root?.querySelector('[role=status]')?.textContent==='助手还没回招'
      &&[...root.querySelectorAll('.qj-gomoku-bar button')].some(button=>button.textContent==='请助手落子')
      &&root.querySelectorAll('[data-stone]').length===1
  }))
  await page.click(cell('#chat',1,1))
  await waitWhiteFailure()
  assert.deepEqual(await moves('#chat'),['第1行第1列，黑棋'])
  assert.deepEqual(await moves('#chat'),await moves('#phone'))
  assert.equal(await page.$eval('#phone .qj-gomoku-cell:not([data-stone])',el=>el.disabled),true)
  assert.equal(await turnCount(),beforeFailure+1,'Invalid response must not mount a second request or pretend to move')
  assert.equal(await page.evaluate(()=>window.widgetFixture.cache().gomokuV1.whiteFailed),true)
  // Reopening the chat view must preserve the failure and must not resend.
  await page.evaluate(()=>window.widgetFixture.mount(false))
  await page.waitForFunction(()=>!document.querySelector('#chat'))
  await page.evaluate(()=>window.widgetFixture.mount(true))
  await waitWhiteFailure()
  await delay(200)
  assert.equal(await turnCount(),beforeFailure+1)
  // Retry from the other view and prove the actual valid reply updates both.
  await page.evaluate(()=>{window.widgetFixture.invalid=false})
  await page.click('#phone .qj-gomoku-bar button')
  await waitMoves('#chat',2)
  await waitMoves('#phone',2)
  assert.deepEqual(await moves('#phone'),['第1行第1列，黑棋','第2行第5列，白棋'])
  assert.deepEqual(await moves('#chat'),await moves('#phone'))
  assert.equal(await turnCount(),beforeFailure+2)
  assert.equal(await page.evaluate(()=>window.widgetFixture.cache().gomokuV1.whiteFailed),false)
  await page.waitForFunction(()=>['#chat','#phone'].every(scope=>document.querySelector(scope+' [role=status]')?.textContent==='黑棋落子'))
  assert.equal((await page.$$('#phone .qj-gomoku-bar button')).length,1)
  // If a second failure is followed by a new game, the error must not leak
  // into either board or cause an old reply to play on the new board.
  await page.evaluate(()=>{window.widgetFixture.invalid=true})
  await page.click(cell('#chat',1,2))
  await page.waitForFunction(()=>['#chat','#phone'].every(scope=>document.querySelector(scope+' [role=status]')?.textContent==='助手还没回招'))
  await page.click('#phone .qj-gomoku-bar button:last-child')
  await waitMoves('#chat',0)
  await waitMoves('#phone',0)
  await page.waitForFunction(()=>['#chat','#phone'].every(scope=>document.querySelector(scope+' [role=status]')?.textContent==='黑棋落子'))
  assert.equal((await page.$$('#phone .qj-gomoku-bar button')).length,1)
  assert.notEqual(await page.evaluate(()=>window.widgetFixture.cache().gomokuV1.whiteFailed),true)

  const customFrame=async()=> sandboxAuthorFrame(await page.waitForSelector('#sandbox iframe'))
  let sandbox=await customFrame()
  await sandbox.click('[data-action=tap]')
  assert.equal((await events()).filter(row=>row.game==='custom').length,0,'No private payload may be forwarded before scoped consent')
  assert.equal(await page.$eval('#sandbox label',label=>label.textContent.trim()),'允许把此微件互动数据发给当前助手')
  assert.equal((await page.$$('#sandbox input[type=checkbox]')).length,1,'Only the outbound interaction consent remains')
  await page.click('#sandbox input[type=checkbox]')
  await sandbox.waitForFunction(()=>document.querySelector('[data-output=status]')?.textContent==='已连接')
  await sandbox.$eval('[data-action=tap]',button=>button.click())
  await delay(160)
  assert.equal((await events()).filter(row=>row.game==='custom').length,1,'Synthetic clicks cannot spend model access')
  await sandbox.click('[data-action=tap]')
  await sandbox.waitForFunction(()=>document.querySelector('[data-output=result]')?.textContent==='已结束')
  await sandbox.waitForFunction(()=>document.querySelector('[data-output=status]')?.textContent==='<b>按严格文本下发</b>',{timeout:5000})
  assert.equal(await sandbox.$('[data-output=status] b'),null,'A model command must not create markup')
  assert.deepEqual((await events()).filter(row=>row.game==='custom').map(row=>row.kind),['app_opened','user_action','game_finished'])
  await page.evaluate(()=>window.widgetFixture.mount(true,false))
  await page.waitForFunction(()=>!document.querySelector('#sandbox iframe'))
  await page.evaluate(()=>window.widgetFixture.mount(true,true))
  sandbox=await customFrame()
  await sandbox.waitForFunction(()=>document.querySelector('[data-output=result]')?.textContent==='已结束')
  assert.equal((await events()).filter(row=>row.game==='custom').length,3,'Reopening must replay validated state without a model request')
  assert.deepEqual(errors,[])
  console.log('Realtime bridge: same-board AI moves, retryable finish, shared white-move failure/retry/reset, scoped trusted-click consent and text-only command replay passed')
}finally{
  if(browser)await browser.close()
  server.kill('SIGTERM')
}
