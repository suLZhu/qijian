// Real Chromium against the production build: a slow JS bundle must not leave
// a blocking diagnostic over the recovered app; a genuinely blank app must.
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {preview} from 'vite'
import {installSandboxProxy,isSandboxChrome} from './sandbox-proxy.mjs'
const server=await preview({preview:{host:'127.0.0.1',port:0,strictPort:true}})
const address=server.httpServer.address()
const url='http://127.0.0.1:'+address.port+'/'
const executablePath=process.env.CHROME_BIN||'/usr/bin/chromium'
const browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
try{
 for(const fail of [false,true]){
  const page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
  await page.evaluateOnNewDocument(()=>{window.sawBootRecovery=false;new MutationObserver(()=>{if(document.querySelector('#qijian-boot-recovery'))window.sawBootRecovery=true}).observe(document,{childList:true,subtree:true})})
  let delayed=false
  await page.setRequestInterception(true)
  page.on('request',r=>{
    if(r.url().startsWith(url)&&r.resourceType()==='script'){
      if(fail){void r.abort();return}
      if(!delayed){delayed=true;setTimeout(()=>{void r.continue().catch(()=>{})},8500)}else void r.continue().catch(()=>{})
    }else void r.continue().catch(()=>{})
  })
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000})
  if(fail){
   await page.waitForSelector('#qijian-boot-recovery',{timeout:10000})
   assert.equal(await page.$eval('#root',e=>e.childElementCount),0)
  }else{
   await page.waitForFunction(()=>document.querySelector('#root')?.childElementCount>0,{timeout:30000})
   assert.equal(await page.evaluate(()=>window.sawBootRecovery),true,'slow test did not exercise recovery')
   assert.equal(await page.$('#qijian-boot-recovery'),null,'slow startup left a blocking overlay')
  }
  await page.close()
 }
 console.log('PASS production slow boot recovery + genuine blank failure')
}finally{await browser.close();await new Promise(resolve=>server.httpServer.close(resolve))}
