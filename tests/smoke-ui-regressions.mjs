import {strict as assert} from 'node:assert'
import {readdirSync} from 'node:fs'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'
import {execFileSync} from 'node:child_process'
// 226：三套主题是独立包文件，夹具导入前先构建到 theme-packs/dist
execFileSync('node',['scripts/build-theme-packs.mjs','theme-packs/dist'],{stdio:'ignore'})
import {checkIconPixelMatrix} from './icon-pixel-matrix.mjs'
import {checkSettingsHeaderPrints} from './settings-header-prints.mjs'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'

// memory-auto-rules / memory-governance-compact 已移出：记忆全重做后旧自动整理与
// 治理面板整删、夹具文件随之删除，现行等价覆盖在 memory-privacy-gate 与记忆单测。
const fixtures=[
  'system-setup-dialog','dialog-shell-unified','popups-compact-theme','feedback-visual-layout','voice-call','chat-composer-voice','chat-quick-grid','voice-call-entry','voice-call-permission','phone-call-native','voice-recognition-fallback','chat-history-vision-fallback','autonomy-simulated-call',
  'theme-icons','flower-icon-relief','chat-composer-token','chat-poster-four-long','chat-shell-controls','settings-form','chat-topbar',
  'chat-bubble-details','chat-background-reply','reply-durable-commit','workflow-tool-user-return','native-audio-understanding','native-audio-settings','chat-notebook','home-grouped-sidebar','workflow-shell','autonomy-tools-settings','autonomous-app-lock','autonomy-pulse-runtime','autonomy-backup-roundtrip','assistant-backup-roundtrip','large-operit-roundtrip','phone-shared-desktop','fridge-text-first','phone-route-repair','workflow-runtime','workflow-panel','time-select-no-moments','workflow-assistant-chat',
  'theme-component-coverage','batch-a-theme-relief','inline-expand-controls','settings-paper-overlays','settings-paper-skins','settings-grey-controls','skill-workbench','settings-surfaces','phone-files-chat','sandbox-scroll','settings-all-pages','settings-maintenance','token-usage-history','provider-settings-shell','usage-assistant-totals','model-picker-layout','model-aggregates','provider-themed-narrow','settings-back-hierarchy','worldbook-search-flow','memory-privacy-gate','antigravity-gateway','mcp-settings-session','chat-mcp-mount','chat-phone-dialogs','shell-compact-theme','edit-and-resend','chat-send-error','chat-follow-latest','chat-photo-album','chat-animated-images','chat-sticker-bounds','chat-composer-ime','chat-draft-isolation','chat-stream-isolation','circle-composer-ime','circle-crayon-paper','rain-radio','circle-model-connect','chat-reasoning-position','emoji-picker-density','sticker-restore','sticker-management','chat-injection-assistant','subscription-usage-dropdown','subscription-device-dialog','subscription-layout','request-diagnostics','scrapbook-theme','window-home','home-marks','home-shade','home-native-paint','launch-splash',
]

// Startup runs the curated core suite. The explicit expanded pass exercises
// every other fixture through the same real Vite/browser harness.
// These pages need dedicated drivers: the core icon matrix pixel test or
// standalone widget scripts for sandbox state, trusted clicks, and reload.
const specialisedFixtures=new Set(['icon-system-matrix','phone-widget-persistence','phone-widget-realtime','phone-widget-styles','phone-widget-links','phone-widget-shared-scope'])
const expanded=process.argv.includes('--expanded')
const selectedFixtures=expanded
  ? readdirSync(new URL('./browser/',import.meta.url))
      .filter(name=>name.endsWith('.html'))
      .map(name=>name.slice(0,-5))
      .filter(name=>!fixtures.includes(name)&&!specialisedFixtures.has(name))
      .sort()
  : fixtures
