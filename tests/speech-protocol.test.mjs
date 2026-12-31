import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generatedVoiceFile, synthesizeConfiguredSpeech} from '../src/speechProtocol.mjs'
const vendor={id:'v1',name:'V',endpoint:'https://example.com/v1',keys:[{value:'secret',enabled:true}],modelsPath:''}
const config={provider:'compatible',source:'vendor',vendor:'v1',model:'tts-1',voice:'alloy',path:'audio/speech'}
const synth=async({config:cfg,text,fetchImpl})=>{const r=await synthesizeConfiguredSpeech({vendors:[vendor],settings:cfg,text,fetchImpl});return r.audio}
test('语音合成发送已配置模型并返回真实音频',async()=>{
  let sent
  const audio=await synth({config,text:'你好',fetchImpl:async(url,options)=>{sent={url,options};return new Response(new Uint8Array([1,2]),{headers:{'content-type':'audio/mpeg'}})}})
  assert.equal(sent.url,'https://example.com/v1/audio/speech')
  assert.deepEqual(JSON.parse(sent.options.body),{model:'tts-1',voice:'alloy',input:'你好'})
  assert.equal(audio.size,2)
})
test('拒绝外站接口和空音频',async()=>{
  await assert.rejects(()=>synth({config:{...config,path:'https://other.example/speech'},text:'你好'}),/接口路径/)
  await assert.rejects(()=>synth({config,text:'你好',fetchImpl:async()=>new Response(null)}),/没有返回音频/)
})

test('生成语音按音频格式保存，通用二进制响应识别 WAV 容器', async () => {
  const wav = await generatedVoiceFile(new Blob(['RIFF____WAVE'], {type:'application/octet-stream'}))
  assert.equal(wav.type, 'audio/wav')
  assert.equal(wav.name, '助手语音.wav')
  assert.equal(await wav.text(), 'RIFF____WAVE')
  const ogg = await generatedVoiceFile(new Blob(['OggS'], {type:'audio/ogg; codecs=opus'}))
  assert.equal(ogg.name, '助手语音.ogg')
  assert.equal(ogg.type, 'audio/ogg')
})
test('拒绝把 HTTP 200 的 JSON 或无法识别的二进制写成语音条', async () => {
  for (const type of ['application/json', 'application/octet-stream', '']) {
    await assert.rejects(generatedVoiceFile(new Blob(['{"error":"failure"}'], {type})), /音频格式/)
  }
})

test('清理动作、嵌套中英文括号、音乐装饰与组合表情，保留正文语气', async () => {
  const {cleanSpeechText}=await import('../src/speechProtocol.mjs')
  const input='👋🏽 *挥手* 顾惟，（小声 (笑)）你听。**我在呢**… 3 点见！ ♬☆ 🇨🇳 1️⃣'
  assert.equal(cleanSpeechText(input),'顾惟， 你听。我在呢… 3 点见！')
  assert.equal(cleanSpeechText('＊抬起头＊晚上好。(叹气) 好好休息吧？'),'晚上好。 好好休息吧？')
  assert.equal(cleanSpeechText('**晚安**，明天再聊（未闭合动作'),'晚安，明天再聊')
  let sent
  await synth({config,text:input,fetchImpl:async(_url,options)=>{
    sent=JSON.parse(options.body).input
    return new Response('binary',{headers:{'content-type':'audio/mpeg'}})
  }})
  assert.equal(sent,cleanSpeechText(input))
  await assert.rejects(synth({config,text:'*笑* （挥手） 👨‍👩‍👧‍👦 ☆ …',fetchImpl:()=>{throw Error('must not call provider')}}),/没有可朗读/)
})

function fakeStorage(initial={}) {
  const items=new Map(Object.entries(initial))
  return {
    getItem(key){return items.get(key)??null},
    setItem(key,value){items.set(key,String(value))},
    removeItem(key){items.delete(key)},
    key(index){return [...items.keys()][index]??null},
    get length(){return items.size},
  }
}

