import {test} from 'node:test'
import assert from 'node:assert/strict'
import {themeIconCandidate,supportsIconMasks} from '../src/themeIconAssets.mjs'
import {normalizeThemePack,packCssVars} from '../src/themePack.mjs'

test('有意义的 Unicode 图案完整保留，空白、零宽控制字符与外链没有覆盖默认图标',()=>{
  for(const v of [undefined,'   ','\u200b','\ufeff','\u2800','\u3164','\u200d\u0300','https://place.test/empty.png','data:foo;base64,zz'])assert.equal(themeIconCandidate(v),undefined)
  const joined='👩‍❤️‍💋‍👨', flag='🇨🇳'
  assert.equal(themeIconCandidate(joined),joined)
  assert.equal(themeIconCandidate(flag),flag)
  assert.equal(themeIconCandidate(' 📚 '),'📚')
  assert.equal(themeIconCandidate('abcdEFG'),'abcd')
  assert.equal(themeIconCandidate('data:image/png;base64,AAAA'),'data:image/png;base64,AAAA')
})
test('无 CSS mask 的 WebView 选择原生位图，支持 WebKit 前缀则继续共享遮罩',()=>{
  assert.equal(supportsIconMasks({supports:()=>false}),false)
  assert.equal(supportsIconMasks({supports:prop=>prop==='-webkit-mask-image'}),true)
})
test('主题剪裁只控制底层，无法用透明 icon 色清掉默认按钮前景',()=>{
  const pack=normalizeThemePack({name:'裁切',tokens:{icon:'rgba(80,70,60,0)','pill-mask':'url(data:image/png;base64,AAAA)','action-clip':'inset(95% 0 0 0)'}})
  const vars=packCssVars(pack)
  assert.equal(vars['--theme-icon-color'],undefined)
  assert.equal(vars['--qj-pill-skin-content'],'""')
  assert.equal(vars['--qj-action-skin-host-bg'],'var(--transparent)')
  assert.equal(packCssVars(normalizeThemePack({name:'重置',tokens:{icon:'rgb(80,70,0)','pill-clip':'none'}}))['--theme-icon-color'],'rgb(80,70,0)')
  assert.throws(()=>normalizeThemePack({name:'错误',tokens:{'action-mask':'url(https://example.test/a);display:none'}}))
})
