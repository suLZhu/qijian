import test from 'node:test'
import assert from 'node:assert/strict'
import { conversationTextWithVoice } from '../src/assistantVoiceDelivery.mjs'
import { missingVoiceContext, readVoiceRecognitionFailure, resolveUserVoiceTranscript, voiceRecognitionNotice } from '../src/voiceRecognitionFallback.mjs'

const audio=(details={})=>({type:'audio/wav',assetId:'audio-proof',...details})
const user=(attachment)=>({role:'user',content:'',attachments:[attachment]})

test('未配置时不调用识别服务，模型能看到明确的降级状态，录音正文仍为空',async()=>{
  const result=await resolveUserVoiceTranscript({canRecognize:false,recognize:()=>assert.fail('unexpected audio upload')})
  assert.deepEqual(result,{transcript:'',failure:'unconfigured'})
  const row=user(audio({voiceRecognitionFailure:result.failure}))
  assert.equal(row.content,'')
  assert.match(conversationTextWithVoice(row),/^\[用户发送了一条语音消息，但当前未配置可用的听觉识别能力，无法获取语音内容。请说明没有听清，不要猜测内容。\]$/)
  assert.equal(voiceRecognitionNotice(result.failure),'未配置听觉，助手无法识别内容')
})
test('空转写与识别失败分别降级，保留用户已有的有效转写且不重复发送提示',async()=>{
  for(const [recognize,failure,expected] of [
    [async()=> '   ','empty',/没有返回有效转写/],
    [async()=>{throw Object.assign(Error('empty'),{code:'HEARING_EMPTY_TRANSCRIPT'})},'empty',/没有返回有效转写/],
    [async()=>{throw Error('网络失败')},'failed',/听觉识别失败/],
  ]){
    const result=await resolveUserVoiceTranscript({canRecognize:true,recognize})
    assert.deepEqual(result,{transcript:'',failure})
    assert.match(conversationTextWithVoice(user(audio({voiceRecognitionFailure:result.failure}))),expected)
  }
  const supplied=await resolveUserVoiceTranscript({supplied:'  手工转写  ',canRecognize:false,recognize:()=>assert.fail()})
  const generated=await resolveUserVoiceTranscript({canRecognize:true,recognize:async()=> '  模型转写  '})
  for(const result of [supplied,generated]) {
    const row=user(audio({voiceRecognitionFailure:'failed',voiceTranscript:result.transcript}))
    assert.equal(conversationTextWithVoice(row),result.transcript)
    assert.equal(missingVoiceContext(row.attachments),'')
  }
})
test('旧录音在后续上下文同样有兜底；助手、纯文本和其他附件不被误标',()=>{
  assert.match(conversationTextWithVoice(user(audio())),/没有可用的语音转写/)
  assert.equal(conversationTextWithVoice({...user(audio()),role:'assistant'}),'')
  assert.match(conversationTextWithVoice({...user(audio()),content:'原正文仍保留'}),/^原正文仍保留\n\[用户发送了一条语音消息/);
  assert.equal(conversationTextWithVoice({...user(audio({voiceTranscript:'已转写'})),content:'原正文仍保留'}),'原正文仍保留')
  assert.match(missingVoiceContext([audio({voiceTranscript:{text:'无效元数据'}})]),/没有可用的语音转写/)
  assert.equal(readVoiceRecognitionFailure({type:'image/png',voiceRecognitionFailure:'failed'}),undefined)
  assert.equal(readVoiceRecognitionFailure(audio({voiceRecognitionFailure:'spoof'})),undefined)
  assert.equal(missingVoiceContext([{type:'text/plain'}]),'')
})
