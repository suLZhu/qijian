import {test} from 'node:test'
import assert from 'node:assert/strict'
import {synthesizeSpeech} from '../src/speechProtocol.mjs'
const vendor={endpoint:'https://example.com/v1',keys:[{value:'secret',enabled:true}],modelsPath:''}
const config={model:'tts-1',voice:'alloy',path:'audio/speech'}
test('语音合成发送已配置模型并返回真实音频',async()=>{
  let sent
  const audio=await synthesizeSpeech({vendor,config,text:'你好',fetchImpl:async(url,options)=>{sent={url,options};return new Response(new Uint8Array([1,2]),{headers:{'content-type':'audio/mpeg'}})}})
  assert.equal(sent.url,'https://example.com/v1/audio/speech')
  assert.deepEqual(JSON.parse(sent.options.body),{model:'tts-1',voice:'alloy',input:'你好'})
  assert.equal(audio.size,2)
})
test('拒绝外站接口和空音频',async()=>{
  await assert.rejects(()=>synthesizeSpeech({vendor,config:{...config,path:'https://other.example/speech'},text:'你好'}),/接口路径/)
  await assert.rejects(()=>synthesizeSpeech({vendor,config,text:'你好',fetchImpl:async()=>new Response(null)}),/没有返回音频/)
})
