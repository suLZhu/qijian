import assert from 'node:assert/strict'
import {installSandboxProxy} from './sandbox-proxy.mjs'

// The active Base/Skin shell keeps its single header and grid hit targets.
export async function checkSettingsHeaderPrints(browser,origin,executablePath){
 const context=await browser.createBrowserContext()
 try{
 const page=await context.newPage()
 await installSandboxProxy(page,executablePath)
 await page.setViewport({width:393,height:852,isMobile:true,hasTouch:true,deviceScaleFactor:1})
 await page.goto(origin+'/',{waitUntil:'networkidle0'})
 await page.waitForSelector('.qj-launch-splash',{hidden:true})
 await page.click('.qj-shade-trigger')
 await page.waitForFunction(()=>{const shade=document.querySelector('.qj-home-shade');return shade&&shade.getBoundingClientRect().top>=0})
 await page.click('.qj-shade-actions [aria-label="设置"]')
 const index='.qj-preview[data-settings-surface="index"]'
 await page.waitForSelector(index+' .qj-settings-grid')
 const state=await page.$eval(index,shell=>{
  const header=shell.querySelector(':scope > .qj-topbar')
  const art=getComputedStyle(header,'::after')
  const grid=shell.querySelector('.qj-settings-grid')
  return {
   base:document.body.classList.contains('qj-base'),
   plain:document.body.classList.contains('plain-base'),
   headerCount:shell.querySelectorAll(':scope > .qj-topbar').length,
   header:header.innerText.trim(),
   art:art.backgroundImage,
   pointer:art.pointerEvents,
   oldBand:!!shell.querySelector('.qj-settings-header-space'),
   columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
   count:grid.querySelectorAll('button[data-settings-entry]').length,
  }
 })
 assert(state.base&&!state.plain,'应使用 Base/Skin 骨架')
 assert.equal(state.headerCount,1)
 assert.equal(state.header,'设置')
 assert.match(state.art,/^url\(/)
 assert.equal(state.pointer,'none')
 assert.equal(state.oldBand,false,'装饰不能单独占一行')
 assert.equal(state.columns,2)
 assert.equal(state.count,16)
 await page.click(index+' [data-settings-entry="全局主题"]')
 await page.waitForSelector(index,{hidden:true})
 assert.equal(await page.$('.theme-plain-notice'),null)
 }finally{await context.close()}
}
