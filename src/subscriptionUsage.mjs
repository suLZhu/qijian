export function createSubscriptionUsage(){return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_tokens_details: { cached_tokens: 0 }, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }}
export function mergeSubscriptionUsage(usage,value){
  if (!value) return
  if (value.prompt_tokens != null) usage.prompt_tokens = Number(value.prompt_tokens) || 0
  if (value.completion_tokens != null) usage.completion_tokens = Number(value.completion_tokens) || 0
  if (value.cached_tokens != null) usage.prompt_tokens_details.cached_tokens = Number(value.cached_tokens) || 0
  if (value.cache_creation_input_tokens != null) usage.cache_creation_input_tokens = Number(value.cache_creation_input_tokens) || 0
  if (value.cache_read_input_tokens != null) {
    usage.cache_read_input_tokens = Number(value.cache_read_input_tokens) || 0
    usage.prompt_tokens_details.cached_tokens = usage.cache_read_input_tokens
  }
  usage.total_tokens = value.total_tokens != null ? (Number(value.total_tokens) || 0) : usage.prompt_tokens + usage.completion_tokens
}
