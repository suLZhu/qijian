// Actual component render, without browser or stored user data. The interactive
// test is tests/browser/candy-shop-ui.html and requires a real browser.
import {createServer} from 'vite'
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import assert from 'node:assert/strict'
const server=await createServer({logLevel:'error',server:{middlewareMode:true},appType:'custom'})
try{
  const {JarVisual}=await server.ssrLoadModule('/src/CandyCabinet.tsx')
  const {PhoneObjectIcon}=await server.ssrLoadModule('/src/PhoneObjectIcon.tsx')
  const jar={name:'test',appearance:{shape:'oval',label:'test',glassTint:'#c4d5c0'}}
  const candies=Array.from({length:24},(_,i)=>({id:String(i),shape:'round',wrapper:{color:'#ddaab0',pattern:'stripe'}}))
  const render=(count,big=false)=>renderToStaticMarkup(React.createElement(JarVisual,{jar,candies:candies.slice(0,count),big}))
  const empty=render(0),one=render(1),full=render(24,true)
  assert.match(empty,/--jar-fill:0%/);assert(!empty.includes('qj-candy-piled-piece'))
  assert.match(one,/--jar-fill:27%/);assert.equal((one.match(/qj-candy-piled-piece/g)||[]).length,1)
  assert.match(full,/--jar-fill:100%/);assert.equal((full.match(/qj-candy-piled-piece/g)||[]).length,24)
  assert.equal((render(24).match(/qj-candy-piled-piece/g)||[]).length,18)
  const art=renderToStaticMarkup(React.createElement(PhoneObjectIcon,{kind:'sugar'},React.createElement('span',null,'fallback')))
  assert.match(art,/data-object="sugar"/);assert.match(art,/phone-object-fallback/)
  console.log('SSR render fixture: empty, partial, full, capped jar and icon fallback PASS')
}finally{await server.close()}