test('ElevenLabs 固定 HTTPS 路径与密钥头：默认 Flash，人物 Voice ID 可覆盖；请求不携带兼容凭证', async () => {
  const {synthesizeConfiguredSpeech}=await import('../src/speechProtocol.mjs')
  const settings={provider:'elevenlabs',vendor:'legacy',model:'legacy-model',path:'https://outside.invalid/',elevenLabs:{voiceId:'default-voice',path:'https://outside.invalid/'}}
  const storage=fakeStorage({'ai-home.media.audio':JSON.stringify(settings),'ai-home.speech.elevenlabs-key':'official-fixture-key'})
  const requests=[]
  const fetchImpl=async(url,init)=>{
    requests.push({url,init,body:JSON.parse(init.body)})
    return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'audio/mpeg'}})
  }
  const controller=new AbortController()
  const result=await synthesizeConfiguredSpeech({vendors:[{...vendor,id:'legacy'}],storage,text:'（微笑）你好！',signal:controller.signal,fetchImpl})
  assert.equal(requests[0].url,'https://api.elevenlabs.io/v1/text-to-speech/default-voice')
  assert.deepEqual(requests[0].body,{text:'你好！',model_id:'eleven_flash_v2_5'})
  assert.equal(requests[0].init.method,'POST')
  assert.equal(requests[0].init.redirect,'error')
  // P2-6c 管线超时：请求拿到的是与调用方联动的 signal（非同一
  // 对象），调用方 abort 必须传到请求，超时也会 abort 它。
  assert.ok(requests[0].init.signal instanceof AbortSignal)
  assert.equal(requests[0].init.signal.aborted,false)
  assert.equal(requests[0].init.headers.Authorization,undefined)
  assert.equal(requests[0].init.headers['xi-api-key'],'official-fixture-key')
  assert.equal(result.audio.type,'audio/mpeg')
  assert.equal(result.vendorId,'elevenlabs')
  assert.equal(result.text,'你好！')
  const advanced={...settings,elevenLabs:{...settings.elevenLabs,model:'eleven_multilingual_v2'}}
  const next=await synthesizeConfiguredSpeech({storage,settings:advanced,text:'你好',voiceId:'assistant-voice',fetchImpl})
  assert.equal(requests[1].url,'https://api.elevenlabs.io/v1/text-to-speech/assistant-voice')
  assert.equal(next.model,'eleven_multilingual_v2')
  await assert.rejects(synthesizeConfiguredSpeech({storage,text:'你好',voiceId:'https://outside.invalid/steal',fetchImpl}),/Voice ID/)
  await assert.rejects(synthesizeConfiguredSpeech({storage,text:'你好',elevenLabsApiKey:'',fetchImpl}),/ElevenLabs API Key/)
  await assert.rejects(synthesizeConfiguredSpeech({storage,text:'…✧',fetchImpl}),/没有可朗读/)
  assert.equal(requests.length,2,'无效配置不可访问供应商')
})

test('兼容旧版硅基流动配置与专属音色，ElevenLabs 密钥不进入任何兼容接口', async()=>{
  const {synthesizeConfiguredSpeech,readSpeechSettings,saveSpeechSettings,readElevenLabsKey}=await import('../src/speechProtocol.mjs')
  const legacy={vendor:'siliconflow',model:'fixture-tts',voice:'old-voice',path:'/v1/audio/speech'}
  const storage=fakeStorage({'ai-home.media.audio':JSON.stringify(legacy),'ai-home.speech.elevenlabs-key':'never-send-to-siliconflow'})
  const legacyVendor={id:'siliconflow',name:'硅基流动',endpoint:'https://api.siliconflow.cn/v1',keys:[{id:'key',value:'siliconflow-fixture',enabled:true}]}
  const base=readSpeechSettings(storage)
  assert.equal(base.provider,'compatible')
  const requests=[]
  const fetchImpl=async(url,init)=>{
    requests.push({url,headers:init.headers,body:JSON.parse(init.body)})
    return new Response('tts',{headers:{'content-type':'audio/mpeg'}})
  }
  const result=await synthesizeConfiguredSpeech({vendors:[legacyVendor],storage,text:'*抬头*晚上好',fetchImpl})
  await synthesizeConfiguredSpeech({vendors:[legacyVendor],storage,text:'明天见',voiceId:'custom:model/voice',fetchImpl})
  assert.equal(result.vendor,'硅基流动')
  assert.equal(requests[0].url,'https://api.siliconflow.cn/v1/audio/speech')
  assert.deepEqual(requests[0].body,{model:'fixture-tts',input:'晚上好',voice:'old-voice'})
  assert.equal(requests[1].body.voice,'custom:model/voice')
  assert.equal(requests[0].headers.Authorization,'Bearer siliconflow-fixture')
  assert.equal(requests[0].headers['xi-api-key'],undefined)
  saveSpeechSettings({...base,provider:'elevenlabs',elevenLabs:{voiceId:'vo',model:'eleven_flash_v2_5'}},{elevenLabsApiKey:'secret-local',storage})
  assert.equal(readSpeechSettings(storage).vendor,'siliconflow')
  assert.equal(readElevenLabsKey(storage),'secret-local')
  assert.ok(!storage.getItem('ai-home.media.audio').includes('secret-local'))
})

