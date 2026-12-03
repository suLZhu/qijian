import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import puppeteer from 'puppeteer-core'

// Deterministic local OpenAI-compatible endpoint. The app still uses its
// real composer, model transport, streaming tool loop and desktop storage.
const gameTitle='五子棋联调'
const gameHtml='<p data-output="count"></p>'+Array.from({length:25},(_,i)=>
  '<button data-action="place-'+i+'" data-output="cell-'+i+'" aria-label="格 '+i+'">·</button>').join('')
const gameJs=`
const draw=moves=>{
  qijian.render('count','落子 '+moves.length);
  moves.forEach((cell,index)=>qijian.render('cell-'+cell,index%2?'白':'黑'));
};
qijian.get('moves').then(moves=>draw(moves||[]));
qijian.onAction(async action=>{
  const moves=await qijian.get('moves')||[];
  const cell=Number(action.slice(6));
  if(!moves.includes(cell)){moves.push(cell);await qijian.set('moves',moves);draw(moves);}
});
`
const toolResults=[]
const model=createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*')
  res.setHeader('Access-Control-Allow-Headers','authorization,content-type')
  res.setHeader('Access-Control-Allow-Methods','POST,OPTIONS')
  if(req.method==='OPTIONS'){res.writeHead(204).end();return}
  if(req.url!=='/v1/chat/completions'||req.method!=='POST'){res.writeHead(404).end();return}
  let raw=''
  for await(const chunk of req)raw+=chunk
  const body=JSON.parse(raw)
  const tool=body.messages.findLast(row=>row.role==='tool'&&row.tool_call_id==='game-smoke')
  let delta
  if(tool){
    toolResults.push(JSON.parse(tool.content))
    delta={reasoning_content:'按已完成的工具结果提供棋盘。',content:'桌面和聊天都可以下棋。'}
  }else if(body.tools?.some(row=>row.function?.name==='phone_widget_mount')){
    delta={tool_calls:[{index:0,id:'game-smoke',type:'function',function:{name:'phone_widget_mount',
      arguments:JSON.stringify({title:gameTitle,html:gameHtml,js:gameJs,embed:true})}}]}
  }else{
    delta={content:'模拟模型响应'}
  }
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  res.end('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n\n')
})
model.listen(0,'127.0.0.1')
await once(model,'listening')
const endpoint='http://127.0.0.1:'+model.address().port+'/v1'

