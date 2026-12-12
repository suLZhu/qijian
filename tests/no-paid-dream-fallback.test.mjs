import test from 'node:test'
import assert from 'node:assert/strict'
import { requestMemoryModel } from '../src/dreamRunner.mjs'

test('manual paid dream failure does not send the same evidence to the chat model', async()=>{
  const preferred={ vendorId:'ds', model:'configured-only' }
  const slots=[]
  const value=await requestMemoryModel({preferred,body:{},trigger:'manual',primaryFirst:true,allowFallback:false,
    request:async(_body,slot)=>{slots.push(slot);return new Response('',{status:429})}})
  assert.equal(value,null)
  assert.deepEqual(slots,[preferred])
})
