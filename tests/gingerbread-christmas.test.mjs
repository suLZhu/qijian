import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {packFromZip,packCssVars,themeWindowArt,PAGE_HEADER_ART_KEYS} from '../src/themePack.mjs'
const bytes=path=>readFileSync(new URL('../'+path,import.meta.url))
test('gingerbread christmas is a complete built-in skin at crayon coverage',async()=>{
 const pack=await packFromZip(bytes('src/assets/gingerbread-christmas.zip'))
 const css=packCssVars(pack)
 assert.equal(pack.id,'qijian-gingerbread-christmas')
 assert.equal(pack.name,'姜饼屋·圣诞')
 assert.equal(css['--home-layout'],'gingerbread')
 assert.equal(css['--home-page-ground'],'#4a2c17')
 assert.equal(pack.font.family,'LXGW WenKai')
 assert.match(pack.font.src,/^data:font\/woff2;base64,/)
 assert.match(css['--gingerbread-door'],/^url\("data:image\/webp;base64,/)
 assert.match(css['--settings-banner-art'],/^url\("data:image\/webp;base64,/)
 assert.equal(css['--bubble-stitch-me'],'#b04a3a')
 assert.equal(css['--bubble-stitch-ai'],'#2e5a42')
 assert.ok(Object.keys(pack.tokens).length>=240)
 assert.equal(Object.keys(pack.icons).length,83)
 for(const slot of PAGE_HEADER_ART_KEYS.slice(1)){
  assert.match(css['--paper-'+slot.slice(16)],/^url\("data:image\/webp;base64,/,slot)
  assert.match(css['--'+slot],/^url\("data:image\/webp;base64,/,slot)
 }
 for(const name of Object.keys(pack.icons))assert.match(pack.icons[name],/^data:image\/webp;base64,/,name)
 const {record,flowers}=themeWindowArt(pack)
 assert.ok(record&&flowers&&record!==flowers)
})

// 5.53 CI rerun
