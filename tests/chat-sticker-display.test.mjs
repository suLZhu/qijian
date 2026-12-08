import assert from 'node:assert/strict'
import {test} from 'node:test'
import {chatStickerSource,collectWorldbookStickerSources,groupStickerParts,isChatStickerMarkup} from '../src/chatStickerDisplay.mjs'

const cat='https://images.example.test/cat.gif?v=2&x=1'
const photo='https://images.example.test/portrait.gif'
test('sticker classification requires an explicit marker or exact known image identity',()=>{
  const guide={title:'表情包使用指南',content:'发这个：![]('+cat+')',boundCharacters:['alpha']}
  const unrelated={title:'生活素材',content:photo,boundCharacters:['alpha']}
  const hints=collectWorldbookStickerSources([guide,unrelated])
  assert.equal(isChatStickerMarkup({src:cat},hints.get('alpha')),true)
  assert.equal(isChatStickerMarkup({src:cat.replace('&','&amp;')},hints.get('alpha')),true)
  assert.equal(isChatStickerMarkup({src:cat.replace('v=2','v=3')},hints.get('alpha')),false)
  assert.equal(isChatStickerMarkup({src:cat},hints.get('beta')),false)
  assert.equal(isChatStickerMarkup({src:photo,alt:'公园随拍'},hints.get('alpha')),false)
  assert.equal(isChatStickerMarkup({src:photo,alt:'表情包：抱抱'}),true)
  assert.equal(isChatStickerMarkup({src:photo,title:'sticker: hello'}),true)
  assert.equal(isChatStickerMarkup({src:photo,alt:'这张照片的表情很自然'}),false)
  assert.equal(chatStickerSource('javascript:alert(1)'),'')
  assert.equal(chatStickerSource('https://user:secret@example.test/a.gif'),'')
  assert.equal(chatStickerSource('data:image/svg+xml;base64,AAAA'),'')
})

test('group chat renders only recognized markdown sticker images and leaves the rest as literal text',()=>{
  const known=new Set([cat])
  const raw='抱抱 ![]('+cat+')，照片 ![随拍]('+photo+')\n\n<iframe src="https://example.test/"></iframe>\n\n`![表情]('+photo+')`'
  const parts=groupStickerParts(raw,known)
  assert.deepEqual(parts.filter(p=>typeof p!=='string'),[{src:cat,alt:'图片表情'}])
  const literal=parts.filter(p=>typeof p==='string').join('')
  assert.match(literal,/!\[随拍\]/)
  assert.match(literal,/<iframe/)
  assert.match(literal,/`!\[表情\]/)
  const unrecognized='![照片]('+photo+')'
  assert.deepEqual(groupStickerParts(unrecognized,known),[unrecognized])
})
