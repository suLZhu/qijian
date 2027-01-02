import test from 'node:test'
import assert from 'node:assert/strict'
import {hearingChoice,supportsAudioUnderstanding,resolveRecognitionRoute,hearingModelPresets,recognizeAudio,analyzeAudio} from '../src/hearingProtocol.mjs'
const asr='FunAudioLLM/SenseVoiceSmall',omni='Qwen/Qwen3-Omni-30B-A3B-Instruct'
const vendor={id:'sf',endpoint:'https://api.siliconflow.cn/v1',keys:[{id:'k',value:'fixture'}],models:[{id:'text-chat',selected:true},{id:omni,selected:true}]}
const file=new File([new Uint8Array([1,2,3,4])],'sample.wav',{type:'audio/wav'})
test('听觉独立选择官方转写预设，不要求普通聊天模型清单另行勾选',async()=>{
 const cfg={vendor:'sf',model:asr,path:'audio/transcriptions',mode:'transcribe',language:'zh',prompt:'测试词'}
 assert.equal(hearingChoice(cfg).model,asr)
 assert(hearingModelPresets(vendor).some(m=>m.value===asr))
 const source=resolveRecognitionRoute([vendor],cfg)
 assert(source)
 const result=await recognizeAudio({...source,file,fetchImpl:async(url,init)=>{
  assert.equal(url,'https://api.siliconflow.cn/v1/audio/transcriptions')
  const data=await new Request(url,init).formData()
  assert.equal(data.get('model'),asr)
  assert.equal(data.has('language'),false);assert.equal(data.has('prompt'),false)
  assert.deepEqual(new Uint8Array(await data.get('file').arrayBuffer()),new Uint8Array([1,2,3,4]))
  return Response.json({text:'识别成功'})
 }})
 assert.equal(result.text,'识别成功')
 assert.equal(resolveRecognitionRoute([{...vendor,models:[{id:asr,hidden:true,selected:true}]}],cfg),null)
 assert.equal(resolveRecognitionRoute([{...vendor,enabled:false}],cfg),null)
})
test('模型能力自动选路，普通转写、音色生成与实时协议不会当原音理解',()=>{
 assert.equal(supportsAudioUnderstanding(vendor,asr),false)
 assert.equal(supportsAudioUnderstanding(vendor,omni),true)
 assert(hearingModelPresets(vendor).some(m=>m.value===omni))
 for(const model of ['text-chat','CosyVoice2-0.5B','gpt-4o-realtime-preview','gemini-2.5-flash-preview-tts'])assert.equal(supportsAudioUnderstanding(vendor,model),false)
 assert.equal(supportsAudioUnderstanding({...vendor,apiProtocol:'gemini'},'gemini-2.5-flash'),true)
 assert.equal(supportsAudioUnderstanding({...vendor,apiProtocol:'responses'},omni),false)
 assert.equal(supportsAudioUnderstanding({...vendor,modelOverrides:{custom:{type:'chat',input:['text','audio']}}},'custom'),true)
 assert.deepEqual(hearingChoice({vendor:'sf',model:asr,audioAnalysis:{enabled:true,vendor:'sf',model:omni}}),{vendor:'sf',model:omni,analysis:true})
})
test('硅基流动原音按官方 audio_url 发送；同模型可用于通话转写',async()=>{
 let calls=0
 for(const transcriptOnly of [false,true]){
  const r=await analyzeAudio({vendor,config:{enabled:true,vendor:'sf',model:omni},file,transcriptOnly,fetchImpl:async(url,init)=>{
    calls++
    assert.equal(url,'https://api.siliconflow.cn/v1/chat/completions')
    const content=JSON.parse(init.body).messages[0].content
    assert.equal(content[1].type,'audio_url')
    assert.equal(content[1].audio_url.url,'data:audio/wav;base64,AQIDBA==')
    assert.match(content[0].text,transcriptOnly?/只转写/:/不是只转写/)
    return Response.json({choices:[{finish_reason:'stop',message:{content:transcriptOnly?'测试文字':'听觉观察'}}]})
  }})
  assert.equal(r.text,transcriptOnly?'测试文字':'听觉观察')
 }
 assert.equal(calls,2)
})

test('旧版单听觉选择的已勾选原音模型无需重新保存，自动走原音而非错误 ASR',async()=>{
 const {configuredHearingAnalysis,resolveAudioAnalysisRoute}=await import('../src/hearingProtocol.mjs')
 for(const mode of ['understand','transcribe']){
   const old={vendor:'sf',model:omni,mode,path:'audio/transcriptions'}
   const analysis=configuredHearingAnalysis([vendor],old)
   assert.deepEqual(analysis,{enabled:true,vendor:'sf',model:omni})
   assert.equal(hearingChoice(old,[vendor]).analysis,true)
   assert(resolveAudioAnalysisRoute([vendor],analysis))
   assert.equal(resolveRecognitionRoute([vendor],old),null)
   assert.equal(configuredHearingAnalysis([{...vendor,hidden:true}],old).enabled,false)
   assert.equal(configuredHearingAnalysis([vendor],{...old,audioAnalysis:{enabled:false}}).enabled,false)
 }
})
