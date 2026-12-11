import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash} from 'node:crypto'
import {CHAT_STICKER_URLS,resolveChatStickerUrl} from '../src/chatStickerMap.mjs'
import {groupStickerParts,isChatStickerMarkup} from '../src/chatStickerDisplay.mjs'
import {markdownToHtml} from '../src/richText.mjs'

const cat=CHAT_STICKER_URLS['思考']
const photo='https://pic1.imgdb.cn/i/regular-photo.jpg'

test('5.19 mapping is unchanged and supports short names and alt aliases',()=>{
  assert.equal(Object.keys(CHAT_STICKER_URLS).length,199)
  assert.equal(createHash('sha256').update(JSON.stringify(CHAT_STICKER_URLS)).digest('hex'),'d12b03f2731c5b907c52c1de72baaaed61cd02ac860fdb90ee97ba475d99a399')
  assert.equal(resolveChatStickerUrl('思考'),cat)
  assert.equal(resolveChatStickerUrl('placeholder','思考'),cat)
  assert.equal(resolveChatStickerUrl(photo,'思考'),photo)
  assert.equal(resolveChatStickerUrl('constructor','toString'),'')
})

test('private-chat rich text resolves a mapped name without a worldbook',()=>{
  const html=markdownToHtml('看这个 ![思考](思考)')
  assert.ok(html.includes('src="'+cat+'"'))
  assert.ok(isChatStickerMarkup({src:cat}))
  assert.ok(isChatStickerMarkup({src:CHAT_STICKER_URLS['我错哪了'].replaceAll('&','&amp;')}))
  assert.ok(markdownToHtml('![思考]('+photo+')').includes('src="'+photo+'"'))
  assert.equal(isChatStickerMarkup({src:photo,alt:'思考'}),false)
  assert.doesNotMatch(markdownToHtml('`![思考](思考)`'),/<img/)
})

test('group chat resolves mapped names without a worldbook and leaves other text alone',()=>{
  const a=groupStickerParts('看 ![思考](思考) 和 ![思考]('+photo+')')
  assert.deepEqual(a,['看 ',{src:cat,alt:'思考'},' 和 ![思考]('+photo+')'])
  assert.deepEqual(groupStickerParts('![不存在的名字](不存在的名字)'),['![不存在的名字](不存在的名字)'])
  assert.deepEqual(groupStickerParts('`![思考](思考)`'),['`![思考](思考)`'])
})
