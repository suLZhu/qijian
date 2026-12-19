import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'
import {installSandboxProxy,isSandboxChrome} from './sandbox-proxy.mjs'
const executablePath=process.env.CHROME_BIN||process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/google-chrome'
import {execFileSync} from 'node:child_process'
// 226：三套主题是独立包文件，夹具导入前先构建到 theme-packs/dist
execFileSync('node',['scripts/build-theme-packs.mjs','theme-packs/dist'],{stdio:'ignore'})
const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
await server.listen()
const host='http://127.0.0.1:'+server.httpServer.address().port
let browser
try {
  browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),args:['--no-sandbox','--disable-dev-shm-usage']})
  for(const theme of ['pig-claw','night-white'])for(const width of [320,390])for(const view of ['home','chat','phone','call','memory']){
    const context=await browser.createBrowserContext()
    try{
      const page=await context.newPage()
      await installSandboxProxy(page,executablePath)
      await page.setViewport({width,height:820,isMobile:true,hasTouch:true})
      await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
      await page.goto(host+'/tests/browser/'+theme+'-skin.html?view='+view)
      await page.waitForSelector('body[data-ready]')
      const result=await page.$eval('body',body=>({...body.dataset}))
      assert.equal(result.ready,'yes',theme+' '+width+' '+view+': '+result.error)
      console.log('PASS',theme,width,view)
    } finally {await context.close()}
  }
  const context=await browser.createBrowserContext()
  try{
    const page=await context.newPage()
      await installSandboxProxy(page,executablePath)
    await page.goto(host+'/tests/browser/masked-input-paste.html')
    await page.waitForSelector('#masked-fixture')
    await page.evaluate(()=>{
      const copy=document.createElement('textarea')
      copy.id='clipboard-seed';copy.value='clipboard-only-test';document.body.append(copy);copy.select()
    })
    await page.keyboard.down('Control');await page.keyboard.press('c');await page.keyboard.up('Control')
    await page.$eval('#clipboard-seed',node=>node.remove())
    await page.focus('#masked-fixture')
    await page.keyboard.down('Control');await page.keyboard.press('v');await page.keyboard.up('Control')
    await page.waitForFunction(()=>document.querySelector('#result')?.textContent==='PASS')
    const styles=()=>page.$eval('#masked-fixture',input=>[input.type,getComputedStyle(input).webkitTextSecurity])
    assert.deepEqual(await styles(),['text','disc'])
    await page.click('#reveal-fixture')
    assert.deepEqual(await styles(),['text','none'])
    console.log('PASS masked-input trusted paste')
  } finally {await context.close()}
} finally {await browser?.close();await server.close()}
