import assert from 'node:assert/strict'
import {createServer} from 'vite'
import puppeteer from 'puppeteer-core'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'
const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
await server.listen()
let browser
try{
  const executablePath=process.env.CHROME_BIN||'/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
  await page.setViewport({width:390,height:844})
  page.setDefaultTimeout(20000)
  const origin='http://127.0.0.1:'+server.httpServer.address().port
  await page.goto(origin+'/tests/browser/phone-widget-shared-scope.html')
  const click=async selector=>{await page.waitForSelector(selector,{visible:true});await page.click(selector)}
  const textClick=async text=>{
    await page.waitForFunction(text=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()===text),{},text)
    await page.evaluate(text=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===text).click(),text)
  }
  const checkbox='.phone-custom-widget input[type=checkbox]'
  const probe=async()=>{const frame=await sandboxAuthorFrame(await page.waitForSelector('.phone-custom-widget iframe'));await frame.waitForSelector('[data-action=probe]');await frame.click('[data-action=probe]')}
  const waitPrivate=count=>page.waitForFunction(count=>window.audit.calls.filter(x=>x.model==='mock-a'&&x.raw.includes('FIXTURE_OWNER_A_ONLY_78343')).length>=count,{},count)
  await click('[data-destination=phone]')
  await click('[data-space-tab=space_1]')
  await click('[aria-label="测试互动卡"]')
  await click(checkbox)
  await probe();await waitPrivate(1)
  await textClick('允许一起玩')
  await page.waitForSelector('[role=dialog][aria-label="让两位助手一起玩？"]')
  await page.evaluate(()=>[...document.querySelectorAll('[role=dialog] button')].find(el=>el.textContent.trim()==='允许一起玩').click())
  await page.waitForFunction(selector=>document.querySelector(selector)&&!document.querySelector(selector).checked,{},checkbox)
  await click(checkbox)
  await click('.qj-topbar [aria-label="切换助手"]')
  await probe()
  await page.waitForFunction(()=>window.audit.calls.some(x=>x.model==='mock-b'&&x.raw.includes('user_action')))
  const calls=await page.evaluate(()=>window.audit.calls.filter(x=>x.model==='mock-b'))
  assert(calls.every(x=>x.stream&&x.status===200&&!x.raw.includes('FIXTURE_OWNER_A_ONLY_78343')))
  const frame=await sandboxAuthorFrame(await page.waitForSelector('.phone-custom-widget iframe'))
  await frame.waitForFunction(()=>document.querySelector('[data-output=message]')?.textContent==='测试回执')
  await page.evaluate(()=>window.audit.fail=true)
  await new Promise(r=>setTimeout(r,700));await probe()
  await page.waitForFunction(()=>document.querySelector('.phone-custom-widget [role=alert]')?.textContent.includes('HTTP 400'))
  await textClick('取消共享')
  await page.waitForFunction(selector=>document.querySelector(selector)?.checked,{},checkbox)
  await probe();await waitPrivate(2)
  console.log('PASS private/shared scope, SSE, HTTP 400, private state restored')
}finally{await browser?.close();await server.close()}
