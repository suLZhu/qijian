import {strict as assert} from 'node:assert'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'
import {installSandboxProxy,isSandboxChrome} from './sandbox-proxy.mjs'
const executablePath=process.env.CHROME_BIN||process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/google-chrome'
import {execFileSync} from 'node:child_process'
// 226：三套主题是独立包文件，夹具导入前先构建到 theme-packs/dist
execFileSync('node',['scripts/build-theme-packs.mjs','theme-packs/dist'],{stdio:'ignore'})
const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
let browser
try{
 await server.listen()
 browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']})
 for(const [width,test] of [[390,'memory-road-live'],[320,'memory-road-live'],[390,'memory-corridor-caption'],[320,'memory-trip-daily']]){
   const context=await browser.createBrowserContext()
   const page=await context.newPage()
      await installSandboxProxy(page,executablePath)
   await page.setViewport({width,height:852,isMobile:true,hasTouch:true,deviceScaleFactor:1})
   const errors=[]
   page.on('pageerror',error=>errors.push(String(error)))
   await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/tests/browser/'+test+'.html')
   await page.waitForFunction(()=>document.querySelector('#result')?.textContent!=='RUNNING',{timeout:35000})
   assert.equal(await page.$eval('#result',el=>el.textContent),'PASS')
   assert.deepEqual(errors,[])
   console.log('PASS',width,test)
   await context.close()
 }
}finally{await browser?.close();await server.close()}
