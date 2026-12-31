import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {buildSandboxDocument} from '../src/sandboxCard.mjs'

const doc=()=>buildSandboxDocument({
  prepared:{html:'<input type="month" data-input="month"><input type="date"><input type="time"><input type="datetime-local"><select><option value="a">甲</option></select>',styles:[],scripts:[],links:[]},
  css:'',js:'',token:'t',
  theme:{'--ink':'#403b35','--panel':'#fffdf9','--accent':'#9b7b64','--surface':'#f5f0e6','--line':'#ddd5c7','--field':'#faf6ef','--muted':'#81786d'},
})

test('37 widget document intercepts native pickers with themed self-drawn ones',()=>{
  const html=doc()
  for(const type of ['month','date','time','datetime-local'])assert.match(html,new RegExp(type))
  assert.match(html,/qj-pick-panel/)
  assert.match(html,/var\(--panel/)
  assert.match(html,/--panel:#fffdf9/)
  assert.match(html,/--accent:#9b7b64/)
  // 回填 value 并触发 input/change
  assert.match(html,/dispatchEvent\(new Event\('input'/)
  assert.match(html,/dispatchEvent\(new Event\('change'/)
  // alert/confirm/prompt 不走原生
  assert.match(html,/window\.alert=/)
  assert.match(html,/window\.confirm=/)
  assert.match(html,/confirm:function\(message\)\{return dialog\('confirm',message\);\}/)
})

test('37 own pages have no native date/select/confirm left',()=>{
  const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8')
  assert.doesNotMatch(read('PhotoAlbum.tsx'),/type="date"/)
  assert.match(read('PhotoAlbum.tsx'),/DateField/)
  assert.doesNotMatch(read('SugarJar.tsx'),/<select/)
  assert.match(read('SugarJar.tsx'),/SelectField/)
  assert.doesNotMatch(read('SafeModePage.tsx'),/window\.confirm/)
  assert.match(read('SafeModePage.tsx'),/confirmDialog/)
})
