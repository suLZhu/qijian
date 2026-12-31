import {readdirSync,readFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
for(const path of ['public/msg-icons','public/icons.svg','public/ui-icons-sprite.svg']) assert(!existsSync(path),'Legacy icon asset: '+path)
// Data plots, traces and illustrations are not UI glyphs. Match each
// approved opening tag (or its specific parent) without excluding a file.
const nonIconArt={
  // 214：折叠 chevron 与 + 号走 IconImage，icons.tsx 无内联 svg 豁免。
  'HomeThemeScenes.tsx': [
    /<svg(?= viewBox="0 0 80 67" fill="none" aria-hidden="true">)/,
    /<svg(?= className="qj-cotton-doll" viewBox=\{viewport\} aria-hidden="true" overflow="hidden">)/,
    /<svg(?= className="qj-claw-arm" viewBox="0 0 44 75" fill="none" aria-hidden="true">)/,
  ],
  'WindowStampArt.tsx': [/<svg(?= className="qj-window-stamp-print" viewBox="0 0 48 46" aria-hidden="true")/],
  // 风筝线已改纯 CSS 虚线，ChatTaskLine 无内联 svg 豁免。
  'ChatWaitingIndicator.tsx': [/<svg(?= className="qj-wait-indicator-trace" viewBox="0 0 62 18" aria-hidden="true")/],
  'DreamJournal.tsx': [
    /<svg(?= className="dream-journal-mark" viewBox="0 0 150 100" fill="none" aria-hidden="true">)/,
    /<svg(?= className="radio-log-meter" viewBox="0 0 40 31" fill="none" aria-hidden="true">)/,
  ],
  // The whole road is scenic art; its interactive controls still use IconImage.
  'MemoryRoadArt.tsx': [/<svg(?= ref=\{svg\} className="memory-road-art" viewBox="0 0 470 836" preserveAspectRatio="xMidYMid slice">)/],
}
for(const path of readdirSync('src',{recursive:true}).filter(p=>/\.(tsx?|css)$/.test(p))){
 const source=readFileSync('src/'+path,'utf8')
 assert(!/msg-icons\/|ui-icons-sprite\.svg|\/icons\.svg/.test(source),'Legacy icon renderer: '+path)
 const iconSource=(nonIconArt[path]??[]).reduce((text,pattern)=>text.replace(
   pattern,(opening)=>opening.replace(/<svg\b/,'<approved-art')
 ),source)
 assert(!/<svg\b/.test(iconSource),'Legacy icon renderer: '+path)
}

// 守卫扫实际 CSS 入口图：从 src 的 ts/tsx/css 里收集被 import/@import
// 真正加载的样式表（孤儿文件不算入口，也不靠它充数）。每个被引用
// 的 CSS 必须存在，旧图标尺寸覆盖在任一实际入口里都不许出现。
{
 const referenced=new Set()
 for(const path of readdirSync('src',{recursive:true}).filter(p=>/\.(tsx?|css)$/.test(p))){
  const source=readFileSync('src/'+path,'utf8')
  for(const [,ref] of source.matchAll(/(?:from\s+|import\s+|@import\s+)['"](\.{1,2}\/[^'"]+\.css)['"]/g)){
   const dir=path.includes('/')?path.slice(0,path.lastIndexOf('/')):''
   const parts=(dir?dir+'/':'')+ref
   const normalized=[]
   for(const seg of parts.split('/')){
    if(seg==='.'||seg==='')continue
    if(seg==='..')normalized.pop();else normalized.push(seg)
   }
   referenced.add('src/'+normalized.join('/'))
  }
 }
 assert(referenced.size>20,'CSS entry graph suspiciously small: '+referenced.size)
 for(const path of referenced){
  assert(existsSync(path),'Referenced CSS missing: '+path)
  const source=readFileSync(path,'utf8')
  assert(!/\.ui-icon-image\s*>\s*img|\.shell\s+\.ui-icon-image\s*\{|\.vendor-model-brand\s+\.ui-icon-image\s*\{/.test(source),'Legacy icon sizing override: '+path)
 }
}

const shared=Object.keys(JSON.parse(readFileSync('scripts/ui-icon-map.json','utf8')))
const shipped=readdirSync('public/ui-icons',{recursive:true}).filter(path=>/\.(?:png|svg)$/.test(path))
assert.deepEqual(shipped.filter(path=>!path.includes('/')).sort(),shared.map(name=>name+'.png').sort(),'Canonical assets disagree with their manifest')
assert(!shipped.some(path=>path.endsWith('.svg')),'Do not ship raw SVG masks')
for(const path of shipped){
 const bytes=readFileSync('public/ui-icons/'+path)
 assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a','Not a PNG: '+path)
 assert.equal(bytes.readUInt32BE(16),96,path)
 assert.equal(bytes.readUInt32BE(20),96,path)
}
const renderer=readFileSync('src/icons.tsx','utf8')
const renderNames=[...renderer.matchAll(/<IconImage name="([^"]+)"/g)].map(match=>match[1])
assert.deepEqual(renderNames.sort(),shared.sort(),'A built-in icon is not backed by the common asset registry')
const paper=readFileSync('src/FlowerNotes.css','utf8')
const variants=[...paper.matchAll(/data-icon=([\w-]+)\]\{--qj-flower-icon:url\("\/ui-icons\/flower-notes\/([\w-]+)\.png"\)/g)]
assert.deepEqual(variants.map(entry=>entry[2]+'.png').sort(),shipped.filter(path=>path.startsWith('flower-notes/')).map(path=>path.split('/').pop()).sort(),'A Flower Notes variant was omitted from the route')
for(const [,key,asset] of variants)assert.equal(key,asset)
const {PACK_ICON_KEYS}=await import('../src/themePack.mjs')
const {SHARED_ICON_ALIASES}=await import('../src/themeIconAssets.mjs')
assert.deepEqual([...new Set([...shared,...Object.values(SHARED_ICON_ALIASES)])].sort(),[...PACK_ICON_KEYS].sort(),'Theme icon keys are not mapped to a shared glyph')
for(const path of readdirSync('src',{recursive:true}).filter(p=>/\.(tsx?|css)$/.test(p))){
 const source=readFileSync('src/'+path,'utf8')
 for(const [,asset] of source.matchAll(/\/ui-icons\/([\w-]+(?:\/[\w-]+)?\.png)/g)){
  assert(shipped.includes(asset),'Unpackaged icon in '+path+': '+asset)
 }
 const themedClip=/\b(?:-webkit-)?(?:mask(?:-image)?|clip-path)\s*:\s*var\(--qj-(?:pill|action)-(?:mask|clip)/.test(source)
 if(themedClip)assert.equal(path,'uiTokens.css','Theme shape escapes the shared decoration layer: '+path)
}
console.log('Audited',shared.length,'shared PNGs,',variants.length,'Flower Notes variants, and',PACK_ICON_KEYS.length,'theme keys')
