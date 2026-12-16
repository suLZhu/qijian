import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'

const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
let browser
try {
 browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
 for(const [theme,shape,width,mate] of ['flower','crayon','radio','night','pig'].flatMap(mode=>[[mode,'circle',320,'yan'],[mode,'square',390,'shuo']]).concat([['pig','circle',320,'unknown'],['other','square',390,'yan']])){
   const ctx=await browser.createBrowserContext()
   try{
     const page=await ctx.newPage()
     await page.setViewport({width,height:850,isMobile:true,hasTouch:true})
     await page.goto(origin+'/tests/browser/theme-avatar-frames.html?theme='+theme+'&shape='+shape+'&mate='+mate+(mate==='unknown'?'&unknown=1':''))
     await page.waitForFunction(()=>document.querySelector('#result')?.textContent!=='RUNNING')
     const result=await page.$eval('#result',p=>p.textContent)
     assert.equal(result,'PASS',JSON.stringify({theme,shape,width,mate}))
     console.log('PASS',theme,shape,width,mate)
   }finally{await ctx.close()}
 }
}finally{await browser?.close();await server.close()}
