// Pronunciation settings belong to the assistant, not the in-chat character card.
import { assertNoLeftoverRestoreJournal } from './restoreWriteGate.mjs'
function voiceKey(person) {
  return 'ai-home.assistant.voice-id.' + encodeURIComponent(person)
}

export function readAssistantVoiceId(person, storage) {
  if (!person) return ''
  try { return ((storage ?? globalThis.localStorage).getItem(voiceKey(person)) ?? '').trim() }
  catch { return '' }
}

export function writeAssistantVoiceId(person, value, storage) {
  if (!person) return
  const store = storage ?? globalThis.localStorage
  assertNoLeftoverRestoreJournal(store,'助手音色保存')
  const id = value.trim()
  if (id) store.setItem(voiceKey(person), id)
  else store.removeItem(voiceKey(person))
}
