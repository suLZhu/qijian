import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzeAudio,encodePcmWave,resolveAudioAnalysisRoute} from '../src/hearingProtocol.mjs'
import {currentAudioObservationContext,readAudioObservation} from '../src/voiceRecognitionFallback.mjs'
import {conversationTextWithVoice} from '../src/assistantVoiceDelivery.mjs'
import {clearVendorLocalReferences,modelReferenceList,vendorReferenceList} from '../src/vendorCleanup.mjs'

const bytes=encodePcmWave({length:32,sampleRate:16000,numberOfChannels:1,getChannelData:()=>new Float32Array(32)})
const wave=()=>new File([bytes],'clip.wav',{type:'audio/wav'})
const config={enabled:true,vendor:'hear',model:'fixture-audio'}
const vendor={id:'hear',endpoint:'https://provider.example/v1beta',apiProtocol:'gemini',keys:[{id:'a',role:'backup',value:'backup-key'},{id:'b',role:'primary',value:'primary-key'}],models:[{id:config.model,selected:true}]}
const answer={candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'私有推理'},{text:'实际观察夹具'}]}}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:4}}
test('Gemini 真原音：同一文件、真实 MIME、供应商协议、备用 Key 优先并如实返回观察',async()=>{
  const requests=[]
  const result=await analyzeAudio({vendor,config,file:wave(),fetchImpl:async(url,init)=>{
    requests.push({url,headers:init.headers})
    assert.equal(url,'https://provider.example/v1beta/models/fixture-audio:generateContent')
    const body=JSON.parse(init.body)
    assert.equal(body.contents.length,1)
    const actual=body.contents[0].parts[1].inlineData
    assert.equal(actual.mimeType,'audio/wav')
    assert.deepEqual(new Uint8Array(Buffer.from(actual.data,'base64')),bytes)
    assert.match(body.contents[0].parts[0].text,/不是只转写/)
    if(requests.length===1)return Response.json({error:{message:'invalid'}},{status:401})
    return Response.json(answer)
  }})
  assert.deepEqual(requests.map(r=>r.headers['x-goog-api-key']),['backup-key','primary-key'])
  assert.equal(result.text,'实际观察夹具')
  assert.deepEqual(result.usage,{prompt_tokens:12,completion_tokens:4})
})
test('兼容 input_audio 请求真带音频，模型报失败绝不生成观察',async()=>{
  const compatible={...vendor,apiProtocol:'openai',endpoint:'https://relay.example/v1'}
  const r=await analyzeAudio({vendor:compatible,config,file:wave(),fetchImpl:async(url,init)=>{
    assert.equal(url,'https://relay.example/v1/chat/completions')
    const actual=JSON.parse(init.body).messages[0].content[1]
    assert.equal(actual.type,'input_audio');assert.equal(actual.input_audio.format,'wav')
    assert.deepEqual(new Uint8Array(Buffer.from(actual.input_audio.data,'base64')),bytes)
    return Response.json({choices:[{finish_reason:'stop',message:{content:'明确观察'}}]})
  }})
  assert.equal(r.text,'明确观察')
  await assert.rejects(analyzeAudio({vendor:compatible,config,file:wave(),fetchImpl:async()=>Response.json({choices:[{message:{content:''}}]})}),/未返回有效观察/)
})
test('未开启、供应商删除、隐藏、未选模型都不能挂载，临发送前撤销可阻止外发和密钥重试',async()=>{
  assert.equal(resolveAudioAnalysisRoute([vendor],{...config,enabled:false}),null)
  assert.equal(resolveAudioAnalysisRoute([] ,config),null)
  assert.equal(resolveAudioAnalysisRoute([{...vendor,models:[{id:config.model,selected:false}]}],config),null)
  assert.equal(resolveAudioAnalysisRoute([{...vendor,hidden:true}],config),null)
  assert.equal(resolveAudioAnalysisRoute([vendor],{mode:'understand',vendor:'hear',model:'fixture-audio'}),null)
  let sent=0
  await assert.rejects(analyzeAudio({vendor,config,file:wave(),canSend:()=>false,fetchImpl:async()=>{sent++;return Response.json(answer)}}),/配置已变化/)
  assert.equal(sent,0)
  await assert.rejects(analyzeAudio({vendor,config,file:wave(),canSend:()=>sent===0,fetchImpl:async()=>{sent++;return Response.json({error:'auth'},{status:401})}}),/配置已变化/)
  assert.equal(sent,1)
})
test('观察与转写/用户正文严格区分，只进当前轮而不是后续历史',()=>{
  const audio={type:'audio/wav',audioObservation:'观察夹具：不能冒充用户'}
  assert.equal(readAudioObservation(audio),audio.audioObservation)
  assert.equal(readAudioObservation({...audio,type:'text/plain'}),undefined)
  const current=currentAudioObservationContext([audio])
  assert.match(current,/不是用户原话/)
  assert.match(current,/当前聊天模型直接收到原音/)
  assert.match(current,/观察夹具/)
  assert(!conversationTextWithVoice({role:'user',content:'',attachments:[audio]}).includes(audio.audioObservation))
  assert.match(currentAudioObservationContext([{type:'audio/wav',audioAnalysisFailure:true}]),/原音理解失败/)
})
test('供应商及模型清理覆盖新听觉路，不删除正常 ASR',()=>{
  const hearing={vendor:'asr',model:'whisper',audioAnalysis:config},key='ai-home.hearing.a'
  const local={hearing:{a:hearing}}
  assert(vendorReferenceList({vendor,assistants:[{id:'a',name:'甲'}],local}).some(x=>x.includes('原始音频理解')))
  assert(modelReferenceList({assistants:[{id:'a',name:'甲'}],local},'hear','fixture-audio').some(x=>x.includes('原始音频理解')))
  const data=new Map([[key,JSON.stringify(hearing)]])
  const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}
  clearVendorLocalReferences(storage,'hear',['a'])
  assert.equal(JSON.parse(data.get(key)).vendor,'asr')
  assert.deepEqual(JSON.parse(data.get(key)).audioAnalysis,{enabled:false,vendor:'',model:''})
})
