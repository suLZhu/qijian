import {strict as assert} from 'node:assert'
import {readFileSync} from 'node:fs'
import {installSandboxProxy} from './sandbox-proxy.mjs'

export async function checkIconPixelMatrix(browser,origin,executablePath){
  const expected=Object.keys(JSON.parse(readFileSync(new URL('../scripts/ui-icon-map.json',import.meta.url),'utf8')))
  for(const kind of ['base','paper','custom','native','native-dark']){
    const context=await browser.createBrowserContext()
    try{
      const page=await context.newPage()
      await installSandboxProxy(page,executablePath)
      await page.setViewport({width:720,height:720,deviceScaleFactor:1})
      await page.goto(origin+'/tests/browser/icon-system-matrix.html?kind='+kind,{waitUntil:'networkidle0'})
      const list=await page.$$eval('[data-glyph] .ui-icon-image',async(nodes)=>{
        await Promise.all(nodes.filter(node=>node.tagName==='IMG').map(el=>el.decode()))
        return nodes.map(el=>{
          const {x,y,width,height}=el.getBoundingClientRect()
          const holder=el.closest('[data-glyph]')
          const css=getComputedStyle(holder)
          return {x,y,width,height,name:el.dataset.icon,size:Number(holder.dataset.size),tag:el.tagName,hostMask:css.maskImage,hostClip:css.clipPath,
            skin: getComputedStyle(holder,'::before').content}
        })
      })
      assert.equal(list.length,expected.length*3,'Some shared glyphs were not mounted')
      assert.deepEqual([...new Set(list.map(item=>item.name))].sort(),expected.sort(),'Rendered names and the checked-in manifest disagree')
      assert(list.every(e=>e.hostMask==='none'&&e.hostClip==='none'),'A theme clipped an icon host')
      if(kind==='custom')assert(list.every(e=>e.skin==='""'),'Theme shape not applied to the decoration layer')
      if(kind.startsWith('native'))assert(list.every(e=>e.tag==='IMG'),'No native bitmap fallback')
      const shown=Buffer.from(await page.screenshot()).toString('base64')
      await page.addStyleTag({content:'.ui-icon-image{visibility:hidden!important}'})
      const hidden=Buffer.from(await page.screenshot()).toString('base64')
      const counts=await page.evaluate(async (first,second,regions)=>{
        async function pixels(base64){
          const image=new Image();image.src='data:image/png;base64,'+base64;await image.decode()
          const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height
          const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0)
          return ctx.getImageData(0,0,image.width,image.height)
        }
        const [a,b]=await Promise.all([pixels(first),pixels(second)])
        return regions.map(({x,y,width,height})=>{
          let count=0
          for(let column=Math.ceil(x);column<Math.floor(x+width);column++)for(let row=Math.ceil(y);row<Math.floor(y+height);row++){
            const at=(row*a.width+column)*4
            if(Math.abs(a.data[at]-b.data[at])+Math.abs(a.data[at+1]-b.data[at+1])+Math.abs(a.data[at+2]-b.data[at+2])>35)count++
          }
          return count
        })
      },shown,hidden,list)
      const bad=list.filter((entry,i)=>counts[i]<Math.max(5,Math.floor(entry.size*entry.size*.025)))
      assert.deepEqual(bad,[],kind+' lost glyph pixels')
      console.log('Icon matrix',kind+':',expected.length,'glyphs × 3 sizes painted')
    }finally{await context.close()}
  }
}
