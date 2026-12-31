import {centralSet} from './centralWriteGate.mjs'
// Voice-call pipeline helpers: sentence splitting, dynamic VAD, timing log.
// Pure logic, unit-tested; VoiceCall/App wire it to real devices and models.

export const VOICE_TIMING_KEY = 'ai-home.voice-call-timing'
export const TIMING_NODES = [
  'lastVoiceFrame', 'vadEnd', 'asrFinal', 'llmRequest', 'llmFirstToken',
  'firstSentence', 'ttsRequest', 'ttsFirstChunk', 'playbackStart',
]
export const TIMING_LABELS = {
  lastVoiceFrame: '最后有效语音帧', vadEnd: 'VAD判定结束', asrFinal: 'ASR最终结果',
  llmRequest: 'LLM请求发出', llmFirstToken: 'LLM首token', firstSentence: '首个可朗读短句',
  ttsRequest: 'TTS请求发出', ttsFirstChunk: 'TTS首音频块', playbackStart: '播放开始',
}

export function createVoiceTiming(now = () => performance.now()) {
  const marks = {}
  return {
    mark(node) { if (TIMING_NODES.includes(node) && marks[node] === undefined) marks[node] = now() },
    marks,
    summary() {
      const stages = {}
      for (let i = 1; i < TIMING_NODES.length; i++) {
        const a = marks[TIMING_NODES[i - 1]], b = marks[TIMING_NODES[i]]
        if (a !== undefined && b !== undefined) stages[TIMING_NODES[i]] = Math.round(b - a)
      }
      const firstAudioMs = marks.lastVoiceFrame !== undefined && marks.playbackStart !== undefined
        ? Math.round(marks.playbackStart - marks.lastVoiceFrame) : null
      return { stages, firstAudioMs, marks: { ...marks } }
    },
  }
}

export function saveVoiceTiming(storage, summary) {
  try {
    const rows = JSON.parse(storage.getItem(VOICE_TIMING_KEY) || '[]')
    const list = Array.isArray(rows) ? rows : []
    list.push({ at: new Date().toISOString(), ...summary })
    centralSet(storage,VOICE_TIMING_KEY, JSON.stringify(list.slice(-20)))
  } catch { /* timing log must never break a call */ }
}
export function readVoiceTimings(storage) {
  try { const rows = JSON.parse(storage.getItem(VOICE_TIMING_KEY) || '[]'); return Array.isArray(rows) ? rows : [] }
  catch { return [] }
}

// Split streamed reply text into speakable sentences. Returns [sentences, rest].
// A sentence needs terminal punctuation and a minimum length so TTS does not
// get mechanical fragments; very long runs without punctuation are cut at a
// comma once they are long enough to be worth speaking.
export function splitSpeakable(buffer, { final = false, minChars = 6, maxChars = 60 } = {}) {
  const sentences = []
  let rest = String(buffer || '')
  for (;;) {
    const match = rest.match(/^[\s\S]*?[。！？!?…；;\n]/)
    if (match && match[0].trim().length >= minChars) {
      sentences.push(match[0].trim()); rest = rest.slice(match[0].length); continue
    }
    if (rest.trim().length >= maxChars) {
      const cut = Math.max(rest.lastIndexOf('，', maxChars), rest.lastIndexOf(',', maxChars), rest.lastIndexOf('、', maxChars))
      if (cut >= minChars) { sentences.push(rest.slice(0, cut + 1).trim()); rest = rest.slice(cut + 1); continue }
    }
    break
  }
  if (final && rest.trim()) { sentences.push(rest.trim()); rest = '' }
  return [sentences, rest]
}

// Dynamic end-of-speech: short utterances and trailing filler get a little
// more patience (thinking pause), normal speech ends sooner than the old
// fixed 900ms. Returns required silence in ms.
export function vadSilenceMs({ speechMs = 0, lastText = '' } = {}) {
  if (speechMs < 1200) return 850
  if (/[，、…]$|嗯$|然后$|就是$/.test(lastText)) return 900
  return 620
}

// Adaptive voice threshold from a noise floor estimate.
export function vadThreshold(noiseFloor = 0.008) {
  return Math.max(0.018, Math.min(0.06, noiseFloor * 3.2))
}
