import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectThemeCoverage } from '../scripts/theme-coverage.mjs'
import { readFile } from 'node:fs/promises'

const input = { format:'qijian-theme-pack', name:'测试主题', tokens:{ accent:'#345', pageBg:'#eee' } }
const inspect = values => inspectThemeCoverage(Buffer.from(JSON.stringify({...input,...values})))
const row = (report,id) => report.rows.find(item=>item.id===id)

test('巡检区分未提供素材、读取成功和当前需要引擎支持的能力',async()=>{
  const report=await inspect({background:{image:'data:image/webp;base64,AAAA'},font:{family:'测试字体'}})
  assert.equal(row(report,'wallpaper').status,'covered')
  assert.equal(row(report,'font').status,'fallback')
  assert.match(row(report,'font').detail,/只有字体名称/)
  assert.equal(row(report,'home-art').status,'fallback')
  assert.equal(row(report,'native-art').status,'engine')
  assert(report.storedBytes>0)
  assert.match(report.acceptance[0],/重启/)
})

test('巡检区分自带字体、联网壁纸、关闭压纹与默认兜底',async()=>{
  const report=await inspect({background:{image:'https://example.test/bg.webp'},
    tokens:{...input.tokens,'relief-image':'url(data:image/webp;base64,AAAA)','relief-opacity':'0'},
    font:{family:'测试字体',src:'data:font/woff2;base64,AAAA'}})
  assert.equal(row(report,'wallpaper').status,'review')
  assert.equal(row(report,'relief').status,'fallback')
  assert.equal(row(report,'font').status,'covered')
})

test('图标按应用入口和别名统计，不把未解析的文件名当成图标',async()=>{
  const report=await inspect({icons:{world:'📖',chat:'missing.png',home:'data:image/webp;base64,AAAA',unknown:'Z'}})
  const map=JSON.parse(await readFile(new URL('../scripts/ui-icon-map.json',import.meta.url),'utf8'))
  assert.match(row(report,'icons').detail,new RegExp(Object.keys(map).length+' 个入口：图片 1，文字图形 1'))
  assert(report.missingIcons.includes('chat'))
  assert(!report.missingIcons.includes('book'))
  assert(!report.missingIcons.includes('home'))
  assert.deepEqual(report.invalidIcons,['chat'])
})

test('沿用实际主题解析器拒绝无效数据',async()=>{
  await assert.rejects(inspect({format:'wrong'}),/不是栖间美化包/)
})
