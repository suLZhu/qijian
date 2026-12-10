import test from 'node:test'
import assert from 'node:assert/strict'
import {listMcpToolCatalog} from '../src/mcpToolCatalog.mjs'

test('fetch all pages following exact cursors; deduplicate server repeats',async()=>{
  const inputs=[]
  const list=await listMcpToolCatalog(async params=>{
    inputs.push(params)
    if(!params.cursor)return {tools:[{name:'list_games'}],nextCursor:'next/opaque=1'}
    return {tools:[{name:'list_games'},{name:'nostos_status'},{name:'get_self'}]}
  })
  assert.deepEqual(inputs,[{},{cursor:'next/opaque=1'}])
  assert.deepEqual(list.map(item=>item.name),['list_games','nostos_status','get_self'])
})

test('reject partial catalogs on an invalid cursor, overlong listing or aborted request',async()=>{
  await assert.rejects(listMcpToolCatalog(async()=>({tools:[{name:'first'}],nextCursor:'same'})),/分页无效/)
  await assert.rejects(listMcpToolCatalog(async()=>({tools:[{name:'first'}],nextCursor:'more'}),{maxPages:1}),/分页上限/)
  await assert.rejects(listMcpToolCatalog(async()=>({tools:[{name:'a'},{name:'b'}]}),{maxTools:1}),/数量上限/)
  const controller=new AbortController()
  await assert.rejects(listMcpToolCatalog(async()=>{
    controller.abort()
    return {tools:[{name:'a'}]}
  },{signal:controller.signal}),{name:'AbortError'})
})
