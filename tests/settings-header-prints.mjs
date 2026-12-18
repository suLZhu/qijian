import assert from 'node:assert/strict'

// 211 素胚模式：设置页头花饰浮雕已冻结，断言无装饰、无纸纹、素胚提示在。
export async function checkSettingsHeaderPrints(browser,origin){
 const context=await browser.createBrowserContext()
 try{
 const page=await context.newPage()
 await page.setViewport({width:393,height:852,isMobile:true,hasTouch:true,deviceScaleFactor:1})
 await page.goto(origin+'/',{waitUntil:'networkidle0'})
 await page.waitForSelector('.qj-launch-splash',{hidden:true})
 await page.click('.qj-shade-trigger')
 await page.waitForFunction(()=>{const shade=document.querySelector('.qj-home-shade');return shade&&shade.getBoundingClientRect().top>=0})
 await page.click('.qj-shade-actions [aria-label="设置"]')
 await page.click('[data-settings-entry="外观与主题"]')
 await page.waitForSelector('.qj-settings-tabs')
 await page.waitForSelector('.qj-settings-header-space')
 await page.evaluate(()=>{const t=[...document.querySelectorAll('.qj-settings-tabs button')].find(b=>b.textContent.trim()==='全局主题');t?.click()})
 await page.waitForSelector('.theme-plain-notice',{timeout:5000}).catch(()=>{})
 const state=await page.evaluate(()=>{
  const e=document.querySelector('.qj-settings-header-space')
  const after=getComputedStyle(e,'::after')
  return {
   plain:document.body.classList.contains('plain-base'),
   baseUi:document.body.classList.contains('base-ui'),
   bg:after.backgroundImage,
   notice:document.querySelector('.theme-plain-notice')?.textContent||'',
  }
 })
 assert(state.plain,'未进入素胚模式')
 assert(!state.baseUi,'素胚模式不应带花笺 base-ui')
 assert(!state.bg.includes('soft-impressions')&&!state.bg.includes('relief'),'素胚页头仍有花饰浮雕：'+state.bg)
 assert(state.notice.includes('素胚调试模式'),'缺少素胚调试模式提示')
 }finally{await context.close()}
}
