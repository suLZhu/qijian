import {createServer} from 'vite'
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import assert from 'node:assert/strict'
const m=new Map();globalThis.localStorage={getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}
const server=await createServer({logLevel:'error',server:{middlewareMode:true},appType:'custom'})
try {
 const {GameHouse,FishRoundStatus}=await server.ssrLoadModule('/src/GameHouse.tsx')
 const {startFishRound,recordFishMessage}=await server.ssrLoadModule('/src/fishpond.mjs')
 const a='a',b='b',conversationId='demo-chat',secret='不应出现在聊天栏的暗号'
 const props={assistants:[{id:a,name:'甲'},{id:b,name:'乙'}],conversations:{a:[{id:conversationId,title:'聊天'}]},activeIds:{a:conversationId},onOpenChat(){}}
 const house=renderToStaticMarkup(React.createElement(GameHouse,props))
 assert.match(house,/游戏屋/);assert.match(house,/电子鱼塘/);assert.match(house,/童话旅行/)
 assert.equal(renderToStaticMarkup(React.createElement(FishRoundStatus,{conversationId})), '')
 const state=startFishRound({pond:'幻想',target:secret,conversationId,players:[a]})
 const running=renderToStaticMarkup(React.createElement(FishRoundStatus,{conversationId}))
 assert.match(running,/垂钓中/);assert.ok(!running.includes(secret));assert.equal(renderToStaticMarkup(React.createElement(FishRoundStatus,{conversationId:'other'})),'')
 recordFishMessage({roundId:state.round.id,conversationId,assistantId:a,messageId:'reply',role:'assistant',text:secret})
 assert.equal(renderToStaticMarkup(React.createElement(FishRoundStatus,{conversationId})), '')
 console.log('SSR fishpond component: public launcher, active-only status, no secret leak, settled status PASS')
}finally{await server.close()}
