// 真沙盒模拟样本：普通写法真能点、状态重开恢复、存量双按钮卡活、
// 抛错/联网/读父 DOM 失败可见、伪造消息拒、长卡整体展开、死循环熔断。
// 用法：CHROME_BIN=/opt/hatch/bin/hatch-chromium-sandbox node tests/smoke-sandbox-card.mjs [--shots]
import {strict as assert} from 'node:assert'
import {spawn,execFileSync} from 'node:child_process'
import {mkdirSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import puppeteer from 'puppeteer-core'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'

execFileSync('node',['scripts/build-theme-packs.mjs','theme-packs/dist'],{stdio:'ignore'})
const origin='http://127.0.0.1:5217'
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5217','--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<80&&vite.exitCode===null,'Vite failed')
    await delay(150)
  }
  const executablePath=process.env.CHROME_BIN||'/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),
    headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
  await page.setViewport({width:390,height:844,deviceScaleFactor:2})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const frameOf=async selector=>{
    const element=await page.waitForSelector(selector+' iframe')
    assert.equal(await element.evaluate(node=>node.getAttribute('sandbox')),'allow-scripts','只给 allow-scripts')
    assert.equal(await element.evaluate(node=>node.contentDocument),null,'不透明源，宿主也读不进')
    return sandboxAuthorFrame(element)
  }
  await page.goto(origin+'/tests/browser/sandbox-card.html',{waitUntil:'load'})

  // 1 普通写法：onclick 真能点，计数与状态落盘
  let frame=await frameOf('#ordinary-card')
  await frame.waitForSelector('#patrol')
  await frame.click('#patrol')
  await frame.click('#patrol')
  await frame.waitForFunction(()=>document.querySelector('#count')?.textContent==='2')
  await frame.type('#note','今晚巡逻带手电')
  await frame.click('#save-note')
  await frame.waitForFunction(()=>document.querySelector('#saved')?.textContent.includes('今晚巡逻带手电'))
  // 高度自适应：iframe 高度贴合内容，无框内滚动
  await delay(900)
  const ordinaryBox=await page.$eval('#ordinary-card iframe',node=>({height:node.getBoundingClientRect().height}))
  const ordinaryInner=await frame.evaluate(()=>({scroll:document.documentElement.scrollHeight,client:document.documentElement.clientHeight,
    overflow:getComputedStyle(document.documentElement).overflow}))
  assert.ok(ordinaryBox.height>=ordinaryInner.scroll-2,`整体展开 ${ordinaryBox.height} >= ${ordinaryInner.scroll}`)
  assert.equal(ordinaryInner.overflow,'hidden','框内不滚动')
  console.log('PASS ordinary onclick/addEventListener/input, height',ordinaryBox.height)

  // 2 存量双按钮卡：data-action 垫片活
  frame=await frameOf('#legacy-card')
  await frame.waitForSelector('[data-action="in"]')
  await frame.click('[data-action="in"]')
  await frame.waitForFunction(()=>document.querySelector('[data-output="line"]')?.textContent==='已上班，狐狸到岗',{timeout:5000})
  console.log('PASS legacy data-action double-button card')

  // 3 抛错显示 + 联网拦截 + 读父 DOM 失败
  frame=await frameOf('#broken-card')
  await frame.waitForFunction(()=>document.querySelector('#probe')?.textContent.includes('父 DOM 读取失败'))
  await page.waitForFunction(()=>document.querySelector('#broken-card .qj-sandbox-error')?.textContent.includes('样本脚本抛错'),{timeout:5000})
  await page.waitForFunction(()=>document.querySelector('#broken-card .qj-sandbox-blocked')?.textContent.includes('已拦截'),{timeout:5000})
  console.log('PASS error visible, network blocked, parent DOM denied')

  // 4 伪造消息拒：宿主窗口冒充卡片发高度/错误，不生效
  const before=await page.$eval('#ordinary-card iframe',node=>node.getBoundingClientRect().height)
  await page.evaluate(()=>{
    for(const data of [
      {channel:'qijian-sandbox-v2',token:'forged',kind:'height',height:999},
      {channel:'qijian-sandbox-v2',token:'forged',kind:'error',message:'伪造错误'},
    ])window.postMessage(data,'*')
  })
  await delay(600)
  assert.equal(await page.$eval('#ordinary-card iframe',node=>node.getBoundingClientRect().height),before)
  assert.equal(await page.$eval('#ordinary-card',node=>node.textContent.includes('伪造错误')),false)
  console.log('PASS forged postMessage rejected')

  // 5 长卡整体展开：高度远超小窗，无内滚
  frame=await frameOf('#tall-card')
  await delay(800)
  const tallBox=await page.$eval('#tall-card iframe',node=>node.getBoundingClientRect().height)
  assert.ok(tallBox>700,'长卡整体展开 height='+tallBox)
  console.log('PASS tall card expands inline, height',tallBox)

  // 6 全屏展开/关闭（不重载，状态保留）
  await page.click('#ordinary-card [aria-label="全屏展开卡片"]')
  await page.waitForFunction(()=>document.querySelector('#ordinary-card .qj-sandbox-card')?.classList.contains('is-fullscreen'))
  frame=await frameOf('#ordinary-card')
  assert.equal(await frame.evaluate(()=>document.querySelector('#count')?.textContent),'2')
  await page.click('#ordinary-card [aria-label="关闭全屏"]')
  await page.waitForFunction(()=>!document.querySelector('#ordinary-card .qj-sandbox-card')?.classList.contains('is-fullscreen'))
  console.log('PASS fullscreen toggle keeps live state')

  // 7 状态重开恢复（整页重载）
  await page.reload({waitUntil:'load'})
  frame=await frameOf('#ordinary-card')
  await frame.waitForFunction(()=>document.querySelector('#count')?.textContent==='2'
    &&document.querySelector('#note')?.value==='今晚巡逻带手电')
  frame=await frameOf('#legacy-card')
  await frame.waitForFunction(()=>document.querySelector('[data-output="line"]')?.textContent==='已上班，狐狸到岗')
  console.log('PASS state restored after reload (ordinary + legacy)')

  if(process.argv.includes('--shots')){
    const dir=new URL('../../qijian-sandbox-shots/',import.meta.url).pathname
    mkdirSync(dir,{recursive:true})
    await page.evaluate(()=>window.scrollTo(0,0))
    await delay(400)
    await page.screenshot({path:dir+'flower-chat.png'})
    await page.goto(origin+'/tests/browser/sandbox-card.html?theme=night',{waitUntil:'load'})
    await delay(1200)
    await page.screenshot({path:dir+'night-chat.png'})
    await page.evaluate(()=>document.querySelector('#legacy-card')?.scrollIntoView({block:'start'}))
    await delay(400)
    await page.screenshot({path:dir+'night-legacy.png'})
    await page.goto(origin+'/tests/browser/sandbox-card.html',{waitUntil:'load'})
    await delay(1000)
    await page.evaluate(()=>document.querySelector('#broken-card')?.scrollIntoView({block:'start'}))
    await delay(400)
    await page.screenshot({path:dir+'flower-error.png'})
    console.log('SHOTS',dir)
  }

  // 双助手同一 HTML：换助手必须重建卡片，不能继续前一个助手的 JS 状态。
  await page.click('#switch-owner')
  frame=await frameOf('#ordinary-card')
  await frame.waitForFunction(()=>document.querySelector('#count')?.textContent==='0')
  await frame.click('#patrol')
  await frame.waitForFunction(()=>document.querySelector('#count')?.textContent==='1')
  await delay(600)
  await page.click('#switch-owner')
  frame=await frameOf('#ordinary-card')
  await frame.waitForFunction(()=>document.querySelector('#count')?.textContent==='2')
  console.log('PASS assistant scope isolation')

  // 本卡锚点无需外网，按普通网页写法点击应滚动到目标而非导航。
  await page.click('#anchor-card [aria-label="全屏展开卡片"]')
  frame=await frameOf('#anchor-card')
  await frame.waitForFunction(()=>document.documentElement.classList.contains('qj-full'))
  assert.equal(await frame.$eval('#jump',el=>el.getAttribute('href')),'#section')
  await frame.click('#jump')
  await frame.waitForFunction(()=>document.documentElement.scrollTop>0)
  assert.equal(await page.$eval('#anchor-card',el=>!!el.querySelector('.qj-sandbox-blocked')),false)
  await page.click('#anchor-card [aria-label="关闭全屏"]')
  console.log('PASS internal anchor scrolls within card')

  // 作者 iframe 自行导航不得发出请求，目标是本地的无敏感数据探针。
  const navRequests=[]
  page.on('request',request=>{if(request.url().includes('/__qj_local_nav_probe'))navRequests.push(request.url())})
  await page.click('#navigation-card [aria-label="全屏展开卡片"]')
  frame=await frameOf('#navigation-card')
  await frame.waitForFunction(()=>document.documentElement.classList.contains('qj-full'))
  await frame.click('#nav')
  await page.waitForFunction(()=>document.querySelector('#navigation-card .qj-sandbox-blocked')?.textContent.includes('已拦截'))
  assert.deepEqual(navRequests,[])
  await page.click('#navigation-card [aria-label="关闭全屏"]')
  console.log('PASS author iframe navigation blocked before network')

  // 实际聊天页双主题：组件自己一圈边，主题不得恢复气泡的第二圈。
  for(const [theme,width] of [['flower',390],['night',320]]){
    await page.setViewport({width,height:844,deviceScaleFactor:2})
    await page.goto(origin+'/tests/browser/chat-sandbox-frame.html?theme='+theme,{waitUntil:'load'})
    await page.waitForSelector('.qj-chat .qj-sandbox-card')
    const bubble=await page.$eval('.qj-chat .qj-ai-bubble',el=>{
      const css=getComputedStyle(el)
      return [css.borderTopWidth,css.boxShadow,css.backgroundColor,css.padding]
    })
    assert.deepEqual(bubble,['0px','none','rgba(0, 0, 0, 0)','0px'])
    assert.equal(await page.$eval('.qj-chat .qj-sandbox-card',el=>getComputedStyle(el).borderTopWidth),'1px')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    console.log('PASS actual chat card has one frame',theme,width)
  }
  // 真正用户入口：带头像框与顶栏的私聊/群聊，用坐标点击真实 iframe，
  // 不能只检查 CSS class 或用 evaluate.click() 跳过元素遮挡。每次开/关
  // 不重载；点击重新加载应从既有存档恢复，而非第一次挂载的旧初值。
  for(const [surface,theme,width] of [['private','flower',390],['private','night',320],['group','flower',390],['group','night',320]]){
    await page.setViewport({width,height:844,deviceScaleFactor:2,hasTouch:true,isMobile:true})
    await page.goto(origin+'/tests/browser/chat-sandbox-frame.html?theme='+theme+'&surface='+surface,{waitUntil:'load'})
    const host=(surface==='group'?'.qj-circle-chat':'.qj-chat')+' .qj-sandbox-card'
    frame=await frameOf(host)
    await frame.waitForSelector('#patrol')
    const baseline=Number(await frame.$eval('#count',el=>el.textContent))
    await page.click(host+' [aria-label="全屏展开卡片"]')
    await frame.waitForFunction(()=>document.documentElement.classList.contains('qj-full'))
    await frame.tap('#patrol')
    await frame.waitForFunction(n=>document.querySelector('#count')?.textContent===String(n+1)
      &&document.querySelector('#count')?.dataset.saved===String(n+1),{timeout:5000},baseline)
    await page.tap(host+' [aria-label="关闭全屏"]')
    await frame.waitForFunction(()=>!document.documentElement.classList.contains('qj-full'))
    const oldFrame=await page.$(host+' iframe')
    await page.tap(host+' [aria-label="重新加载卡片"]')
    await page.waitForFunction((selector,previous)=>document.querySelector(selector+' iframe')!==previous,{},host,oldFrame)
    frame=await frameOf(host)
    await frame.waitForFunction(n=>document.querySelector('#count')?.textContent===String(n+1),{timeout:5000},baseline)
    console.log('PASS actual chat fullscreen touch, close and reload state',surface,theme,width)
    if(surface==='private'&&theme==='flower'){
      // 真写入失败时，桥不能替作者谎报已保存。只阻断测试桶写入，
      // 不影响应用的其它散键存档。
      await page.evaluate(()=>{const prior=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){
        if(String(key).startsWith('ai-home.widgetContext.'))throw Error('测试空间不足')
        return prior.call(this,key,value)
      }})
      await frame.tap('#patrol')
      await page.waitForFunction(selector=>document.querySelector(selector+' .qj-sandbox-error')?.textContent.includes('状态保存失败'),{},host)
      assert.equal(await frame.$eval('#count',el=>el.dataset.saved),String(baseline+1))
      console.log('PASS actual chat storage failure visible, no false saved receipt')
    }
  }
  await page.setViewport({width:390,height:844,deviceScaleFactor:2})

  // 8 看门狗重载隔离：模拟原生标记，上一代武装卡先暂停、点运行才跑
  await page.goto(origin+'/tests/browser/sandbox-card.html',{waitUntil:'load'})
  await delay(1200)
  await page.evaluateOnNewDocument(()=>{window.AiHomeBars={consumeWatchdogReload:()=>true}})
  await page.reload({waitUntil:'load'})
  await page.waitForFunction(()=>document.querySelector('#ordinary-card .qj-sandbox-dead')?.textContent.includes('已先暂停'),{timeout:8000})
  await page.click('#ordinary-card .qj-sandbox-dead button')
  frame=await frameOf('#ordinary-card')
  await frame.waitForFunction(()=>document.querySelector('#count')?.textContent==='2')
  console.log('PASS watchdog-reload quarantine pauses suspect card until run')

  // 9 死循环：进程隔离时页内熔断；同进程时宿主同冻（原生看门狗重载兜底，
  // 本地 Chromium 实测同冻，见报告残留）。两者必居其一，不许静默装活。
  await page.goto(origin+'/tests/browser/sandbox-card.html?loop=1',{waitUntil:'load'})
  await delay(3000)
  const hostAlive=await Promise.race([
    page.evaluate(()=>document.querySelector('#loop-card')?.textContent.slice(0,120)),
    delay(4000).then(()=>'HOST-FROZEN')])
  if(hostAlive==='HOST-FROZEN'){
    console.log('PASS dead-loop freeze reproduced in-process; native watchdog reload is the melt path on device')
  }else{
    await page.waitForFunction(()=>document.querySelector('#loop-card .qj-sandbox-dead')?.textContent.includes('无响应'),{timeout:20000})
    console.log('PASS dead-loop circuit breaker (isolated process)')
  }

  assert.deepEqual(errors.filter(e=>!e.includes('样本脚本抛错')),[],'host page errors: '+errors.join('; '))
  console.log('PASS sandbox-card smoke all')
}finally{await browser?.close();vite.kill()}