const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4173','--strictPort'], {stdio:'pipe'})
const errors=[]
let browser,page
try {
  let started=false
  for(let i=0;i<60;i++){
    if(preview.exitCode!==null) throw Error('vite preview exited early: '+preview.exitCode)
    try { const r=await fetch('http://127.0.0.1:4173/'); if(r.ok){started=true;break} } catch{}
    await delay(250)
  }
  assert(started,'Preview server never started')
  const executablePath=process.env.CHROME_BIN || '/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']})
  page=await browser.newPage()
  page.setDefaultTimeout(12000)
  await page.setViewport({width:393,height:852,deviceScaleFactor:2})
  page.on('pageerror', error=>errors.push('PAGE: '+error.stack))
  page.on('console', event=>{if(event.type()==='error')errors.push('CONSOLE: '+event.text())})
  page.on('requestfailed', request=>errors.push('NETWORK: '+request.url()+' '+request.failure()?.errorText))
  await page.evaluateOnNewDocument(endpoint=>{
    if(location.protocol!=='http:'||localStorage.getItem('smoke-seeded'))return
    const save=(key,value)=>localStorage.setItem('ai-home.'+key,JSON.stringify(value))
    save('vendors',[{id:'smoke',name:'本地联调',endpoint,keys:[{id:'smoke-key',value:'local-test-key'}]}])
    save('modelProfiles',[{id:'smoke-model',vendorId:'smoke',endpoint,model:'smoke-chat'}])
    save('defaultModel','smoke-model')
    localStorage.setItem('smoke-seeded','yes')
  },endpoint)
  await page.goto('http://127.0.0.1:4173/',{waitUntil:'domcontentloaded',timeout:15000})
  await page.waitForFunction(()=>{
    const root=document.getElementById('root')
    return root?.childElementCount > 0 || !!document.querySelector('#qijian-boot-recovery')
  },{timeout:12000})
  const result=await page.evaluate(()=>({
    rootChildren:document.getElementById('root')?.childElementCount,
    recovery:!!document.querySelector('#qijian-boot-recovery'),
    bodyText:(document.body?.innerText||'').slice(0,500),
  }))
  if(errors.length) console.error('Browser errors:\n'+errors.join('\n'))
  console.log('Browser startup:',JSON.stringify(result))
  assert(!result.recovery,'Startup recovery overlay shown')
  assert(result.rootChildren>0,'React did not render any child')
  await page.evaluate(async()=>{await Promise.all(Array.from(document.querySelectorAll('img.ui-icon-image')).map(el=>el.decode()))})
  const icons=await page.evaluate(()=>Array.from(document.querySelectorAll('.ui-icon-image')).map(el=>{
    const r=el.getBoundingClientRect(), css=getComputedStyle(el)
    return {width:r.width,height:r.height,tag:el.tagName,loaded:el.tagName==='IMG'?el.complete&&el.naturalWidth>0:css.maskImage.includes('/ui-icons/')}
  }))
  assert(icons.length>0,'No shared icons rendered on startup')
  for(const icon of icons){
    assert(icon.width>0 && icon.width<=48 && icon.height>0 && icon.height<=48,'Icon exceeds its layout cell: '+JSON.stringify(icon))
    assert(icon.loaded,'Icon asset missing: '+JSON.stringify(icon))
  }
  const assets=await page.evaluate(async(names)=>Promise.all(names.map(async name=>{
    const img=new Image();img.src='/ui-icons/'+name+'.png';await img.decode()
    const canvas=document.createElement('canvas');canvas.width=96;canvas.height=96
    const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0)
    const pixels=ctx.getImageData(0,0,96,96).data
    return img.naturalWidth===96&&img.naturalHeight===96&&pixels.some((v,i)=>i%4===3&&v>0)&&pixels.some((v,i)=>i%4===3&&v===0)
  })),Object.keys(JSON.parse(readFileSync('scripts/ui-icon-map.json','utf8'))))
  assert(assets.every(Boolean),'Invalid PNG artwork')
  console.log('Shared icon layout checks passed:',icons.length,'PNG assets:',assets.length)
  const clickText=async(selector,text)=>{
    await page.waitForFunction((selector,text)=>[...document.querySelectorAll(selector)].some(el=>el.textContent.trim()===text),{},selector,text)
    await page.evaluate((selector,text)=>[...document.querySelectorAll(selector)].find(el=>el.textContent.trim()===text).click(),selector,text)
  }
  const gameIcon='.phone-app-icon[aria-label="'+gameTitle+'"]'
  const back=()=>page.click('.qj-topbar button[aria-label="返回"]')
  const openChat=()=>page.click('.qj-home-chat-entry')
  const waitCaption=(frame,count)=>frame.waitForFunction(count=>document.querySelector('[data-output="count"]')?.textContent==='落子 '+count,{},count)
  const frameAt=async selector=>{
    const element=await page.waitForSelector(selector)
    const iframe=await element.contentFrame()
    assert(iframe,'Missing sandbox browsing context')
    return iframe
  }
  await openChat()
  await page.waitForSelector('.qj-compose-input')
  await page.type('.qj-compose-input','在桌面挂载一个五子棋，并放进这条聊天')
  await page.click('.qj-send[aria-label="发送"]')
  await page.waitForSelector('.chat-widget summary')
  await page.waitForFunction(()=>document.body.innerText.includes('桌面和聊天都可以下棋。'))
  assert.equal(toolResults.length,1)
  assert.equal(toolResults[0].ok,true)
  assert.equal(toolResults[0].title,gameTitle)
  const translate='.qj-chat details.reasoning .qj-reasoning-translate'
  await page.waitForSelector(translate)
  assert.equal(await page.$eval(translate,el=>el.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true})),false)
  await page.click('.qj-chat details.reasoning > summary')
  await page.waitForFunction(selector=>document.querySelector(selector)?.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true}),{},translate)
  assert(await page.$eval(translate,el=>{
    const icon=el.querySelector('.ui-icon-default'), button=el.getBoundingClientRect()
    const header=el.parentElement.querySelector(':scope > summary').getBoundingClientRect()
    return getComputedStyle(icon).maskImage.includes('/ui-icons/translate.png') &&
      icon.getBoundingClientRect().width<=14 &&
      Math.abs(button.top-header.top)<=1 && Math.abs(button.right-header.right)<=1 &&
      button.bottom<=header.bottom+1
  }),'The small translation icon shares the reasoning header row')
  await page.click('.qj-chat details.reasoning > summary')
  assert.equal(await page.$eval(translate,el=>el.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true})),false)
  await page.click('.chat-widget summary')
  const inChat=await frameAt('.chat-widget[open] iframe')
  await waitCaption(inChat,0)
  await inChat.click('[data-action="place-0"]')
  await waitCaption(inChat,1)
  await page.click('.qj-topbar button[aria-label="打开侧边栏"]')
  await clickText('.qj-drawer-settings','主页')
  await page.waitForSelector('.qj-home-chat-entry')
  await clickText('.qj-bottom button','小手机')
  await page.waitForSelector(gameIcon)
  assert.equal(await page.$$('.phone-icon-slot').then(rows=>rows.length),4)
  await clickText('.phone-tools button','整理')
  await page.click('.phone-icon-slot:last-child button[aria-label="前移"]')
  assert.equal(await page.$eval('.phone-icon-slot:nth-child(3) .phone-app-icon',el=>el.getAttribute('aria-label')),gameTitle)
  await clickText('.phone-tools button','完成')
  await page.click(gameIcon)
  const inPhone=await frameAt('.phone-open-widget iframe')
  await waitCaption(inPhone,1)
  assert.equal(await inPhone.$eval('[data-output="cell-0"]',el=>el.textContent),'黑')
  await inPhone.click('[data-action="place-1"]')
  await waitCaption(inPhone,2)
  await clickText('.phone-tools button','返回桌面')
  await page.evaluate(()=>{
    const next=document.querySelector('.qj-chat-switch button[aria-pressed="false"]')
    if(!next)throw Error('缺少助手切换')
    next.click()
  })
  await page.waitForFunction(selector=>!document.querySelector(selector),{},gameIcon)
  await page.click('.phone-app-icon[aria-label="记忆空间"]')
  await clickText('.memory-space-tabs button','夜梦回响')
  await page.waitForFunction(()=>document.body.innerText.includes('暂无夜梦'))
  await clickText('.memory-space-tabs button','双端画像')
  await page.waitForFunction(()=>document.body.innerText.includes('他眼里的你'))
  await clickText('.memory-space-tabs button','记忆星图')
  await page.waitForSelector('.memory-view-empty')
  await back()
  await page.click('.phone-app-icon[aria-label="夜梦回响"]')
  await page.waitForFunction(()=>document.querySelector('.memory-space-tabs [aria-pressed="true"]')?.textContent==='夜梦回响')
  await back()
  await page.click('.phone-app-icon[aria-label="私人相册"]')
  await page.waitForFunction(()=>document.body.innerText.includes('导入照片'))
  await page.evaluate(()=>{
    const data=new DataTransfer()
    const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jv9sAAAAASUVORK5CYII='),character=>character.charCodeAt(0))
    data.items.add(new File([bytes],'smoke.png',{type:'image/png'}))
    const input=document.querySelector('.phone-space input[type=file]')
    input.files=data.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
  })
  await page.waitForSelector('.phone-album-entry img')
  await page.reload({waitUntil:'domcontentloaded'})
  await page.waitForSelector('.qj-home-chat-entry')
  await openChat()
  await page.waitForSelector('.chat-widget summary')
  await page.click('.chat-widget summary')
  const reopened=await frameAt('.chat-widget[open] iframe')
  await waitCaption(reopened,2)
  assert.equal(await reopened.$eval('[data-output="cell-1"]',el=>el.textContent),'白')
  assert.deepEqual(errors,[],'Chat, phone or memory-space navigation produced browser errors')
  console.log('Model tool → in-chat game → phone desktop → shared persistent moves; reorder, assistant isolation, memory and album passed')
  console.log('Qijian browser startup smoke test PASSED')
} catch(error) {
  console.error('Browser errors:',errors)
  if(page)console.error('Current UI:',await page.evaluate(()=>document.body.innerText.slice(0,2000)).catch(()=>''))
  throw error
} finally {
  if(browser) await browser.close()
  preview.kill('SIGTERM')
  model.close()
}