test('官方密钥不进入整体备份或从备份覆盖', async()=>{
  const {collectBackupLocal,localKeysForRestore}=await import('../src/backups.mjs')
  const key='ai-home.speech.elevenlabs-key'
  const settings='ai-home.media.audio'
  const storage=fakeStorage({[key]:'local-secret',[settings]:'{"provider":"elevenlabs"}'})
  const exported=collectBackupLocal(storage,'full')
  assert.deepEqual(Object.keys(exported),[],'语音设置与密钥都不进瘦包')
  assert.deepEqual(Object.keys(localKeysForRestore({app:'qijian',kind:'full',data:{local:{...exported,[key]:'untrusted-key',[settings]:'{"provider":"elevenlabs"}'}}},'full')),[settings],'旧包恢复设置照常、密钥键被滤')
})

test('已保存音色按语音供应商隔离，包含当前手填的默认音色',async()=>{
  const {availableSpeechVoices,readSpeechSettings,saveSpeechSettings}=await import('../src/speechProtocol.mjs')
  const storage=fakeStorage()
  const settings=saveSpeechSettings({provider:'compatible',vendor:'sf',voice:'my-voice',model:'keep-model',voicePresets:[
    {scope:'compatible:sf',voiceId:'cn-1',name:'中文'},
    {scope:'compatible:sf',voiceId:'cn-1',name:'重复预设'},
    {scope:'elevenlabs',voiceId:'other',name:'其他供应商'},
  ]},{storage})
  assert.equal(readSpeechSettings(storage).model,'keep-model')
  assert.deepEqual(availableSpeechVoices(settings).map(p=>p.voiceId),['my-voice','cn-1'])
  assert.deepEqual(availableSpeechVoices({...settings,provider:'elevenlabs',elevenLabs:{voiceId:'other',model:'eleven_flash_v2_5'}}).map(p=>p.voiceId),['other'])
})

