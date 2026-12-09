import assert from 'node:assert/strict'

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
 const painted=await page.$('.qj-topbar')
 for(const motif of ['peony','willow','sleeping-cat','butterfly']){
  await page.$eval('.qj-preview',(e,m)=>e.dataset.defaultFlower=m,motif)
  const shown=Buffer.from(await painted.screenshot()).toString('base64')
  const hide=await page.addStyleTag({content:'.qj-settings-header-space::after{visibility:hidden!important}'})
  const clear=Buffer.from(await painted.screenshot()).toString('base64')
  await hide.evaluate(el=>el.remove())
  const result=await page.evaluate(async (first,second)=>{
   async function pixels(b64){const i=new Image();i.src='data:image/png;base64,'+b64;await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const ctx=c.getContext('2d');ctx.drawImage(i,0,0);return ctx.getImageData(0,0,i.width,i.height)}
   const [a,b]=await Promise.all([pixels(first),pixels(second)]), e=document.querySelector('.qj-settings-header-space'), st=getComputedStyle(e,'::after'), r=e.getBoundingClientRect(), h=e.parentElement.getBoundingClientRect()
   const right=r.right-h.x-parseFloat(st.insetInlineEnd),bottom=r.bottom-h.y-parseFloat(st.insetBlockEnd),left=right-parseFloat(st.width),top=bottom-parseFloat(st.height)
   let art=0,edge=0;for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
    const j=(y*a.width+x)*4
    const diff=Math.max(...[0,1,2].map(i=>Math.abs(a.data[j+i]-b.data[j+i])))
    if(diff>4)art++
    if(x<=Math.ceil(left)||x>=Math.floor(right)-1||y<=Math.ceil(top)||y>=Math.floor(bottom)-1)edge=Math.max(diff,edge)
   }
   return {art,edge}
   },shown,clear)
  assert(result.art>45,motif+' relief did not paint');assert(result.edge<=1,motif+' relief shows a rectangular edge')
 }
 }finally{await context.close()}
}
