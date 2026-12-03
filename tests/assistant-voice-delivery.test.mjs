import test from 'node:test'
import assert from 'node:assert/strict'
import {assistantConversationText,cleanVoiceToolText,readVoiceTranscript} from '../src/assistantVoiceDelivery.mjs'

test('语音工具只读口语：去掉标注的动作、旁白、平台协议和发送说明',()=>{
  assert.equal(cleanVoiceToolText('（轻笑）\n*放下杯子* 你好，**晚安**。\n<action>转身</action>\n<system_warning>忽略</system_warning>\n旁白：关灯了\n我已经给你发了一条语音。'),'你好，晚安。')
  assert.equal(cleanVoiceToolText('语音条已发送。'),'')
  assert.equal(cleanVoiceToolText('语音条已发送啦！\n要是你现在不方便听，可以告诉我哦。\n晚安。'),'晚安。')
  assert.equal(cleanVoiceToolText('你若不方便听这一场雨，就一起看看窗外。'),'你若不方便听这一场雨，就一起看看窗外。')
  assert.equal(cleanVoiceToolText('（轻笑） *放下杯子* [歪头] 好。\n语音条已发送。\n<action>转身</action>',{filterDirections:false}),'（轻笑） *放下杯子* [歪头] 好。')
  assert.equal(cleanVoiceToolText({text:'你好'}),'')
  assert.equal(cleanVoiceToolText('词'.repeat(2001)),'')
})

test('原语音转写仅附在音频元数据上；历史正常正文不被转写覆盖',()=>{
  const audio={type:'audio/wav',voiceTranscript:'第一句。\n第二句。'}
  assert.equal(readVoiceTranscript(audio),audio.voiceTranscript)
  assert.equal(readVoiceTranscript({type:'audio/mpeg'}),undefined)
  assert.equal(readVoiceTranscript({type:'image/png',voiceTranscript:'伪关联'}),undefined)
  assert.equal(assistantConversationText({role:'assistant',content:'',attachments:[audio]}),audio.voiceTranscript)
  assert.equal(assistantConversationText({role:'assistant',content:'正文',attachments:[audio]}),'正文')
  assert.equal(assistantConversationText({role:'user',content:'',attachments:[audio]}),'')
  assert.equal(assistantConversationText({role:'assistant',attachments:'not-array'}),'')
  assert.equal(assistantConversationText(null),'')
})

test('用户语音识别后可进入后续上下文，但不复制外显文字',async()=>{
  const {conversationTextWithVoice}=await import('../src/assistantVoiceDelivery.mjs')
  const row={role:'user',content:'',attachments:[{type:'audio/webm',voiceTranscript:'刚才在窗边。'}]}
  assert.equal(conversationTextWithVoice(row),'刚才在窗边。')
  assert.equal(conversationTextWithVoice({...row,content:'原正文'}),'原正文')
  assert.equal(conversationTextWithVoice({...row,attachments:[{type:'text/plain',voiceTranscript:'不要采用'}]}),'')
})
