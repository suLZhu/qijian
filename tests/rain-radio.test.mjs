import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const packDir=mkdtempSync(join(tmpdir(),'qijian-theme-packs-'))
execFileSync('node',['scripts/build-theme-packs.mjs',packDir],{stdio:'ignore'})
import {packFromZip,packCssVars,themeWindowArt,PACK_ICON_KEYS,MOOD_POSE_ICON_KEYS,PAGE_HEADER_ART_KEYS} from '../src/themePack.mjs'
import {launcherVariantForTheme} from '../src/themeLauncher.mjs'
const bytes=path=>readFileSync(new URL('../'+path,import.meta.url))
test('sunny radio is a complete, offline skin and its pixel font never replaces body type',async()=>{
 const pack=await packFromZip(readFileSync(join(packDir,'栖间主题-晴空电台.zip')))
 const css=packCssVars(pack)
 assert.equal(pack.id,'qijian-rain-radio')
 assert.equal(pack.name,'晴空电台')
 assert.equal(css['--bg-page'],'#F5FAFF')
 assert.equal(css['--home-layout'],'radio')
 assert.equal(css['--bubble-stitch-layout'],'signal')
 assert.equal(css['--bubble-ai-bg'],'rgba(0,0,0,0)')
 assert.equal(css['--settings-row-bg'],'transparent')
 assert.equal(css['--chat-topbar-bg'],'transparent')
 assert.equal(css['--page-header-height'],'0px')
 assert.match(css['--theme-heading-font'],/^qijian-font-/)
 assert.equal(css['--font-family'],undefined)
 assert.match(pack.font.src,/^data:font\/woff;base64,/)
 for(const slot of PAGE_HEADER_ART_KEYS.slice(1))assert.match(css['--paper-'+slot.slice(16)],/^url\("data:image\/webp;base64,/,slot)
 for(const name of PACK_ICON_KEYS){
  if(MOOD_POSE_ICON_KEYS.includes(name)&&!pack.icons[name]){
   // Older installed packs can fall back to the newly registered PNGs.
   assert.equal(bytes('public/ui-icons/'+name+'.png').subarray(0,8).toString('hex'),'89504e470d0a1a0a',name)
  }else assert.match(pack.icons[name],/^data:image\/webp;base64,/,name)
 }
 const {record,flowers}=themeWindowArt(pack)
 assert.ok(record&&flowers&&record!==flowers)
 assert.notEqual(css['--paper-chat'],css['--paper-circle-chat'])
 assert.match(css['--dream-cover-art'],/^url\("data:image\/webp/)
 assert.equal(launcherVariantForTheme(pack.id),'radio')
 assert.deepEqual(bytes('public/brand/favicon-radio.png'),bytes('android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_radio.png'))
})
