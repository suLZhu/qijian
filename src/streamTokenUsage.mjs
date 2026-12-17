// OpenAI-compatible SSE usage fields are cumulative snapshots for one HTTP
// call. Missing fields in a partial chunk must not reset earlier counts.
function count(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined
}

function pick(...values) {
  for (const value of values) {
    const n = count(value)
    if (n !== undefined) return n
  }
}

export function mergeStreamUsageSnapshot(round, usage) {
  if (!usage || typeof usage !== 'object') return false
  const patch = {
    promptTokens: pick(usage.prompt_tokens, usage.input_tokens),
    completionTokens: pick(usage.completion_tokens, usage.output_tokens),
    cachedTokens: pick(usage.prompt_tokens_details?.cached_tokens, usage.input_tokens_details?.cached_tokens, usage.prompt_tokens_cached, usage.cached_tokens, usage.prompt_cache_hit_tokens, usage.cache_hit_tokens, usage.prompt_cache_hit, usage.cached_input_tokens),
    cacheReadTokens: pick(usage.prompt_tokens_details?.cache_read_input_tokens, usage.input_tokens_details?.cache_read_input_tokens, usage.cache_read_input_tokens, usage.cache_read_tokens, usage.cache_read),
    reasoningTokens: pick(usage.completion_tokens_details?.reasoning_tokens, usage.output_tokens_details?.reasoning_tokens, usage.reasoning_tokens, usage.thinking_tokens, usage.completion_tokens_details?.thinking_tokens),
  }
  let seen = false
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    seen = true
    round[key] = value
  }
  return seen
}

export function summarizeUsageRounds(rounds) {
  const totals = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheReadTokens: 0, reasoningTokens: 0 }
  for (const round of rounds) {
    const input = round.promptTokens || 0
    const cacheRead = round.cacheReadTokens || 0
    totals.promptTokens += input
    totals.completionTokens += round.completionTokens || 0
    // Both names represent cache hits in the app, not additional input.
    // Resolve each round before adding; providers can use different names.
    totals.cachedTokens += Math.min(input, Math.max(round.cachedTokens || 0, cacheRead))
    totals.cacheReadTokens += Math.min(input, cacheRead)
    totals.reasoningTokens += round.reasoningTokens || 0
  }
  return totals
}
