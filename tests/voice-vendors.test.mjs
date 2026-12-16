import test from 'node:test'
import assert from 'node:assert/strict'
import {SPEECH_COMPATIBLE_PRESETS,availableSpeechVoices,synthesizeConfiguredSpeech} from '../src/speechProtocol.mjs'
import {hearingModelPresets,recognizeAudio} from '../src/hearingProtocol.mjs'

for(const choice of SPEECH_COMPATIBLE_PRESETS)test(choice.model+' uses its provider settings',async()=>{
  const settings={...choice,provider:'compatible',source:'independent',path:'audio/speech',speed:1}
  assert(availableSpeechVoices(settings,{builtins:true}).some(x=>x.voiceId===choice.voice))
  await synthesizeConfiguredSpeech({settings,text:choice.sample,apiKey:'mock-key',fetchImpl:async(url,init)=>{
    assert.equal(url,choice.endpoint+'/audio/speech')
    assert.equal(init.headers.Authorization,'Bearer mock-key')
    const data=JSON.parse(init.body)
    assert.equal(data.model,choice.model)
    assert.equal(data.voice,choice.voice)
    assert.equal(data.response_format,choice.id==='groq-orpheus'?'wav':undefined)
    return new Response(new Uint8Array([1,2,3]),{headers:{'Content-Type':'audio/wav'}})
  }})
})

test('Groq and Mistral expose the correct transcription models and fields',async()=>{
  const groq={endpoint:'https://api.groq.com/openai/v1',keys:[{id:'mock',value:'mock-key',enabled:true}]}
  const mistral={...groq,endpoint:'https://api.mistral.ai/v1'}
  assert.deepEqual(hearingModelPresets(groq).map(x=>x.value),['whisper-large-v3-turbo','whisper-large-v3'])
  assert.equal(hearingModelPresets(mistral)[0].value,'voxtral-mini-transcribe-3')
  assert(!hearingModelPresets({...groq,endpoint:'https://api.groq.com.example/v1'}).some(x=>x.value==='whisper-large-v3-turbo'))
  for(const vendor of [groq,mistral]){
    const model=hearingModelPresets(vendor)[0].value
    const config={mode:'transcribe',model,language:'zh',prompt:'栖间，晏未晞',path:'audio/transcriptions'}
    const file=new File([new Uint8Array([1,2,3])],'test.wav',{type:'audio/wav'})
    const res=await recognizeAudio({vendor,config,file,fetchImpl:async(url,init)=>{
      assert.equal(url,vendor.endpoint+'/audio/transcriptions')
      const form=await new Request(url,init).formData()
      assert.deepEqual(form.getAll('context_bias'),vendor===mistral?['栖间','晏未晞']:[])
      assert.equal(form.get('prompt'),vendor===mistral?null:'栖间，晏未晞')
      assert.equal(form.get('language'),'zh')
      return Response.json({text:'模拟回复'})
    }})
    assert.equal(res.text,'模拟回复')
  }
})
