// Production Web app: grouped chats -> actual handset routing -> model-backed board -> shared chat -> memory.
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {phoneLayoutKey} from '../src/phoneGrid.mjs'
import {PHONE_CALL_HISTORY_PREFIX} from '../src/phoneCallHistory.mjs'
const port=4192
const origin='http://127.0.0.1:'+port
const endpoint=origin+'/phone-smoke/v1'
const owner='assistant-yanweixi',other='assistant-yanshuo',boardId='smoke-gomoku'
const preview=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&preview.exitCode===null,'Vite did not start')
    await delay(200)
  }
  browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await page.setViewport({width:360,height:820})
  page.setDefaultTimeout(12000)
  const turns=[]
  const issues=[]
  page.on('pageerror',error=>issues.push(error.message))
  await page.setRequestInterception(true)
  page.on('request',async req=>{
    if(req.url()!==endpoint+'/chat/completions')return req.continue()
    try{
      const body=JSON.parse(req.postData())
      let event
      try{event=JSON.parse(body.messages.at(-1).content)}catch{}
      let command={}
      if(event?.event)turns.push({event,body})
      if(event?.event==='user_action')command={type:'gomoku_move',row:2,column:(event.state.moves.length+1)/2,comment:'白棋接招'}
      if(event?.event==='app_opened')command={type:'gomoku_comment',comment:'来下一局'}
      if(event?.event==='game_finished')command={type:'gomoku_comment',comment:'这一局算你赢'}
      await req.respond({status:200,contentType:'application/json',body:JSON.stringify({choices:[{message:{content:JSON.stringify(command)}}]})})
    }catch(error){issues.push(error.message);await req.abort().catch(()=>{})}
  })
  await page.evaluateOnNewDocument(({owner,other,endpoint,key,boardId,callPrefix})=>{
    if(localStorage.getItem('phone-smoke'))return
    localStorage.setItem('phone-smoke','1')
    const timestamp='2026-11-01T09:30:00.000Z'
    const entries={
      'ai-home.assistants':[{id:owner,name:'阿晏',createdAt:timestamp},{id:other,name:'小朔',createdAt:timestamp}],
      'ai-home.conversations':{[owner]:[
        {id:'old-a',title:'较旧会话',updatedAt:'2026-10-01T00:00:00Z',messages:[]},
        {id:'latest-a',title:'最新会话',updatedAt:timestamp,messages:[{id:'msg-a',at:timestamp,role:'assistant',content:'最近一起散步'}]},
      ],[other]:[{id:'other-b',title:'另一位的会话',updatedAt:timestamp,messages:[]}]},
      'ai-home.activeConversationIds':{[owner]:'old-a',[other]:'other-b'},
      'ai-home.modelConfig':{[owner]:{endpoint,model:'fixture-chat'}},
      'ai-home.apiKey':{[owner]:'fixture-key'},
      [callPrefix+owner]:[
        {id:'old-a',assistantId:owner,conversationId:'old-a',direction:'outgoing',state:'completed',createdAt:1755000000000,updatedAt:1755000009000,connectedAt:1755000004000,endedAt:1755000009000},
        {id:'date-b',assistantId:owner,conversationId:'latest-a',direction:'incoming',state:'missed',createdAt:1756000000000,updatedAt:1756000003000,endedAt:1756000003000},
      ],
      [callPrefix+other]:[{id:'other-only',assistantId:other,conversationId:'other-b',direction:'incoming',state:'completed',createdAt:1756000000000,updatedAt:1756000020000,connectedAt:1756000003000,endedAt:1756000020000}],
      [key]:{schemaVersion:1,kind:'desktop',items:[{id:boardId,type:'custom',size:'2×2',x:0,y:0,hidden:false,state:{title:'五子棋',game:'gomoku'}}]},
    }
    for(const [key,value] of Object.entries(entries))localStorage.setItem(key,JSON.stringify(value))
  },{owner,other,endpoint,key:phoneLayoutKey(owner),boardId,callPrefix:PHONE_CALL_HISTORY_PREFIX})
  const label=name=>'button[aria-label="'+name+'"]'
  const click=async selector=>{await page.waitForSelector(selector,{visible:true});await page.click(selector)}
  const textButton=async (selector,value)=>{
    await page.waitForFunction((selector,value)=>[...document.querySelectorAll(selector)].some(el=>el.textContent.trim()===value),{},selector,value)
    await page.evaluate((selector,value)=>[...document.querySelectorAll(selector)].find(el=>el.textContent.trim()===value).click(),selector,value)
  }
  await page.goto(origin+'/',{waitUntil:'domcontentloaded'})
  await page.waitForSelector('.qj-home-chat-entry')
  assert(!await page.$('.qj-home-shortcuts'))
  assert(!await page.$(label('打开侧边栏')),'drawer button must not appear on the home page')
  await click('.qj-home-chat-entry')
  await page.waitForFunction(()=>document.querySelector('.qj-chat')?.dataset.conversationId==='latest-a')
  assert(!await page.$(label('打开侧边栏'))&&!await page.$('.qj-drawer-layer'),'chat must not render the old sidebar')
  assert(await page.$('.qj-chat-topbar '+label('返回')),'chat cannot go back to home')
  await click(label('打开小手机'))
  await page.waitForSelector('.phone-assistant-note')
  const iconLabels=()=>page.$$eval('.phone-icon-grid .phone-app-icon',buttons=>buttons.map(button=>button.getAttribute('aria-label')))
  assert.deepEqual(await iconLabels(),['记忆回廊','夜梦回响','私人相册','五子棋','情绪看板'])
  assert.equal(await page.$eval('.phone-icon-grid',el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),4)
  assert.deepEqual(await page.$$eval('.phone-launcher-dock button',buttons=>buttons.map(button=>button.getAttribute('aria-label'))),['信息','电话'])
  assert(!await page.$('.qj-bottom,.qj-phone-top-action'))
  const dockBottom=await page.$eval('.phone-launcher-dock',el=>el.getBoundingClientRect().bottom)
  assert.ok(Math.abs(dockBottom-820)<2,'dock not at bottom')
  const center=async name=>{const box=await (await page.$(label(name))).boundingBox();return {x:box.x+box.width/2,y:box.y+box.height/2}}
  const from=await center('五子棋'),to=await center('私人相册')
  await page.mouse.move(from.x,from.y);await page.mouse.down()
  await page.waitForSelector('[data-dragging="true"]')
  await page.mouse.move(to.x,to.y,{steps:5});await page.mouse.up()
  assert.deepEqual(await iconLabels(),['记忆回廊','夜梦回响','五子棋','私人相册','情绪看板'])
  await page.focus(label('五子棋'));await page.keyboard.down('Alt');await page.keyboard.press('ArrowLeft');await page.keyboard.up('Alt')
  assert.deepEqual(await iconLabels(),['记忆回廊','五子棋','夜梦回响','私人相册','情绪看板'])
  const touchFrom=await center('五子棋'),touchTo=await center('夜梦回响')
  await page.touchscreen.touchStart(touchFrom.x,touchFrom.y)
  await page.waitForSelector('[data-dragging="true"]')
  await page.touchscreen.touchMove(touchTo.x,touchTo.y)
  await page.touchscreen.touchEnd()
  assert.deepEqual(await iconLabels(),['记忆回廊','夜梦回响','五子棋','私人相册','情绪看板'])
  await page.focus(label('五子棋'));await page.keyboard.down('Alt');await page.keyboard.press('ArrowLeft');await page.keyboard.up('Alt')
  await click(label('记忆回廊'))
  await page.waitForSelector('[data-memory-scene="stars"]')
  await click('[role="tab"][data-scene="garden"]')
  await page.waitForSelector('[data-memory-scene="garden"]')
  await click(label('返回'))
  await click(label('电话'))
  await page.waitForSelector('.phone-call-history-row')
  assert.equal((await page.$$('.phone-call-day')).length,2,'call history lacks date grouping')
  assert.deepEqual(await page.$$eval('.phone-call-length',rows=>rows.map(row=>row.textContent)),['00:00','00:05'])
  assert(Math.abs(await page.$eval('.phone-call-footer',el=>el.getBoundingClientRect().bottom)-820)<2,'call footer not docked')
  await click(label('切换助手'))
  assert.deepEqual(await page.$$eval('.phone-call-length',rows=>rows.map(row=>row.textContent)),['00:17'])
  await click(label('切换助手'))
  assert.deepEqual(await page.$$eval('.phone-call-length',rows=>rows.map(row=>row.textContent)),['00:00','00:05'])
  await click(label('返回'))
  await click(label('信息'))
  await page.waitForSelector('.qj-compose-input')
  await click(label('打开小手机'))
  assert.deepEqual(await iconLabels(),['记忆回廊','五子棋','夜梦回响','私人相册','情绪看板'])
  await click(label('五子棋'))
  await page.waitForSelector('.qj-gomoku-board')
  const play=async(index)=>page.evaluate(index=>document.querySelectorAll('.qj-gomoku-cell')[index].click(),index)
  const count=async(expected)=>page.waitForFunction(expected=>document.querySelectorAll('.qj-gomoku-cell[data-stone]').length===expected,{},expected)
  await play(0)
  await count(2)
  await page.waitForFunction(()=>document.querySelector('.qj-gomoku')?.textContent.includes('白棋接招'))
  await textButton('.qj-topbar .qj-phone-top-action','发到对话')
  await page.waitForSelector('.chat-widget[open] .qj-gomoku')
  await count(2)
  for(let i=1;i<=4;i++){await play(i);await count(i<4?(i+1)*2:9)}
  await page.waitForFunction(()=>document.querySelector('.qj-gomoku')?.textContent.includes('黑棋获胜'))
  await page.waitForFunction(()=>document.querySelector('.qj-gomoku')?.textContent.includes('这一局算你赢'))
  assert.deepEqual(turns.filter(row=>row.event.event==='user_action').map(row=>row.event.state.moves.length),[1,3,5,7])
  assert.ok(turns.every(row=>row.body.max_tokens<=200),'Board requests lack a bounded output budget')
  assert.equal(turns.filter(row=>row.event.event==='game_finished').length,1)
  await click(label('打开小手机'))
  await click(label('五子棋'))
  await count(9)
  await click(label('返回'))
  await click(label('记忆回廊'))
  await click('[role="tab"][data-scene="diary"]')
  await page.waitForSelector('[data-memory-scene="diary"]')
  await page.waitForFunction(()=>document.querySelector('[data-memory-scene="diary"]')?.textContent.includes('一起下五子棋'))
  // The launcher can hold 48 custom widgets. A long drag must reach items that
  // start below the fold without moving the dock or opening the dragged app.
  await page.setViewport({width:360,height:560})
  await page.evaluate(key=>{
    const layout=JSON.parse(localStorage.getItem(key))
    for(let i=1;i<48;i++)layout.items.push({id:'overflow-'+i,type:'custom',size:'2×2',x:0,y:0,hidden:false,state:{title:'微件 '+i}})
    localStorage.setItem(key,JSON.stringify(layout))
  },phoneLayoutKey(owner))
  await click(label('返回'))
  await page.waitForFunction(()=>document.querySelectorAll('[data-phone-icon-slot]').length===48+4)
  const dragFrom=await center('记忆回廊')
  const edge=await page.$eval('.phone-launcher-scroll',node=>node.getBoundingClientRect().bottom-4)
  await page.touchscreen.touchStart(dragFrom.x,dragFrom.y)
  await page.waitForSelector('[data-dragging="true"]')
  await page.touchscreen.touchMove(dragFrom.x,edge)
  await page.waitForFunction(()=>document.querySelector('.phone-launcher-scroll').scrollTop>260)
  assert(Math.abs(await page.$eval('.phone-launcher-dock',el=>el.getBoundingClientRect().bottom)-560)<2,'scrolled launcher moved Dock')
  // Leave the autoscroll zone before measuring a target. One already queued
  // animation frame can still move the list after the pointer leaves the edge.
  const middle=await page.$eval('.phone-launcher-scroll',node=>{
    const rect=node.getBoundingClientRect();return rect.top+rect.height/2
  })
  await page.touchscreen.touchMove(dragFrom.x,middle)
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const target=await page.evaluate(()=>{
    const scroll=document.querySelector('.phone-launcher-scroll').getBoundingClientRect()
    return [...document.querySelectorAll('[data-phone-icon-slot]')].map((node,index)=>{
      const rect=node.getBoundingClientRect()
      return {index,id:node.dataset.phoneIconSlot,x:rect.left+rect.width/2,y:rect.top+rect.height/2}
    }).find(({index,y})=>index>12&&y>scroll.top+50&&y<scroll.bottom-50)
  })
  assert(target,'No initially offscreen target reached')
  await page.touchscreen.touchMove(target.x,target.y)
  await page.waitForFunction(id=>document.querySelector('[data-drop-target="true"]')?.dataset.phoneIconSlot===id,{},target.id)
  await page.touchscreen.touchEnd()
  await page.waitForFunction(index=>Array.from(document.querySelectorAll('[data-phone-icon-slot]')).findIndex(node=>node.dataset.phoneIconSlot==='builtin:memory')===index,{},target.index)
  assert.equal((await iconLabels()).indexOf('记忆回廊'),target.index)
  assert(!await page.$('[data-memory-scene]'),'drag unexpectedly opened app')
  await click(label('返回'))
  await click(label('打开小手机'))
  assert.equal((await iconLabels()).indexOf('记忆回廊'),target.index,'overflow reorder did not persist')
  assert.deepEqual(issues,[])
  console.log('Phone integration smoke passed: 4-column launcher, overflow touch drag, scoped calls, chat/phone, legal moves, finish memory')
}finally{await browser?.close();preview.kill()}
