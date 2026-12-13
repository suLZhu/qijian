// A window's authored copy is decorative, not conversation context or memory.
export const HOME_PHRASE_REFRESH_DAYS = [1, 3, 7, 14, 30]
export const HOME_PHRASE_ROTATION_MS = 2 * 3_600_000
// Claim lease only needs to outlive one 35s request; a crashed attempt must
// not lock phrases for hours. A failed attempt retries after a short backoff.
export const HOME_PHRASE_RETRY_MS = 2 * 60_000
export const HOME_PHRASE_FAILURE_RETRY_MS = 15 * 60_000
const DAY = 86_400_000

export function parseHomePhrases(raw) {
  let values=raw
  // Some providers return content as parts; join their text first.
  if(Array.isArray(values)&&values.some(value=>value&&typeof value==='object'&&typeof value.text==='string'&&typeof value.type==='string'))
    values=values.map(value=>typeof value==='string'?value:value?.text||'').join('')
  if(typeof values==='string'){
    const text=values.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')
    try{values=JSON.parse(text)}catch{
      // Reasoning wrappers / trailing prose: salvage the embedded JSON.
      const start=Math.min(...['{','['].map(ch=>{const i=text.indexOf(ch);return i<0?Infinity:i}))
      const end=Math.max(text.lastIndexOf('}'),text.lastIndexOf(']'))
      if(Number.isFinite(start)&&end>start){try{values=JSON.parse(text.slice(start,end+1))}catch{values=null}}
      if(typeof values==='string'){
        // Numbered / bulleted lines are a common non-JSON answer shape.
        values=text.split(/\r?\n/).map(line=>line.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/,'').trim()).filter(Boolean)
      }
    }
  }
  if(values&&!Array.isArray(values))values=values.phrases
  if(!Array.isArray(values))return []
  // Salvage a usable batch: drop blanks, overlong lines and duplicates
  // instead of rejecting everything and leaving the old phrases stuck.
  const phrases=[]
  for(const value of values){
    const rawText=typeof value==='string'?value:typeof value?.text==='string'?value.text:''
    const phrase=rawText.replace(/[\s\p{Cc}]+/gu,' ').trim()
    if(phrase&&[...phrase].length<=42&&!phrases.includes(phrase))phrases.push(phrase)
    if(phrases.length===12)break
  }
  return phrases.length>=6?phrases:[]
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