test('语音配置按助手隔离：回退旧配置，复用供应商密钥，独立接口保存音色和语速',async()=>{
  const {readAssistantSpeechSettings,saveAssistantSpeechSettings,readAssistantSpeechKey,setAssistantSpeechVoice,synthesizeConfiguredSpeech}=await import('../src/speechProtocol.mjs')
  const storage=fakeStorage({
    'ai-home.media.audio':JSON.stringify({provider:'elevenlabs',elevenLabs:{voiceId:'legacy-default'}}),
    'ai-home.speech.elevenlabs-key':'old-eleven',
    'ai-home.assistant.voice-id.B':'legacy-override',
  })
  const requests=[]
  const synth=(assistantId,text,init={})=>synthesizeConfiguredSpeech({assistantId,text,storage,vendors:[{...vendor,id:'reuse',name:'已有供应商'}],fetchImpl:async(url,options)=>{
    requests.push({url,headers:options.headers,body:JSON.parse(options.body),redirect:options.redirect})
    return new Response(new Uint8Array([1,2]),{headers:{'content-type':'audio/mpeg'}})
  },...init})
  await synth('B','（动作）好')
  const configA=saveAssistantSpeechSettings('A',{provider:'compatible',source:'independent',endpoint:'https://a.example/compatible/media',model:'tts-a',voice:'voice-a',speed:1.35,filterDirections:false},{storage,apiKey:'api-a'})
  await synth('A','[拍手] *动作* 好')
  const configB=saveAssistantSpeechSettings('B',{provider:'compatible',source:'vendor',vendor:'reuse',model:'tts-b',voice:'voice-b',speed:.85,filterDirections:true},{storage})
  await synth('B','[拍手] *动作* 好')
  setAssistantSpeechVoice('A','voice-a-new',storage)
  await synth('A','好')
  assert.deepEqual(requests.map(r=>r.url),['https://api.elevenlabs.io/v1/text-to-speech/legacy-override','https://a.example/compatible/media/audio/speech','https://example.com/v1/audio/speech','https://a.example/compatible/media/audio/speech'])
  assert.equal(requests[0].headers['xi-api-key'],'old-eleven')
  assert.deepEqual(requests[1].body,{model:'tts-a',input:'[拍手] *动作* 好',voice:'voice-a',speed:1.35})
  assert.equal(requests[1].headers.Authorization,'Bearer api-a')
  assert.deepEqual(requests[2].body,{model:'tts-b',input:'好',voice:'voice-b',speed:.85})
  assert.equal(requests[2].headers.Authorization,'Bearer secret')
  assert.equal(requests[3].body.voice,'voice-a-new')
  assert.ok(requests.every(r=>r.redirect==='error'))
  assert.equal(readAssistantSpeechSettings('C',storage).scoped,false)
  assert.equal(readAssistantSpeechKey('A',{...configA,endpoint:'https://changed.example/v1'},storage),'')
  assert.equal(readAssistantSpeechKey('A',{...configA,provider:'elevenlabs'},storage),'')
  assert.equal(readAssistantSpeechKey('B',configB,storage),'')
  assert.equal(JSON.parse(storage.getItem('ai-home.media.audio.A')).profileVoiceId,'voice-a-new')
  assert.ok(!storage.getItem('ai-home.media.audio.A').includes('api-a'))
  const {collectBackupLocal,localKeysForRestore}=await import('../src/backups.mjs')
  assert.ok(!JSON.stringify(collectBackupLocal(storage,'full')).includes('api-a'))
  assert.deepEqual(localKeysForRestore({app:'qijian',kind:'full',data:{local:{'ai-home.speech.local-key.A':'fixture','ai-home.image.local-key.A':'fixture','ai-home.image.local-key':'fixture'}}},'full'),{})
})

test('ElevenLabs 语速按协议嵌套并约束范围，试听失败不提交旧配置',async()=>{
  const {synthesizeConfiguredSpeech,readAssistantSpeechSettings}=await import('../src/speechProtocol.mjs')
  let req
  const storage=fakeStorage()
  const opts={assistantId:'A',storage,text:'[轻声] 【微笑】 [（动作）] 你好。',settings:{provider:'elevenlabs',source:'independent',endpoint:'https://gateway.example/v1',elevenLabs:{voiceId:'a'},speed:1.5},apiKey:'key-a'}
  await assert.rejects(synthesizeConfiguredSpeech({...opts,fetchImpl:async(url,init)=>{
    req={url,...init}
    return new Response(null,{status:401})
  }}),/鉴权失败/)
  assert.equal(req.url,'https://gateway.example/v1/text-to-speech/a')
  assert.deepEqual(JSON.parse(req.body),{text:'你好。',model_id:'eleven_flash_v2_5',voice_settings:{speed:1.2}})
  assert.equal(readAssistantSpeechSettings('A',storage).scoped,false)
  await assert.rejects(synthesizeConfiguredSpeech({...opts,settings:{...opts.settings,endpoint:'https://attacker@host.invalid'},fetchImpl:()=>{throw Error('must not send')}}),/Base URL/)
})

test('v3/v4 实际请求保留歌唱标签，普通动作与旧模型标签仍清除',async()=>{
  const {synthesizeConfiguredSpeech}=await import('../src/speechProtocol.mjs')
  const requests=[]
  const fetchImpl=async(_url,options)=>{
    requests.push(JSON.parse(options.body))
    return new Response('audio',{headers:{'content-type':'audio/mpeg'}})
  }
  for(const model of ['eleven_v3','eleven_v4','eleven_flash_v2_5']){
    const options={settings:{provider:'elevenlabs',elevenLabs:{model,voiceId:'fixture-voice'}},apiKey:'fixture',fetchImpl}
    await synthesizeConfiguredSpeech({...options,text:'[singing quickly] 今夜（[singing] 动作）[ordinary action] [singing] 有星光'})
    assert.equal(requests.at(-1).text,model==='eleven_flash_v2_5'?'今夜 有星光':'[singing quickly] 今夜 [singing] 有星光')
    await assert.rejects(synthesizeConfiguredSpeech({...options,text:'[singing]'}),/没有可朗读/)
  }
  assert.equal(requests.length,3)
})
