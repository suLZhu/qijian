import {strict as assert} from 'node:assert'
import puppeteer from 'puppeteer-core'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'
import {createServer} from 'vite'

const vite=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
let browser
try{
  await vite.listen()
  const executablePath=process.env.CHROME_BIN||'/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-gpu','--disable-dev-shm-usage']})
  const page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
  await page.goto('http://127.0.0.1:'+vite.httpServer.address().port+'/tests/browser/phone-widget-links.html')
  const iframe=await page.waitForSelector('iframe[sandbox="allow-scripts"]')
  const frame=await sandboxAuthorFrame(iframe)
  const button=await frame.waitForSelector('button[data-widget-link="0"]')
  assert.equal(await button.evaluate(el=>el.textContent),'登录测试入口')
  const html=await frame.evaluate(()=>({anchors:document.querySelectorAll('[href]').length,ids:[...document.querySelectorAll('[data-widget-link]')].map(el=>el.getAttribute('data-widget-link'))}))
  assert.deepEqual(html,{anchors:0,ids:['0','1']})
  await button.evaluate(el=>el.click())
  assert.equal(await page.$('[role="dialog"]'),null,'synthetic click crossed the iframe boundary')
  await button.click()
  await page.waitForSelector('[role="dialog"]')
  assert.match(await page.$eval('[role="dialog"]',el=>el.textContent),/https:\/\/example\.test\/login/)
  assert.deepEqual(await page.evaluate(()=>window.openedWidgetLinks),[])
  await page.click('.ui-dialog-cancel')
  await page.waitForSelector('[role="dialog"]',{hidden:true})
  assert.deepEqual(await page.evaluate(()=>window.openedWidgetLinks),[])
  await button.click()
  await page.waitForSelector('.ui-dialog-ok')
  await page.click('.ui-dialog-ok')
  assert.deepEqual(await page.evaluate(()=>window.widgetBrowserTabs),['https://example.test/login'])
  assert.deepEqual(await page.evaluate(()=>window.openedWidgetLinks),[])
  await frame.click('button[data-widget-link="1"]')
  await page.waitForSelector('.ui-dialog-ok')
  await page.click('.ui-dialog-ok')
  assert.deepEqual(await page.evaluate(()=>window.openedWidgetLinks),['https://example.test/help'])
  console.log('PASS phone-widget-links: real click, approval, cancellation and native routing')
}finally{await browser?.close();await vite.close()}
