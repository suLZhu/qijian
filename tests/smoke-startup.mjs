import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import puppeteer from 'puppeteer-core'

const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4173','--strictPort'], {stdio:'pipe'})
const errors=[]
let browser
try {
  let started=false
  for(let i=0;i<60;i++){
    if(preview.exitCode!==null) throw Error('vite preview exited early: '+preview.exitCode)
    try { const r=await fetch('http://127.0.0.1:4173/'); if(r.ok){started=true;break} } catch{}
    await delay(250)
  }
  assert(started,'Preview server never started')
  const executablePath=process.env.CHROME_BIN || '/usr/bin/google-chrome'
  browser=await puppeteer.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']})
  const page=await browser.newPage()
  await page.setViewport({width:393,height:852,deviceScaleFactor:2})
  page.on('pageerror', error=>errors.push('PAGE: '+error.stack))
  page.on('console', event=>{if(event.type()==='error')errors.push('CONSOLE: '+event.text())})
  page.on('requestfailed', request=>errors.push('NETWORK: '+request.url()+' '+request.failure()?.errorText))
  await page.goto('http://127.0.0.1:4173/',{waitUntil:'domcontentloaded',timeout:15000})
  await page.waitForFunction(()=>{
    const root=document.getElementById('root')
    return root?.childElementCount > 0 || !!document.querySelector('#qijian-boot-recovery')
  },{timeout:12000})
  const result=await page.evaluate(()=>({
    rootChildren:document.getElementById('root')?.childElementCount,
    recovery:!!document.querySelector('#qijian-boot-recovery'),
    bodyText:(document.body?.innerText||'').slice(0,500),
  }))
  if(errors.length) console.error('Browser errors:\n'+errors.join('\n'))
  console.log('Browser startup:',JSON.stringify(result))
  assert(!result.recovery,'Startup recovery overlay shown')
  assert(result.rootChildren>0,'React did not render any child')
  await page.evaluate(async()=>{await Promise.all(Array.from(document.querySelectorAll('img.ui-icon-image')).map(el=>el.decode()))})
  const icons=await page.evaluate(()=>Array.from(document.querySelectorAll('.ui-icon-image')).map(el=>{
    const r=el.getBoundingClientRect(), css=getComputedStyle(el)
    return {width:r.width,height:r.height,tag:el.tagName,loaded:el.tagName==='IMG'?el.complete&&el.naturalWidth>0:css.maskImage.includes('/ui-icons/')}
  }))
  assert(icons.length>0,'No shared icons rendered on startup')
  for(const icon of icons){
    assert(icon.width>0 && icon.width<=48 && icon.height>0 && icon.height<=48,'Icon exceeds its layout cell: '+JSON.stringify(icon))
    assert(icon.loaded,'Icon asset missing: '+JSON.stringify(icon))
  }
  const assets=await page.evaluate(async(names)=>Promise.all(names.map(async name=>{
    const img=new Image();img.src='/ui-icons/'+name+'.png';await img.decode()
    const canvas=document.createElement('canvas');canvas.width=96;canvas.height=96
    const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0)
    const pixels=ctx.getImageData(0,0,96,96).data
    return img.naturalWidth===96&&img.naturalHeight===96&&pixels.some((v,i)=>i%4===3&&v>0)&&pixels.some((v,i)=>i%4===3&&v===0)
  })),["home","chat","user","settings","clock","memory","grid","calendar","coffee","photo","music","ledger","book","plus","sun","star","flower","list","palette","plug","chart","sparkles","folder","shield","info","back","chevron-right","chevron-down","chevron-up","close","edit","trash","eye","eye-off","arrow-up","arrow-down","switch","share","test","search","minus","file","warning","mail","lock","check","more","video","copy","refresh","emoji","menu","mic","stop","send"])
  assert(assets.every(Boolean),'Invalid PNG artwork')
  console.log('Shared icon layout checks passed:',icons.length,'PNG assets:',assets.length)
  const clickText=async(selector,text)=>{
    await page.waitForFunction((selector,text)=>[...document.querySelectorAll(selector)].some(el=>el.textContent.trim()===text),{},selector,text)
    await page.evaluate((selector,text)=>[...document.querySelectorAll(selector)].find(el=>el.textContent.trim()===text).click(),selector,text)
  }
  await clickText('.qj-bottom button','小手机')
  await page.waitForSelector('.phone-slot[data-size="4×2"]')
  await clickText('.phone-tools button','布置桌面')
  await page.evaluate(()=>{
    const first=document.querySelector('.phone-editor select')
    first.value='4×4';first.dispatchEvent(new Event('change',{bubbles:true}))
  })
  await page.waitForSelector('.phone-slot[data-size="4×4"]')
  await page.evaluate(()=>{
    const next=[...document.querySelectorAll('.qj-chat-switch button')].find(button=>button.getAttribute('aria-pressed')==='false')
    if(!next)throw Error('缺少助手切换')
    next.click()
  })
  await page.waitForSelector('.phone-slot[data-size="4×2"]')
  await clickText('.phone-icon-widget','记忆空间')
  await clickText('.memory-space-tabs button','夜梦回响')
  await page.waitForFunction(()=>document.body.innerText.includes('暂无夜梦'))
  await clickText('.memory-space-tabs button','双端画像')
  await page.waitForFunction(()=>document.body.innerText.includes('他眼里的你'))
  await clickText('.memory-space-tabs button','记忆星图')
  await page.waitForSelector('.memory-view-empty')
  await page.click('.qj-topbar button[aria-label="返回"]')
  await page.waitForSelector('.phone-grid')
  await page.click('.phone-dream')
  await page.waitForFunction(()=>document.querySelector('.memory-space-tabs [aria-pressed="true"]')?.textContent==='夜梦回响')
  assert.deepEqual(errors,[],'Phone and memory-space navigation produced browser errors')
  console.log('Phone desktop and four memory-space tabs passed')
  console.log('Qijian browser startup smoke test PASSED')
} finally {
  if(browser) await browser.close()
  preview.kill('SIGTERM')
}
