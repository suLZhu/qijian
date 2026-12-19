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
const origin='http://127.0.0.1:'+server.httpServer.address().port
let browser
try {
 browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),args:['--no-sandbox','--disable-dev-shm-usage']})
 for(const [theme,shape,width,mate] of ['flower','crayon','radio','night','pig'].flatMap(mode=>[[mode,'circle',320,'yan'],[mode,'square',390,'shuo']]).concat([['pig','circle',320,'unknown'],['other','square',390,'yan']])){
   const ctx=await browser.createBrowserContext()
   try{
     const page=await ctx.newPage()
     await installSandboxProxy(page,executablePath)
      await installSandboxProxy(page,executablePath)
     await page.setViewport({width,height:850,isMobile:true,hasTouch:true})
     await page.goto(origin+'/tests/browser/theme-avatar-frames.html?theme='+theme+'&shape='+shape+'&mate='+mate+(mate==='unknown'?'&unknown=1':''))
     await page.waitForFunction(()=>document.querySelector('#result')?.textContent!=='RUNNING')
     const result=await page.$eval('#result',p=>p.textContent)
     assert.equal(result,'PASS',JSON.stringify({theme,shape,width,mate}))
     console.log('PASS',theme,shape,width,mate)
   }finally{await ctx.close()}
 }
}finally{await browser?.close();await server.close()}
