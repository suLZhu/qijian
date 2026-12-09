import {strict as assert} from 'node:assert'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'
const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
let browser
try{
 await server.listen()
 browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader']})
 for(const forcedFallback of [false,true]){
 const context=await browser.createBrowserContext()
 const page=await context.newPage()
 await page.setViewport({width:393,height:852,isMobile:true,hasTouch:true,deviceScaleFactor:1})
 if(forcedFallback)await page.evaluateOnNewDocument(()=>{
   const original=HTMLCanvasElement.prototype.getContext
   HTMLCanvasElement.prototype.getContext=function(type,...args){
     if(type==='webgl2'){window.qijianTestWebglAttempts=(window.qijianTestWebglAttempts||0)+1;return null}
     return original.call(this,type,...args)
   }
 })
 const errors=[]
 page.on('pageerror',e=>errors.push(String(e)))
 await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/tests/browser/phone-memory-scenes.html?renderer='+(forcedFallback?'fallback':'webgl'))
 await page.waitForFunction(()=>document.querySelector('#result')?.textContent!=='RUNNING',{timeout:18000})
 assert.equal(await page.$eval('#result',el=>el.textContent),'PASS')
 assert.deepEqual(errors,[])
 console.log('PASS',forcedFallback?'disabled WebGL real entry and search':'WebGL-enabled real entry and search')
 await context.close()
 }
}finally{await browser?.close();await server.close()}
