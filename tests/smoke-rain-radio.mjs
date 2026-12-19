import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {createServer} from 'vite'
import {installSandboxProxy,isSandboxChrome} from './sandbox-proxy.mjs'
const executablePath=process.env.CHROME_BIN||process.env.PUPPETEER_EXECUTABLE_PATH||'/usr/bin/google-chrome'
import {execFileSync} from 'node:child_process'
// 226：三套主题是独立包文件，夹具导入前先构建到 theme-packs/dist
execFileSync('node',['scripts/build-theme-packs.mjs','theme-packs/dist'],{stdio:'ignore'})
const server=await createServer({server:{host:'127.0.0.1',port:0}})
await server.listen()
const origin='http://127.0.0.1:'+server.httpServer.address().port
const browser=await puppeteer.launch({executablePath,pipe:isSandboxChrome(executablePath),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
try{
 for(const width of [393,320]){
  const context=await browser.createBrowserContext()
  const page=await context.newPage()
      await installSandboxProxy(page,executablePath)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.setViewport({width,height:852,isMobile:true,hasTouch:true})
  const q=sel=>page.waitForSelector(sel,{visible:true,timeout:9000})
  const tap=async sel=>(await q(sel)).click()
  const shot=async name=>{if(process.env.RADIO_SHOTS&&width===393)await page.screenshot({path:process.env.RADIO_SHOTS+'/'+name+'.png'})}
  const go=async name=>{await tap('.qj-shade-trigger');await tap('.qj-shade-actions [aria-label="'+name+'"]')}
  const appearance=()=>tap('[data-settings-entry="全局主题"]')
  const apply=async name=>{
   await page.waitForFunction(label=>[...document.querySelectorAll('.theme-pack-main')].some(b=>b.querySelector('b')?.textContent===label),{},name)
   await page.evaluate(label=>[...document.querySelectorAll('.theme-pack-main')].find(b=>b.querySelector('b')?.textContent===label)?.click(),name)
   await page.waitForFunction(label=>[...document.querySelectorAll('.theme-pack-main[aria-pressed=true]')].some(b=>b.querySelector('b')?.textContent===label),{},name)
  }
  // 226：晴空/蜡笔是独立主题包，走文件导入后自动应用
  const importPack=async(file,name)=>{
   const input=await page.waitForSelector('.theme-pack-actions input[type=file]')
   await input.uploadFile('theme-packs/dist/'+file)
   await page.waitForFunction(label=>[...document.querySelectorAll('.theme-pack-main[aria-pressed=true]')].some(b=>b.querySelector('b')?.textContent===label),{timeout:15000},name)
  }
  const home=async()=>{
   await page.reload({waitUntil:'networkidle0'})
   await page.waitForSelector('.qj-launch-splash',{hidden:true})
   await q('.qj-home')
  }
  const cover=()=>page.$eval('.dream-journal-paper',e=>getComputedStyle(e).backgroundImage.includes('data:image/webp'))
  await page.goto(origin+'/',{waitUntil:'networkidle0'})
  await page.waitForSelector('.qj-launch-splash',{hidden:true})
  const grip='.qj-shade-trigger'
  await page.touchscreen.touchStart(...await page.$eval(grip,el=>{const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}))
  await page.touchscreen.touchMove(width*.66,430)
  await page.touchscreen.touchEnd()
  const position=()=>page.evaluate(()=>localStorage.getItem('qijian.quick-actions.position'))
  await page.waitForFunction(()=>localStorage.getItem('qijian.quick-actions.position'))
  const saved=await position()
  const gripState=()=>page.$eval(grip,el=>{const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,r.width,r.height]})
  const samePosition=async expected=>{
   assert.equal(await position(),saved)
   const actual=await gripState()
   assert(actual.every((n,i)=>Math.abs(n-expected[i])<1),JSON.stringify({actual,expected}))
  }
  await go('设置');await appearance()
  const settingsGrip=await gripState()
  await importPack('栖间主题-晴空电台.zip','晴空电台')
  await samePosition(settingsGrip)
  await page.waitForSelector('html[data-radio-theme]')
  await page.evaluate(()=>document.fonts.ready)
  assert(await page.$eval('.qj-topbar',e=>getComputedStyle(e).backgroundColor==='rgba(0, 0, 0, 0)'))
  assert(await page.$eval('.qj-preview',e=>getComputedStyle(e).backgroundImage.includes('data:image/webp')))
  await shot('settings')
  await home()
  await q('.qj-home[data-home-layout=radio]')
  const scene=await page.evaluate(()=>{
   const arts=[...document.querySelectorAll('.qj-window-scene img')]
   return {
    unique:new Set(arts.map(i=>i.src)).size,
    rain:getComputedStyle(document.querySelector('.radio-rain')).animationName,
    overflow:document.querySelector('.qj-preview').scrollWidth>document.querySelector('.qj-preview').clientWidth,
    heading:getComputedStyle(document.querySelector('.qj-window-name')).fontFamily,
   }
  })
  assert.equal(scene.unique,2);assert.equal(scene.rain,'radio-drip');assert(!scene.overflow);assert.match(scene.heading,/qijian-font-/)
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
  assert.equal(await page.$eval('.radio-rain',e=>getComputedStyle(e).animationName),'none')
  await page.emulateMediaFeatures([]);await shot('home')
  await go('第二屏')
  await tap('.qj-circle-group')
  await q('.qj-preview-circle-chat[data-stitch-layout=signal]')
  await shot('group')
  await go('小手机')
  await q('.phone-launcher')
  await shot('phone')
  const dream=await page.waitForFunction(()=>[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='夜梦回响'||b.innerText.trim()==='夜梦回响'),{timeout:9000})
  await dream.asElement().click()
  await q('.dream-journal[data-dream-radio]')
  assert(await cover());await shot('dream')
  await go('设置');await appearance();await importPack('栖间主题-我的蜡笔本.zip','我的蜡笔本')
  await page.waitForSelector('html[data-radio-theme]',{hidden:true})
  await samePosition(settingsGrip)
  await home();await q('.qj-home[data-home-layout=scrapbook]')
  await go('设置');await appearance();await apply('花笺')
  await samePosition(settingsGrip)
  await home();assert.equal(await page.$eval('.qj-home',e=>e.dataset.homeLayout),undefined)
  assert.deepEqual(errors,[])
  console.log('PASS actual app radio theme, art, reduced motion, dream, switches at '+width+'px')
  await context.close()
 }
}finally{await browser.close();await server.close()}
