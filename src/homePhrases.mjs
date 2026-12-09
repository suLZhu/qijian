// A window's authored copy is decorative, not conversation context or memory.
export const HOME_PHRASE_REFRESH_DAYS = [1, 3, 7, 14, 30]
export const HOME_PHRASE_ROTATION_MS = 2 * 3_600_000
export const HOME_PHRASE_RETRY_MS = 6 * 3_600_000
const DAY = 86_400_000

export function parseHomePhrases(raw) {
  let values=raw
  if(typeof raw==='string'){
    try{values=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''))}catch{return []}
  }
  if(values&&!Array.isArray(values))values=values.phrases
  if(!Array.isArray(values)||values.length<6||values.length>12)return []
  if(values.some(value=>typeof value!=='string'))return []
  const phrases=values.map(value=>value.replace(/[\s\p{Cc}]+/gu,' ').trim())
  if(phrases.some(value=>!value||[...value].length>42)||new Set(phrases).size!==phrases.length)return []
  return phrases
}

export function normalizeHomePhrases(raw) {
  const stamp=value=>Number.isSafeInteger(value)&&value>=0?value:0
  const phrases=parseHomePhrases(raw?.phrases)
  return {
    enabled:raw?.enabled===true,
    refreshDays:HOME_PHRASE_REFRESH_DAYS.includes(raw?.refreshDays)?raw.refreshDays:7,
    phrases,authoredAt:phrases.length?stamp(raw?.authoredAt):0,retryAt:stamp(raw?.retryAt),
  }
}

export function nextHomePhraseRefresh(deck) {
  if(!deck?.enabled)return Infinity
  return Math.max(deck.retryAt,deck.authoredAt?deck.authoredAt+deck.refreshDays*DAY:0)
}

export function currentHomePhrase(deck,assistantId,now) {
  if(!deck?.enabled||!deck.phrases.length||!deck.authoredAt)return ''
  // Stable shuffle across reopen; a new sentence at each slot, without immediate repeats.
  const order=deck.phrases.slice()
  let seed=2166136261
  for(const char of assistantId+':'+deck.authoredAt)seed=Math.imul(seed^char.charCodeAt(0),16777619)
  for(let end=order.length-1;end>0;end--){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    const other=seed%(end+1)
    ;[order[end],order[other]]=[order[other],order[end]]
  }
  const slot=Math.floor(Math.max(0,now-deck.authoredAt)/HOME_PHRASE_ROTATION_MS)
  return order[slot%order.length]
}
