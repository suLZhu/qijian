import {strict as assert} from 'node:assert'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'
const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
let browser
try{
 await server.listen()
 browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']})
 for(const [width,test] of [[390,'phone-memory-scenes'],[320,'phone-memory-scenes'],[390,'memory-gallery-isolation']]){
   const context=await browser.createBrowserContext()
   const page=await context.newPage()
   await page.setViewport({width,height:852,isMobile:true,hasTouch:true,deviceScaleFactor:1})
   const errors=[]
   page.on('pageerror',error=>errors.push(String(error)))
   await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/tests/browser/'+test+'.html')
   await page.waitForFunction(()=>document.querySelector('#result')?.textContent!=='RUNNING',{timeout:22000})
   assert.equal(await page.$eval('#result',el=>el.textContent),'PASS')
   assert.deepEqual(errors,[])
   console.log('PASS',width,test)
   await context.close()
 }
}finally{await browser?.close();await server.close()}
