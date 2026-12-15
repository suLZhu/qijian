import test from 'node:test'
import assert from 'node:assert/strict'
import {circleIdentityContext} from '../src/circleIdentity.mjs'
import {YANWEIXI,YANSHUO} from '../src/appLockPlay.mjs'

const wei={id:YANWEIXI,name:'晏未晞'},shuo={id:YANSHUO,name:'言朔'}

test('群聊里晏未晞知道言朔是谁、怎么 @、应用锁分工',()=>{
  const text=circleIdentityContext(wei,[wei,shuo])
  assert.match(text,/你（晏未晞）和言朔/)
  assert.match(text,/同住在栖间/)
  assert.match(text,/speaker 为「言朔」的是言朔说的话/)
  assert.match(text,/@言朔/)
  assert.match(text,/@晏未晞 点名时，那是在叫你/)
  assert.match(text,/晏未晞能锁定、解锁和查询应用锁/)
  assert.match(text,/言朔只能解锁应用锁，不能新增或延长锁定/)
  assert.match(text,/不要问他是谁/)
  assert.match(text,/私聊和群聊的记忆是相通的/)
  assert.doesNotMatch(text,/并不知道|不要在群里透露/)
})

test('群聊里言朔知道晏未晞是谁，分工不反',()=>{
  const text=circleIdentityContext(shuo,[wei,shuo])
  assert.match(text,/你（言朔）和晏未晞/)
  assert.match(text,/@晏未晞/)
  assert.match(text,/言朔只能解锁应用锁/)
  assert.doesNotMatch(text,/言朔能锁定/)
})

test('无对方时不编造第三位成员',()=>{
  const text=circleIdentityContext(wei,[wei])
  assert.match(text,/两个人/)
  assert.doesNotMatch(text,/言朔/)
  assert.equal(circleIdentityContext(null,[wei]),'')
})