const filter=process.argv.filter(arg=>arg!=='--expanded').slice(2)
for(const name of filter)assert(selectedFixtures.includes(name),'Unknown fixture in this suite: '+name)
const tests=filter.length?selectedFixtures.filter(name=>filter.includes(name)):selectedFixtures
assert(tests.length>0,'No fixtures selected')
const scenarios=tests.flatMap(name=>name==='chat-vision-protocols'
  ? ['openai','responses','anthropic','gemini'].map(protocol=>({name,protocol}))
  : name==='chat-mcp-mount'
    ? ['direct','aggregate'].map(protocol=>({name,protocol}))
    : ['circle-crayon-paper','phone-shared-desktop','fridge-text-first','rain-radio','chat-notebook','chat-poster-four-long','sandbox-scroll','workflow-line-label'].includes(name)
      ? [{name},{name,theme:'narrow',width:320}]
    : name==='chat-quick-grid'
      ? [{name},{name,theme:'reduced-motion',width:320}]
    : name==='scrapbook-theme'
      ? [{name},{name,theme:'crayon'},{name,theme:'crayon-native',width:320}]
    : name==='settings-paper-skins'
      ? [{name},{name,theme:'crayon'}]
  : name==='ui-density-theme-audit'
      ? [{name},{name,theme:'crayon',width:320},{name,theme:'theme',width:320}]
  : name==='home-marks'
      ? [{name},{name,theme:'custom'}]
      : [{name}])

// Same real SugarJar/ChatHtmlPreview path as the phone. Trusted touch, not
// synthetic scrollTop, must get to the clipped card's actual final button.
async function checkSandboxScroll(page){
  await page.waitForSelector('.qj-sugar-cards button')
  await page.tap('.qj-sugar-cards button')
  const outer=await page.waitForSelector('.qj-sugar-card iframe')
  const author=await sandboxAuthorFrame(outer)
  await author.waitForSelector('#last')
  await author.waitForFunction(()=>document.body.scrollHeight>document.body.clientHeight+30&&getComputedStyle(document.body).overflowY==='auto')
  const session=await page.createCDPSession()
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const reachEnd=async()=>{
    for(let pass=0;pass<9;pass++){
      const state=await author.evaluate(()=>({top:document.body.scrollTop+document.documentElement.scrollTop,bottom:document.querySelector('#last').getBoundingClientRect().bottom,client:document.body.clientHeight}))
      if(state.top>0&&state.bottom<=state.client+3)return
      await outer.scrollIntoView()
      const box=await outer.boundingBox(),height=page.viewport().height
      const x=Math.round(box.x+box.width/2),y0=Math.round(Math.min(height-25,box.y+box.height-25)),y1=Math.round(Math.max(35,box.y+35))
      assert.ok(y0-y1>70,'card not visible enough for a swipe')
      await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:y0}]})
      for(let i=1;i<=12;i++){await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:Math.round(y0+(y1-y0)*i/12)}]});await wait(25)}
      await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await wait(180)
    }
    throw Error('长卡片无法从触屏滑到最后一行：'+JSON.stringify(await author.evaluate(()=>({top:document.body.scrollTop,root:document.documentElement.scrollTop,bottom:document.querySelector('#last').getBoundingClientRect().bottom,client:document.body.clientHeight}))))
  }
  await reachEnd()
  await wait(650)
  await author.$eval('#last',el=>el.click())
  await author.waitForFunction(()=>document.querySelector('#last')?.textContent==='已打开',{timeout:3500})
  await page.$eval('.qj-sugar-card [aria-label="全屏展开卡片"]',el=>el.click())
  await author.waitForFunction(()=>document.documentElement.classList.contains('qj-full'),{timeout:6000})
  assert.equal(await author.$eval('#last',el=>el.textContent),'已打开','全屏不应重载卡片')
  await wait(650)
  // In fullscreen verify the native scroll container and that the final
  // control is reachable without remounting the author document.
  const full=await author.evaluate(()=>{
    const body=document.body
    const overflow=getComputedStyle(body).overflowY
    body.scrollTop=body.scrollHeight
    return {overflow,top:body.scrollTop,bottom:document.querySelector('#last').getBoundingClientRect().bottom,client:body.clientHeight}
  })
  assert.equal(full.overflow,'auto')
  assert.ok(full.top>0&&full.bottom<=full.client+3,'全屏长卡无法到达最后一行')
  await page.$eval('.qj-sugar-card [aria-label="关闭全屏"]',el=>el.click())
  const short=await sandboxAuthorFrame(await page.waitForSelector('#ordinary iframe'))
  await short.waitForFunction(()=>getComputedStyle(document.documentElement).overflowY==='hidden',{timeout:6000}).catch(async error=>{throw Error('普通短卡滚动状态异常：'+JSON.stringify(await short.evaluate(()=>({root:document.documentElement.clientHeight,scroll:document.documentElement.scrollHeight,overflow:getComputedStyle(document.documentElement).overflowY})))+' '+error.message)})
  const tall=await sandboxAuthorFrame(await page.waitForSelector('#tall iframe'))
  await tall.waitForFunction(()=>document.documentElement.scrollHeight>document.documentElement.clientHeight+30&&getComputedStyle(document.documentElement).overflowY==='auto',{timeout:6000}).catch(async error=>{throw Error('超高卡滚动状态异常：'+JSON.stringify(await tall.evaluate(()=>({root:document.documentElement.clientHeight,scroll:document.documentElement.scrollHeight,overflow:getComputedStyle(document.documentElement).overflowY})))+' '+error.message)})
  await page.evaluate(()=>document.querySelector('#result').textContent='PASS')
  await session.detach()
}

