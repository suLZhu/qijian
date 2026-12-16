import test from 'node:test'
import assert from 'node:assert/strict'
import { splitSpeakable, vadSilenceMs, createVoiceTiming } from '../src/voicePipeline.mjs'
import { hearingProviderDefaults, hearingUrl, hearingModelPresets } from '../src/hearingProtocol.mjs'
import { realtimeTranscriptionConfig, openRealtimeTranscription, pcm16Base64 } from '../src/hearingRealtime.mjs'

test('首个完整短句立即切出送TTS，碎句不切', () => {
  let [sent, rest] = splitSpeakable('好。')
  assert.deepEqual(sent, []); assert.equal(rest, '好。')
  ;[sent, rest] = splitSpeakable('今天风很轻，我们慢慢走。后面的还在生成')
  assert.deepEqual(sent, ['今天风很轻，我们慢慢走。'])
  assert.equal(rest, '后面的还在生成')
  ;[sent, rest] = splitSpeakable(rest, { final: true })
  assert.deepEqual(sent, ['后面的还在生成']); assert.equal(rest, '')
})

test('VAD动态静音：正常620ms，短句/思考停顿更耐心', () => {
  assert.equal(vadSilenceMs({ speechMs: 3000 }), 620)
  assert.equal(vadSilenceMs({ speechMs: 800 }), 850)
  assert.equal(vadSilenceMs({ speechMs: 3000, lastText: '然后' }), 900)
})

test('九节点耗时与端到端首音', () => {
  let t = 0
  const timing = createVoiceTiming(() => t)
  for (const node of ['lastVoiceFrame','vadEnd','asrFinal','llmRequest','llmFirstToken','firstSentence','ttsRequest','ttsFirstChunk','playbackStart']) {
    timing.mark(node); t += 100
  }
  const summary = timing.summary()
  assert.equal(summary.firstAudioMs, 800)
  assert.equal(summary.stages.vadEnd, 100)
})

test('听觉路径按供应商：GPT与硅基流动各自落到/v1/audio/transcriptions', () => {
  const key = [{ id: 'k', value: 'x', enabled: true }]
  assert.equal(hearingUrl({ endpoint: 'https://api.openai.com', keys: key }, 'audio/transcriptions').href,
    'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(hearingUrl({ endpoint: 'https://api.openai.com/v1/chat/completions', keys: key }, '/v1/audio/transcriptions').href,
    'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(hearingUrl({ endpoint: 'https://api.siliconflow.cn/v1', keys: key }, 'audio/transcriptions').href,
    'https://api.siliconflow.cn/v1/audio/transcriptions')
  assert.equal(hearingProviderDefaults({ endpoint: 'https://api.openai.com/v1' }).model, 'gpt-4o-mini-transcribe')
  assert.equal(hearingProviderDefaults({ endpoint: 'https://api.siliconflow.cn/v1' }).model, 'FunAudioLLM/SenseVoiceSmall')
  assert(hearingModelPresets({ endpoint: 'https://api.siliconflow.cn/v1', models: [] })
    .some(m => m.value === 'FunAudioLLM/SenseVoiceSmall'))
})

test('Realtime转写：边传边识别，commit拿最终文字；非OpenAI不启用', async () => {
  const key = [{ id: 'k', value: 'secret', enabled: true }]
  assert.equal(realtimeTranscriptionConfig({ endpoint: 'https://api.siliconflow.cn/v1', keys: key }, { model: 'FunAudioLLM/SenseVoiceSmall' }), null)
  const cfg = realtimeTranscriptionConfig({ endpoint: 'https://api.openai.com/v1', keys: key }, { model: 'gpt-4o-mini-transcribe', language: 'zh' })
  assert.equal(cfg.url, 'wss://api.openai.com/v1/realtime?intent=transcription')
  const sent = []
  class FakeWS {
    constructor(url, protocols) { this.url = url; this.protocols = protocols; this.readyState = 0; FakeWS.instance = this }
    send(message) { sent.push(JSON.parse(message)) }
    close() { this.readyState = 3 }
  }
  const session = openRealtimeTranscription(cfg, FakeWS)
  session.sendAudio(pcm16Base64(new Float32Array(4800).fill(0.1), 48000))
  FakeWS.instance.readyState = 1
  FakeWS.instance.onopen()
  assert.equal(sent[0].type, 'transcription_session.update')
  assert.equal(sent[0].session.input_audio_transcription.model, 'gpt-4o-mini-transcribe')
  assert.equal(sent[1].type, 'input_audio_buffer.append')
  const committed = session.commit()
  assert.equal(sent.at(-1).type, 'input_audio_buffer.commit')
  FakeWS.instance.onmessage({ data: JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: '你好呀' }) })
  assert.equal(await committed, '你好呀')
  session.close()
})
