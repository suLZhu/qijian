import test from 'node:test'
import assert from 'node:assert/strict'
import {desktopItemKey,desktopPlayers,saveDesktopPlayers,orderDesktopItems} from '../src/phoneDesktopSharing.mjs'
const fakeStorage=()=>{
  const m=new Map()
  return {getItem:key=>m.get(key)??null,setItem:(key,value)=>m.set(key,value),removeItem:key=>m.delete(key)}
}
test('only an explicit grant permits a peer, scoped to assistant and widget ID',()=>{
  const storage=fakeStorage()
  const people=['a','b']
  assert.deepEqual(desktopPlayers(storage,'a','board',people),['a'])
  assert.throws(()=>saveDesktopPlayers(storage,'a','board',['a','b','new'],true),/明确/)
  saveDesktopPlayers(storage,'a','board',people,true)
  assert.deepEqual(desktopPlayers(storage,'a','board',['a','b','new']),people)
  assert.deepEqual(desktopPlayers(storage,'b','board',people),['b'])
  assert.deepEqual(desktopPlayers(storage,'a','other',people),['a'])
  assert.deepEqual(desktopPlayers(storage,'b','board',['a']),[])
  saveDesktopPlayers(storage,'a','board',people,false)
  assert.deepEqual(desktopPlayers(storage,'a','board',people),['a'])
})
test('same widget ID under two assistants stays addressable through desktop sorting',()=>{
  const a={key:desktopItemKey('a','board')}, b={key:desktopItemKey('b','board')}, c={key:desktopItemKey('b','note')}
  assert.notEqual(a.key,b.key)
  assert.deepEqual(orderDesktopItems([a,b,c],[b.key,b.key,'old']),[b,a,c])
})
