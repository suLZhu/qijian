import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

test('custom sticker library provides 50 slots',()=>{
  const stickers=readFileSync(new URL('../src/imageStickers.ts',import.meta.url),'utf8')
  const manager=readFileSync(new URL('../src/StickerManager.tsx',import.meta.url),'utf8')
  assert.match(stickers,/export const STICKER_LIMIT=50/)
  assert.match(manager,/\{images\.length\} \/ \{STICKER_LIMIT\}/)
  assert.match(manager,/images\.length>=STICKER_LIMIT/)
})

// 6.15 packaging retry: previous Assemble step failed after tests and smoke passed.
