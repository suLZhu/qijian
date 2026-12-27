// 订阅层 usage 汇总：没拿到任何 usage 字段时不发全 0 帧冒充
// 真零（修40）——finalize 返回 null，调用方不写 usage 帧/字段，
// 账本记未知条数。拿到部分字段也只带拿到的，不补 0。
export function createSubscriptionUsage() {
  return { seen: false }
}
export function mergeSubscriptionUsage(usage, value) {
  if (!value || typeof value !== 'object') return
  const num = v => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v))
  const prompt = num(value.prompt_tokens ?? value.input_tokens)
  const completion = num(value.completion_tokens ?? value.output_tokens)
  const cached = num(value.cached_tokens ?? value.cache_read_input_tokens)
  const creation = num(value.cache_creation_input_tokens)
  const read = num(value.cache_read_input_tokens)
  if (prompt === null && completion === null && cached === null && creation === null && read === null) return
  usage.seen = true
  if (prompt !== null) usage.prompt_tokens = prompt
  if (completion !== null) usage.completion_tokens = completion
  if (cached !== null) {
    usage.prompt_tokens_details = { cached_tokens: cached }
    if (read !== null) usage.cache_read_input_tokens = read
  }
  if (creation !== null) usage.cache_creation_input_tokens = creation
  const total = num(value.total_tokens)
  if (total !== null) usage.total_tokens = total
  else if (usage.prompt_tokens !== undefined && usage.completion_tokens !== undefined)
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
}
export function finalizeSubscriptionUsage(usage) {
  if (!usage?.seen) return null
  const { seen, ...rest } = usage
  return rest
}
