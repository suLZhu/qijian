// Real phone widget iframe in the true sandbox (DOM script, legacy data-action shim).
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
import puppeteer from 'puppeteer-core'
import {installSandboxProxy,isSandboxChrome,sandboxAuthorFrame} from './sandbox-proxy.mjs'

const port=process.env.CHROME_WIDGET_PORT||'5208'
const origin='http://127.0.0.1:'+port
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',port,'--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let i=0;;i++){
    try{if((await fetch(origin)).ok)break}catch{}
    assert(i<60&&vite.exitCode===null,'Vite failed')
    await sleep(150)
  }
  const executablePath=process.env.CHROME_BIN||'/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  for(const width of [320,393]){
    const page=await browser.newPage()
  await installSandboxProxy(page,executablePath)
    await page.setViewport({width,height:820})
    try{
      await page.goto(origin+'/tests/browser/phone-widget-styles.html',{waitUntil:'load'})
      const element=await page.waitForSelector('.phone-custom-widget iframe')
      assert.equal(await element.evaluate(e=>e.getAttribute('sandbox')),'allow-scripts')
      assert.equal(await element.evaluate(e=>e.contentDocument),null)
      const frame=await sandboxAuthorFrame(element)
      await frame.waitForSelector('h2.title',{timeout:7000})
      const styles=await frame.evaluate(()=>{
        const style=(selector,pseudo)=>getComputedStyle(document.querySelector(selector),pseudo)
        const a=style('#inline'),title=style('.title')
        return {grid:style('.card').display,gap:style('.card').gap,title:[title.fontSize,title.fontWeight,title.color,title.letterSpacing],pseudo:style('.title','::after').content,
          stageRadius:style('.stage').borderRadius,inline:[a.color,a.backgroundColor,a.fontFamily,a.padding,a.margin,a.minHeight,a.borderRadius]}
      })
      assert.deepEqual(styles,{grid:'grid',gap:'7px',title:['19px','700','rgb(16, 32, 64)','1px'],pseudo:'" a > b"',stageRadius:'8px',
        inline:['rgb(22, 55, 77)','rgb(20, 40, 60)','monospace','6px','1px','31px','9px']})
      assert.notEqual(await page.$eval('#outside',e=>getComputedStyle(e).display),'grid')
      await frame.click('[data-action="task"]')
      await frame.waitForFunction(()=>document.querySelector('[data-output="notice"]').textContent==='布局不影响交互')
      await frame.waitForFunction(()=>document.querySelector('[data-output="saved"]').textContent==='甲的数据')
      await page.evaluate(()=>window.switchWidgetOwner())
      const nextElement=await page.waitForSelector('.phone-custom-widget iframe')
      const nextFrame=await sandboxAuthorFrame(nextElement)
      await nextFrame.waitForFunction(()=>document.querySelector('[data-output="saved"]')?.textContent==='乙的数据')
      assert.notEqual(frame,nextFrame,'同 ID 同样式也不能跨助手复用沙盒')
      console.log('Phone widget styles and isolated per-assistant worker: PASS at',width)
    }finally{await page.close()}
  }
}finally{await browser?.close();vite.kill()}
