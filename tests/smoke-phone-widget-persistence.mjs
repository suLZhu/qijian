// Mock model transport, real application/tool confirmation, opaque sandbox card and an actual page reload.
import {strict as assert} from 'node:assert'
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import puppeteer from 'puppeteer-core'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'

const origin='http://127.0.0.1:5211'
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5211','--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&vite.exitCode===null,'Vite failed')
    await delay(150)
  }
  const executablePath=process.env.CHROME_BIN||'/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
  await page.setViewport({width:320,height:820})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const waitState=async expected=>{
    await page.waitForFunction((expected)=>document.querySelector('#result')?.textContent===expected||document.querySelector('#result')?.textContent.startsWith('FAIL'),{timeout:25000},expected)
    assert.equal(await page.$eval('#result',node=>node.textContent),expected)
  }
  const opaqueFrame=async()=>{
    const element=await page.waitForSelector('.phone-custom-widget iframe')
    assert.equal(await element.evaluate(node=>node.contentDocument),null)
    return sandboxAuthorFrame(element)
  }
  const waitOutput=async(frame,key,value)=>{
    try{await frame.waitForFunction((key,value)=>document.querySelector('[data-output="'+key+'"]')?.textContent===value,{timeout:5000},key,value)}
    catch(error){throw new Error(key+': '+await frame.evaluate(()=>document.body.innerText)+'; '+errors.join('; '),{cause:error})}
  }
  await page.goto(origin+'/tests/browser/phone-widget-persistence.html',{waitUntil:'load'})
  await waitState('READY')
  let frame=await opaqueFrame()
  await waitOutput(frame,'context',JSON.stringify({emotion:null,memories:['当前助手的摘要'],dream:null}))
  await waitOutput(frame,'balance','空账本')
  await frame.click('[data-action="save"]')
  await waitState('SAVED')
  await waitOutput(frame,'balance','35')
  await page.reload({waitUntil:'load'})
  await waitState('RELOADED')
  frame=await opaqueFrame()
  await waitOutput(frame,'context',JSON.stringify({emotion:null,memories:['当前助手的摘要'],dream:null}))
  await waitOutput(frame,'balance','35')
  assert.deepEqual(errors,[])
  console.log('PASS: automatic creation, scoped in-place updates and embeds, default bounded context, real ledger interaction and reload')
}finally{await browser?.close();vite.kill()}