const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
let browser
try{
  await server.listen()
  const address=server.httpServer.address()
  assert(address&&typeof address==='object','Regression server did not start')
  const executablePath=process.env.CHROME_BIN||'/usr/bin/google-chrome'
  browser=await puppeteer.launch({
    executablePath,pipe:isSandboxChrome(executablePath),
    headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
  })
  const origin='http://127.0.0.1:'+address.port
  if(!expanded&&!filter.length){
    await checkIconPixelMatrix(browser,origin,executablePath)
    await checkSettingsHeaderPrints(browser,origin,executablePath)
    console.log('PASS settings-header-prints')
  }
  const failures=[]
  for(const {name,protocol,theme,width=393} of scenarios){
    const label=protocol||theme?name+':'+(protocol||theme):name
    const context=await browser.createBrowserContext()
    try{
      const page=await context.newPage()
      await installSandboxProxy(page,executablePath)
      const errors=[]
      page.on('pageerror',error=>errors.push(String(error)))
      await page.setViewport({width,height:852,isMobile:true,hasTouch:true})
      if(theme==='reduced-motion')await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
      await page.goto('http://127.0.0.1:'+address.port+'/tests/browser/'+name+'.html'+(protocol?'?protocol='+protocol:theme?'?theme='+theme:''),{waitUntil:'domcontentloaded'})
      if(name==='sandbox-scroll')await checkSandboxScroll(page)
      if(name==='chat-composer-ime'||name==='circle-composer-ime'){
        for(const phase of ['newline','second-line','text','ime']){
          await page.waitForFunction(phase=>document.body.dataset.tapComposer===phase||
            document.querySelector('#result')?.textContent!=='RUNNING',{timeout:10000},phase)
          if(await page.evaluate(()=>document.body.dataset.tapComposer)!==phase)break
          if(phase==='newline'){await page.keyboard.press('Enter');continue}
          if(phase==='second-line'){await page.keyboard.sendCharacter('第二行');continue}
          // Trusted touch sequence, not HTMLElement.click(); this exercises
          // the keyboard-open hit target and pointer default behavior.
          await page.tap(name==='circle-composer-ime'?'.qj-send[aria-label="发送群聊消息"]':'.qj-send[aria-label="发送"]')
        }
      }
      // chat-mcp-mount direct 是九轮真发送（含慢服务探测超时与工具轮）、
      // worldbook-search-flow 是整条世界书流程（导入/分组/双助手发送），
      // 18s 上限装不下；只放宽等待，断言不减。
      await page.waitForFunction(()=>Boolean(document.querySelector('#result'))&&document.querySelector('#result').textContent!=='RUNNING',{timeout:['chat-mcp-mount','worldbook-search-flow'].includes(name)?60000:18000,polling:50})
      const result=await page.$eval('#result',el=>el.textContent.trim())
      if(name==='ui-density-theme-audit')assert.match(result,/^PASS [1-9]\d* 个页面状态 /)
      else assert.equal(result,protocol?'PASS '+protocol:'PASS')
      if(name==='home-marks'){
        // Verify each illustration and each dot contributes actual pixels, not just DOM.
        for(const mark of await page.$$('.qj-window-stamp-print, .qj-nav-dot')){
          const painted=await mark.screenshot()
          await mark.evaluate(el=>{el.style.visibility='hidden'})
          const blank=await mark.screenshot()
          await mark.evaluate(el=>{el.style.visibility=''})
          assert.notDeepEqual(painted,blank,'Homepage mark did not paint visible pixels')
        }
      }
      assert.deepEqual(errors,[])
      console.log('PASS',label)
    }catch(error){
      failures.push(label)
      console.error('FAIL',label,error.message)
    }finally{await context.close()}
  }
  assert.deepEqual(failures,[],(expanded?'Expanded':'Core')+' browser regression fixtures failed')
  console.log((expanded?'Expanded':'Core')+' scenarios passed:',scenarios.length)
}finally{
  await browser?.close()
  await server.close()
}
