import {strict as assert} from 'node:assert'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'
import {checkIconPixelMatrix} from './icon-pixel-matrix.mjs'
import {checkSettingsHeaderPrints} from './settings-header-prints.mjs'

const fixtures=[
  'system-setup-dialog','feedback-visual-layout','voice-call','chat-composer-voice','voice-call-entry','voice-call-permission','voice-recognition-fallback','chat-history-vision-fallback','autonomy-simulated-call',
  'theme-icons','flower-icon-relief','chat-composer-token','chat-shell-controls','settings-form','chat-topbar',
  'chat-bubble-details','home-grouped-sidebar','workflow-shell','autonomy-tools-settings','autonomous-app-lock','autonomy-pulse-runtime','autonomy-backup-roundtrip','phone-mood-dashboard','workflow-runtime','workflow-panel','workflow-assistant-chat',
  'theme-component-coverage','batch-a-theme-relief','inline-expand-controls','settings-paper-overlays','settings-grey-controls','skill-workbench','settings-surfaces','phone-files-chat','settings-all-pages','settings-maintenance','token-usage-history','provider-settings-shell','usage-assistant-totals','model-picker-layout','model-aggregates','provider-themed-narrow','settings-back-hierarchy','worldbook-search-flow','memory-auto-rules','memory-privacy-gate','memory-governance-compact','antigravity-gateway','mcp-settings-session','chat-phone-dialogs','shell-compact-theme','edit-and-resend','chat-send-error','chat-speech','chat-follow-latest','chat-reasoning-position','emoji-picker-density','sticker-restore','chat-injection-assistant','subscription-usage-dropdown','subscription-device-dialog','subscription-layout','request-diagnostics','window-home',
]

const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
let browser
try{
  await server.listen()
  const address=server.httpServer.address()
  assert(address&&typeof address==='object','Regression server did not start')
  browser=await puppeteer.launch({
    executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',
    headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
  })
  const origin='http://127.0.0.1:'+address.port
  await checkIconPixelMatrix(browser,origin)
  await checkSettingsHeaderPrints(browser,origin)
  console.log('PASS settings-header-prints')
  const failures=[]
  for(const name of fixtures){
    const context=await browser.createBrowserContext()
    try{
      const page=await context.newPage()
      const errors=[]
      page.on('pageerror',error=>errors.push(String(error)))
      await page.setViewport({width:393,height:852,isMobile:true,hasTouch:true})
      await page.goto('http://127.0.0.1:'+address.port+'/tests/browser/'+name+'.html',{waitUntil:'domcontentloaded'})
      await page.waitForFunction(()=>Boolean(document.querySelector('#result'))&&document.querySelector('#result').textContent!=='RUNNING',{timeout:18000,polling:50})
      const result=await page.$eval('#result',el=>el.textContent.trim())
      assert.equal(result,'PASS')
      assert.deepEqual(errors,[])
      console.log('PASS',name)
    }catch(error){
      failures.push(name)
      console.error('FAIL',name,error.message)
    }finally{await context.close()}
  }
  assert.deepEqual(failures,[],'Browser regression fixtures failed')
}finally{
  await browser?.close()
  await server.close()
}
