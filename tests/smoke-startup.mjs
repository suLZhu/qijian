import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import puppeteer from 'puppeteer-core'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'

// Deterministic local OpenAI-compatible endpoint. The app still uses its
// real composer, model transport, streaming tool loop and desktop storage.
const gameTitle='五子棋联调'
const toolResults=[]
let balanceQuota=5000000
const model=createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*')
  res.setHeader('Access-Control-Allow-Headers','authorization,content-type')
  res.setHeader('Access-Control-Allow-Methods','POST,OPTIONS')
  if(req.method==='OPTIONS'){res.writeHead(204).end();return}
  // 中转余额监控：自定义供应商默认查 /api/usage/token/，mock 给递减余额模拟真实扣费。
  if(req.url?.startsWith('/api/usage/token/')&&req.method==='GET'){
    balanceQuota-=25000
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:{total_available:balanceQuota}}))
    return
  }
  if(req.url!=='/v1/chat/completions'||req.method!=='POST'){res.writeHead(404).end();return}
  let raw=''
  for await(const chunk of req)raw+=chunk
  const body=JSON.parse(raw)
  if(body.stream===false){
    let turn
    try{turn=JSON.parse(body.messages.at(-1).content)}catch{}
    const data=turn?.event==='user_action'
      ? {type:'gomoku_move',row:2,column:(turn.state.moves.length+1)/2,comment:'跟你下一手。'}
      : {type:'gomoku_comment',comment:'继续下棋吧。'}
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(data)}}]}))
    return
  }
  const tool=body.messages.findLast(row=>row.role==='tool'&&row.tool_call_id==='game-smoke')
  let delta,usage
  let turn
  try{turn=JSON.parse(body.messages.at(-1).content)}catch{}
  if(turn?.event==='user_action'||turn?.event==='app_opened'||turn?.event==='game_finished'){
    // 互动回复已改流式（requestInteractiveReply stream:true），mock 同口径流式回 JSON。
    const data=turn.event==='user_action'
      ? {type:'gomoku_move',row:2,column:(turn.state.moves.length+1)/2,comment:'跟你下一手。'}
      : {type:'gomoku_comment',comment:'继续下棋吧。'}
    delta={content:JSON.stringify(data)}
  }else if(tool){
    usage={prompt_tokens:17,completion_tokens:5,prompt_tokens_details:{cached_tokens:4}}
    toolResults.push(JSON.parse(tool.content))
    delta={reasoning_content:'按已完成的工具结果提供棋盘。',content:'桌面和聊天都可以下棋。'}
  }else if(body.tools?.some(row=>row.function?.name==='phone_widget_mount')){
    usage={prompt_tokens:11,completion_tokens:3,prompt_tokens_details:{cached_tokens:2}}
    delta={tool_calls:[{index:0,id:'game-smoke',type:'function',function:{name:'phone_widget_mount',
      arguments:JSON.stringify({operation:'create',title:gameTitle,game:'gomoku',embed:true})}}]}
  }else{
    delta={content:'模拟模型响应'}
  }
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const frame=payload=>'data: '+JSON.stringify(payload)+'\n\n'
  const stats=usage?frame({choices:[],usage}):''
  res.end(frame({choices:[{delta,finish_reason:'stop'}]})+stats+stats+'data: [DONE]\n\n')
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
  browser=await puppeteer.launch({executablePath,headless:true,pipe:isSandboxChrome(executablePath),args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']})
  page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
  page.setDefaultTimeout(12000)
  await page.setViewport({width:393,height:852,deviceScaleFactor:2})
  page.on('pageerror', error=>errors.push('PAGE: '+error.stack))
  page.on('console', event=>{if(event.type()==='error')errors.push('CONSOLE: '+event.text())})
  page.on('requestfailed', request=>errors.push('NETWORK: '+request.url()+' '+request.failure()?.errorText))
  await page.evaluateOnNewDocument(endpoint=>{
    // Reproduce an existing installation with only a header and no board.
    // The old assetId attachment and scoped move data must stay usable without re-mounting it.
    if(location.protocol!=='http:'||localStorage.getItem('smoke-seeded'))return
    const save=(key,value)=>localStorage.setItem('ai-home.'+key,JSON.stringify(value))
    save('vendors',[{id:'smoke',name:'本地联调',endpoint,keys:[{id:'smoke-key',value:'local-test-key'}],models:[{id:'smoke-chat',selected:true}]}])
    save('modelProfiles',[{id:'smoke-model',vendorId:'smoke',endpoint,model:'smoke-chat'}])
    save('defaultModel','smoke-model')
    const person='assistant-yanweixi',legacyId='legacy-gomoku'
    const scope=['local','local',person,'1']
    const item=(id,type,size,x,y,state={})=>({id,type,size,x,y,state,hidden:false})
    save('phoneLayout.'+encodeURIComponent(JSON.stringify(scope)),{schemaVersion:1,kind:'desktop',items:[
      item('dream','dream','4×2',0,0),item('memory','memory','1×1',0,2),item('album','album','2×2',1,2),
      item(legacyId,'custom','2×2',0,4,{title:'旧五子棋',config:{html:'<p>黑棋 / 新开局</p>',js:'',css:''}}),
      item('sandbox-note','custom','2×2',2,4,{title:'便签联调',config:{
        html:'<input data-input="note"><button data-action="save">保存</button><output data-output="note"></output>',
        js:"qijian.onAction((action,fields)=>qijian.render('note',fields.note))",css:'',
      }}),
    ]})
    save('widgetContext.'+encodeURIComponent(JSON.stringify([...scope,legacyId])),{moves:[112],note:'保留旧存档'})
    save('conversations',{[person]:[{id:'legacy-chat',title:'旧聊天',updatedAt:'2026-12-01T00:00:00Z',messages:[
      {id:'legacy-game-message',role:'assistant',content:'',attachments:[{type:'application/x-qijian-widget',name:'旧五子棋',size:0,assetId:legacyId}]},
    ]}]})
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
  await page.waitForSelector('.qj-home-chat-entry')
  await page.waitForSelector('.qj-launch-splash',{hidden:true,timeout:15000});assert.equal(await page.$('video'),null,'Launch video unexpectedly mounted')
  await page.evaluate(async()=>{await Promise.all(Array.from(document.querySelectorAll('img.ui-icon-image')).map(el=>el.decode()))})
  const icons=await page.evaluate(()=>Array.from(document.querySelectorAll('.ui-icon-image')).map(el=>{
    const r=el.getBoundingClientRect(), css=getComputedStyle(el)
    return {width:r.width,height:r.height,tag:el.tagName,loaded:el.tagName==='IMG'?el.complete&&el.naturalWidth>0:[css.maskImage,getComputedStyle(el,'::after').maskImage].some(mask=>mask.includes('/ui-icons/'))}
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
  // A valid asset reference is not enough: the Android regression hid the
  // solid glyph and could leave the replacement layer completely transparent.
  const assertGlyphPaint=async(selector,{whole=false}={})=>{
    await page.waitForSelector(selector,{visible:true})
    const clip=await page.$eval(selector,el=>{
      const r=el.getBoundingClientRect()
      return {x:Math.floor(r.left+scrollX),y:Math.floor(r.top+scrollY),width:Math.ceil(r.width),height:Math.ceil(r.height)}
    })
    const withIcon=await page.screenshot({clip})
    const hide=await page.addStyleTag({content:selector+'{visibility:hidden!important}'})
    try {
      const withoutIcon=await page.screenshot({clip})
      assert(!Buffer.from(withIcon).equals(Buffer.from(withoutIcon)),'Icon is present in the DOM but paints no pixels: '+selector)
      if(whole){
        // A remaining filled detail (e.g. the photo sun) is not a whole icon.
        const coverage=await page.evaluate(async(a,b)=>{
          async function pixels(base64){
            const img=new Image();img.src='data:image/png;base64,'+base64;await img.decode()
            const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height
            const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0)
            return ctx.getImageData(0,0,img.width,img.height)
          }
          const [one,two]=await Promise.all([pixels(a),pixels(b)])
          let x0=one.width,x1=0,y0=one.height,y1=0,count=0
          for(let y=0;y<one.height;y++)for(let x=0;x<one.width;x++){
            const i=4*(y*one.width+x)
            if(Math.max(...[0,1,2].map(ch=>Math.abs(one.data[i+ch]-two.data[i+ch])))<25)continue
            count++;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y)
          }
          return {area:count/(one.width*one.height),width:(x1-x0+1)/one.width,height:(y1-y0+1)/one.height}
        },Buffer.from(withIcon).toString('base64'),Buffer.from(withoutIcon).toString('base64'))
        assert(coverage.area>=.07&&coverage.width>=.45&&coverage.height>=.45,'Icon lost its outline: '+selector+' '+JSON.stringify(coverage))
      }
    } finally { await hide.evaluate(el=>el.remove()) }
  }
  await assertGlyphPaint('.qj-preview-home .ui-icon-default')

  const clickText=async(selector,text)=>{
    await page.waitForFunction((selector,text)=>[...document.querySelectorAll(selector)].some(el=>el.textContent.trim()===text),{},selector,text)
    await page.evaluate((selector,text)=>[...document.querySelectorAll(selector)].find(el=>el.textContent.trim()===text).click(),selector,text)
  }
  const gameIcon='.mini-canvas-grid button[aria-label="'+gameTitle+'"]'
  const back=()=>page.click('.qj-topbar button[aria-label="返回"]')
  const openChat=()=>page.click('.qj-home-chat-entry')
  const turn=(scope,text)=>page.waitForFunction((scope,text)=>document.querySelector(scope+' .qj-gomoku [role=status]')?.textContent===text,{},scope,text)
  const cell=(scope,row,column)=>scope+' button[aria-label="第'+row+'行第'+column+'列"]'
  const verifyBoard=async(scope)=>{
    await page.waitForSelector(scope+' .qj-gomoku-board',{visible:true})
    await page.$eval(scope+' .qj-gomoku-board',el=>el.scrollIntoView({block:'center',behavior:'instant'}))
    assert(await page.$eval(scope+' .qj-gomoku-board',el=>{
      const size=el.getBoundingClientRect()
      const first=el.firstElementChild,last=el.lastElementChild
      const target=el.querySelector('button:not(:disabled)')
      const tap=target?.getBoundingClientRect()
      return el.getAttribute('aria-label')==='15×15 五子棋棋盘'&&el.children.length===225&&
        size.width>190&&size.width<=window.innerWidth&&Math.abs(size.width-size.height)<2&&
        first.getBoundingClientRect().width>10&&last.getBoundingClientRect().height>10&&
        getComputedStyle(first,'::before').height!=='0px'&&
        tap&&document.elementFromPoint(tap.left+tap.width/2,tap.top+tap.height/2)?.closest('button')===target
    }), '15×15 board must be visible and tappable at narrow phone width')
  }
  await openChat()
  await page.waitForSelector('.qj-compose-input')
  // 窗口 token 细线已清理：顶栏无进度条/换窗提醒残留
  assert.equal(await page.$('.qj-window-tokens'),null)
  await clickText('.chat-widget summary','旧五子棋')
  const legacyChat='.chat-widget[open]'
  await turn(legacyChat,'黑棋落子')
  await verifyBoard(legacyChat)
  assert(await page.$(legacyChat+' [data-stone=black][aria-label="第8行第8列，黑棋"]'))
  await clickText('.chat-widget summary','旧五子棋')
  await page.type('.qj-compose-input','在桌面挂载一个五子棋，并放进这条聊天')
  await page.click('.qj-send[aria-label="发送"]')
  // 219：添加组件全自动，不再弹确认，直接生成。
  await page.waitForSelector('.chat-widget summary')
  await page.waitForFunction(()=>document.body.innerText.includes('桌面和聊天都可以下棋。'))
  assert.equal(toolResults.length,1)
  assert.equal(toolResults[0].ok,true)
  assert.equal(toolResults[0].title,gameTitle)
  await page.click('button[aria-label="聊天工具"]')
  await page.waitForSelector('button[aria-label="Token 明细"]',{visible:true})
  for(const icon of ['camera','photo','file','plug','chart'])await assertGlyphPaint('.qj-tools-panel [data-icon="'+icon+'"]',{whole:true})
  await page.click('button[aria-label="Token 明细"]')
  const record='.qj-turn-tokens .qj-token-record'
  await page.waitForSelector(record+' summary',{visible:true})
  assert.equal(await page.$eval(record+' summary .qj-token-record-total',el=>el.textContent),'用量：36')
  await page.click(record+' summary')
  const recordedParts=await page.$$eval(record+'[open] dl>div',rows=>Object.fromEntries(rows.map(r=>[r.firstElementChild.textContent,r.lastElementChild.textContent])))
  assert.match(recordedParts['创建组件：'],/^[1-9]\d*$/,'the actual tool round wrote a component estimate')
  assert.match(recordedParts['操作工具：'],/^[1-9]\d*$/)
  await page.click('button[aria-label="关闭 Token 明细"]')

  const translate='.qj-chat details.reasoning .qj-reasoning-translate'
  await page.waitForSelector(translate)
  assert.equal(await page.$eval(translate,el=>el.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true})),false)
  await page.click('.qj-chat details.reasoning > summary')
  await page.waitForFunction(selector=>document.querySelector(selector)?.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true}),{},translate)
  assert(await page.$eval(translate,el=>{
    const icon=el.querySelector('.ui-icon-default'), button=el.getBoundingClientRect()
    const header=el.closest('details').querySelector(':scope > summary').getBoundingClientRect()
    return [getComputedStyle(icon).maskImage,getComputedStyle(icon,'::after').maskImage].some(mask=>mask.includes('/ui-icons/translate.png')) &&
      icon.getBoundingClientRect().width<=14 &&
      button.top>=header.top-1 && button.right<=header.right+1 && button.left>=header.left-1 &&
      button.bottom<=header.bottom+1
  }),'The small translation icon shares the reasoning header row')
  await page.click('.qj-chat details.reasoning > summary')
  assert.equal(await page.$eval(translate,el=>el.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true})),false)
  await clickText('.chat-widget summary',gameTitle)
  const inChat='.chat-widget[open]'
  await verifyBoard(inChat)
  await turn(inChat,'黑棋落子')
  await page.click(cell(inChat,1,1))
  await turn(inChat,'黑棋落子')
  // 215 顶栏瘦身：情绪/生活钮移除，只剩手机+切换；小人常驻名字右。
  assert.equal(await page.$('.qj-chat-topbar [aria-label="情绪看板"]'),null,'mood board button should leave the chat top bar')
  assert.equal(await page.$('.qj-chat-topbar [aria-label="自主生活"]'),null,'life button should leave the chat top bar')
  await assertGlyphPaint('.qj-chat-topbar .qj-chat-mood .ui-icon-default')
  await page.click('.qj-topbar [aria-label="打开小手机"]')
  // 三空间：公共页冰箱贴窗口+一周日历带+图标网格，点侧签 01 进自己房间。
  await page.waitForSelector('[data-space="public"] .qj-fridge-window')
  await page.waitForSelector('[data-space="public"] .qj-week-band')
  assert.deepEqual(await page.$$eval('.phone-launcher-dock button',rows=>rows.map(row=>row.getAttribute('aria-label'))),['聊天','通话','记忆回廊','中转账本'],'public dock should carry chat/call/memory/ledger')
  // 207 精修几何：索引签中上部贴边且压过快捷栏把手可点、底部无分页点、
  // 日历/游戏上下两张卡且右侧留白避开索引签。
  assert.equal(await page.$('.qj-bottom'),null,'mini phone should not carry bottom pagination dots')
  // 等空间入场动画（translateX 290ms）结束再量几何，否则卡片右留白被动画吃掉。
  await page.waitForFunction(()=>{
    const cal=document.querySelector('.qj-fridge-window')?.getBoundingClientRect()
    return cal&&innerWidth-cal.right>=24
  })
  const phoneGeom=await page.evaluate(()=>{
    const tabs=[...document.querySelectorAll('.mini-space-tab')].map(el=>{
      const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
      return {topPct:100*r.top/innerHeight,rightGap:innerWidth-r.right,width:r.width,
        radius:getComputedStyle(el).borderRadius,hit:hit===el||el.contains(hit)}
    })
    const cal=document.querySelector('.qj-week-band').getBoundingClientRect()
    const game=document.querySelector('.mini-public-apps').getBoundingClientRect()
    const handleEl=document.querySelector('.qj-shade-trigger')
    const hr=handleEl?.getBoundingClientRect()
    const handleHit=hr?document.elementFromPoint(hr.left+hr.width/2,hr.top+hr.height/2):null
    const handle=hr?{left:hr.left,right:hr.right,top:hr.top,bottom:hr.bottom,
      hit:handleHit===handleEl||handleEl.contains(handleHit)}:null
    const tabRects=[...document.querySelectorAll('.mini-space-tab')].map(el=>el.getBoundingClientRect())
    const handleOverlapsTab=!!hr&&tabRects.some(r=>hr.left<r.right&&hr.right>r.left&&hr.top<r.bottom&&hr.bottom>r.top)
    return {tabs,handle,handleOverlapsTab,cal:{bottom:cal.bottom,rightGap:innerWidth-cal.right},game:{top:game.top,rightGap:innerWidth-game.right}}
  })
  assert(phoneGeom.tabs[0].topPct>=18&&phoneGeom.tabs[0].topPct<=22,'index tabs should sit at top 18-22%: '+JSON.stringify(phoneGeom.tabs))
  assert(phoneGeom.tabs.every(tab=>tab.rightGap===0&&tab.hit),'index tabs should be flush right and tappable: '+JSON.stringify(phoneGeom.tabs))
  // 208：把手不在签区——与三签零重叠且自身中心可点。
  assert(phoneGeom.handle&&!phoneGeom.handleOverlapsTab&&phoneGeom.handle.hit,'quick handle should avoid the tab column and stay tappable: '+JSON.stringify(phoneGeom.handle))
  // 224 条目17：侧签再窄（选中 18 / 未选 13，左端大圆角、无框）。
  assert(phoneGeom.tabs[0].width>=17&&phoneGeom.tabs[0].width<=19&&phoneGeom.tabs[1].width>=12&&phoneGeom.tabs[1].width<=14,'tab widths off spec: '+JSON.stringify(phoneGeom.tabs))
  assert(phoneGeom.tabs.every(tab=>tab.radius.startsWith('14px')),'tab left radius off spec: '+JSON.stringify(phoneGeom.tabs))
  assert(phoneGeom.game.top>=phoneGeom.cal.bottom,'public apps should stack below week band')
  assert(phoneGeom.cal.rightGap>=24&&phoneGeom.game.rightGap>=24,'cards should keep right clearance for tabs: '+JSON.stringify(phoneGeom))
  await page.click('[data-space-tab="space_1"]')
  await page.waitForSelector(gameIcon)
  assert.equal(await page.$('.mini-canvas-grid [aria-label="情绪看板"]'),null)
  await assertGlyphPaint(gameIcon+' .ui-icon-default',{whole:true})
  for(const icon of ['相册','糖果柜','书房'])await assertGlyphPaint('.phone-launcher-dock [aria-label="'+icon+'"] .phone-object-icon')
  assert.equal(await page.$('.mini-canvas-grid [aria-label="糖罐"]'),null,'sugar jar should live in public, not private room')
  assert.deepEqual(await page.$$eval('.phone-launcher-dock button',rows=>rows.map(row=>row.getAttribute('aria-label'))),['相册','糖果柜','书房'])
  const inPhone='.phone-open-widget'
  await page.click(gameIcon)
  await verifyBoard(inPhone)
  await turn(inPhone,'黑棋落子')
  assert(await page.$(inPhone+' [data-stone=black][aria-label="第1行第1列，黑棋"]'))
  assert(await page.$(inPhone+' [data-stone=white][aria-label="第2行第1列，白棋"]'))
  await back()
  await page.click('.mini-canvas-grid button[aria-label="旧五子棋"]')
  await turn(inPhone,'黑棋落子')
  await verifyBoard(inPhone)
  assert(await page.$(inPhone+' [data-stone=black][aria-label="第8行第8列，黑棋"]'))
  await page.waitForNetworkIdle({idleTime:300,timeout:30000})
  await back()
  await page.click('.mini-canvas-grid button[aria-label="便签联调"]')
  const iframe=await page.waitForSelector(inPhone+' iframe')
  const sandbox=await sandboxAuthorFrame(iframe)
  await sandbox.waitForSelector('[data-input=note]')
  await sandbox.type('[data-input=note]','沙盒照常使用')
  await sandbox.click('[data-action=save]')
  await sandbox.waitForFunction(()=>document.querySelector('[data-output=note]')?.textContent==='沙盒照常使用')
  await back()
  assert.ok(await page.$('.qj-topbar button[aria-label="切换助手"]'),'phone room switching should live in top bar')
  assert.ok(await page.$(gameIcon),'Private room lost the original assistant app')
  await page.click('[data-space-tab="public"]')
  await page.waitForSelector('.phone-launcher-dock button[aria-label="记忆回廊"]')
  await page.click('.phone-launcher-dock button[aria-label="记忆回廊"]')
  await page.waitForSelector('.qj-topbar button[aria-label="切换助手"]')
  await page.click('.qj-topbar button[aria-label="切换助手"]')
  await page.waitForSelector('[data-memory-scene="corridor"] .memory-corridor-empty')
  assert(await page.$('[data-memory-scene="corridor"] button[aria-label="搜索记忆"]'),'Corridor search magnifier missing')
  assert.equal(await page.$$('.memory-space-tabs,.memory-space-status,.memory-emotion-filters').then(rows=>rows.length),0,'Phone should not render management navigation')
  await back()
  await page.click('.mini-public-apps button[aria-label="夜梦回响"]')
  await page.waitForSelector('[data-memory-scene="dream"] [data-dream-cover=true]')
  await back()
  await page.click('[data-space-tab="space_1"]')
  await page.waitForSelector('.phone-launcher-dock button[aria-label="相册"]')
  await page.click('.phone-launcher-dock button[aria-label="相册"]')
  await page.waitForFunction(()=>document.body.innerText.includes('导入照片'))
  await page.evaluate(()=>{
    const data=new DataTransfer()
    const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jv9sAAAAASUVORK5CYII='),character=>character.charCodeAt(0))
    data.items.add(new File([bytes],'smoke.png',{type:'image/png'}))
    const input=document.querySelector('.private-album input[type=file]')
    input.files=data.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
  })
  await page.waitForSelector('.album-grid-tile img')
  await page.reload({waitUntil:'domcontentloaded'})
  await page.waitForSelector('.qj-home-chat-entry')
  await page.waitForSelector('.qj-launch-splash',{hidden:true,timeout:15000});assert.equal(await page.$('video'),null,'Launch video unexpectedly mounted')
  await openChat()
  await page.waitForSelector('.chat-widget summary')
  await clickText('.chat-widget summary',gameTitle)
  await verifyBoard(inChat)
  assert(await page.$(inChat+' [data-stone=white][aria-label="第2行第1列，白棋"]'))
  for(let column=2;column<=5;column++){
    await page.$eval(cell(inChat,1,column),el=>el.click())
    if(column<5)await turn(inChat,'黑棋落子')
  }
  await turn(inChat,'黑棋获胜')
  await page.waitForNetworkIdle({idleTime:300,timeout:30000})
  assert.equal(await page.$$eval(inChat+' .qj-gomoku-cell:not(:disabled)',rows=>rows.length),0)
  await clickText(inChat+' .qj-gomoku-bar button','新开局')
  await turn(inChat,'黑棋落子')
  assert.equal(await page.$$eval(inChat+' [data-stone]',rows=>rows.length),0)
  assert.deepEqual(errors,[],'Chat, phone or memory-space navigation produced browser errors')
  console.log('Model tool → 15×15 game → shared moves, win/reset; legacy recovery, sandbox, desktop, album and memory passed')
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

// CI uses startup smoke as its browser entry point. Also run the focused UI
// contracts against source so browser fixtures cannot silently drift again.
await import('./smoke-ui-regressions.mjs')
// 215 CI rerun
// 215 CI rerun 2

// 235 CI retrigger (Maven 429)
// retrigger 2
