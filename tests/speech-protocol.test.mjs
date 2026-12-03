import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generatedVoiceFile, synthesizeSpeech} from '../src/speechProtocol.mjs'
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
  await synthesizeSpeech({vendor,config,text:input,fetchImpl:async(_url,options)=>{
    sent=JSON.parse(options.body).input
    return new Response('binary',{headers:{'content-type':'audio/mpeg'}})
  }})
  assert.equal(sent,cleanSpeechText(input))
  await assert.rejects(synthesizeSpeech({vendor,config,text:'*笑* （挥手） 👨‍👩‍👧‍👦 ☆ …',fetchImpl:()=>{throw Error('must not call provider')}}),/没有可朗读/)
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
  assert.equal(requests[0].init.signal,controller.signal)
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
  assert.deepEqual(Object.keys(exported),[settings])
  assert.deepEqual(Object.keys(localKeysForRestore({app:'qijian',kind:'full',data:{local:{...exported,[key]:'untrusted-key'}}},'full')),[settings])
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
