import {upstreamErrorBody,readHttpErrorDetail} from '../chatHttpError.mjs'
import {CODEX_CLIENT_USER_AGENT} from '../codexClientVersion.mjs'
import {STREAM_MAX_DELTA_CHARS,assertToolArgsWithinCap} from '../chatSendState.mjs'
// 订阅账号聊天协议适配：ChatGPT(Codex Responses) / Claude(Messages) / Grok(xAI Responses)。
// 前端仍按 OpenAI Chat Completions 发请求，这里做「请求转换 + 流式事件转回 Chat Completions」。
// 请求保留文本、用户图片和客户端工具调用；转换失败时显式报错。

const CLAUDE_BETAS = [
  'claude-code-20250219', 'oauth-2025-04-20', 'interleaved-thinking-2025-05-14',
  'redact-thinking-2026-02-12', 'context-management-2025-06-27',
  'prompt-caching-scope-2026-01-05', 'mid-conversation-system-2026-04-07',
  'advanced-tool-use-2025-11-20', 'effort-2025-11-24', 'extended-cache-ttl-2025-04-11',
].join(',')

export const SUBSCRIPTION_PROTOCOLS = ['codex', 'anthropic', 'grok']

export function isSubscriptionProtocol(value) {
  return SUBSCRIPTION_PROTOCOLS.includes(String(value || ''))
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part
      if (part && (part.type === 'text' || part.type === 'input_text')) return String(part.text || '')
      return ''
    }).join('')
  }
  return content == null ? '' : String(content)
}

function chatParts(raw,role,mapImage,makeText){
  if(raw==null||raw==='')return []
  if(typeof raw==='string')return [makeText(raw)]
  if(!Array.isArray(raw))throw Error('当前协议不支持这种消息内容')
  return raw.flatMap(part=>{
    if(typeof part==='string')return part?[makeText(part)]:[]
    if(part?.type==='text'||part?.type==='input_text'||(role==='assistant'&&part?.type==='output_text'))return part.text?[makeText(String(part.text))]:[]
    if(role==='user'&&part?.type==='image_url'){
      const url=typeof part.image_url==='string'?part.image_url:part.image_url?.url
      if(typeof url!=='string'||!url)throw Error('图片内容无效')
      return [mapImage(url,part.image_url?.detail)]
    }
    throw Error('当前协议不支持这种消息内容')
  })
}
export function imageDataParts(url){
  const parsed=/^data:(image\/(?:png|jpe?g|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(String(url||''))
  if(!parsed)return null
  const mime=parsed[1].toLowerCase()
  return {mimeType:mime==='image/jpg'?'image/jpeg':mime,data:parsed[2]}
}
function anthropicImage(url){
  const data=imageDataParts(url)
  if(data)return {type:'image',source:{type:'base64',media_type:data.mimeType,data:data.data}}
  if(/^https:\/\//i.test(url))return {type:'image',source:{type:'url',url}}
  throw Error('Claude 图片格式或地址不受支持')
}

function safeArgs(value) {
  if (typeof value === 'string') return value || '{}'
  try { return JSON.stringify(value || {}) } catch { return '{}' }
}

function convertTools(tools) {
  const list = Array.isArray(tools) ? tools : []
  return list.map(tool => {
    const fn = tool?.function || tool || {}
    const name = String(fn.name || '').trim()
    if (!name) return null
    return {
      name,
      description: String(fn.description || ''),
      parameters: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object', properties: {} },
    }
  }).filter(Boolean)
}

function convertToolChoice(choice, protocol) {
  if (!choice || choice === 'auto') return protocol === 'anthropic' ? { type: 'auto' } : 'auto'
  if (choice === 'required' || choice === 'any') return protocol === 'anthropic' ? { type: 'any' } : 'required'
  if (choice === 'none') return protocol === 'anthropic' ? { type: 'none' } : 'none'
  const name = choice?.function?.name || choice?.name
  if (name) return protocol === 'anthropic' ? { type: 'tool', name } : { type: 'function', name }
  return protocol === 'anthropic' ? { type: 'auto' } : 'auto'
}

/** Chat Completions messages → Anthropic Messages 请求体。 */
export function toAnthropicRequest(body = {}, {cacheSystem=true,strictTools=false,stringContent=true} = {}) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const out = []
  const systems = []
  const push = (role, content) => {
    const last = out[out.length - 1]
    if(!content?.length)return
    if (last && last.role === role) {
      const prev = Array.isArray(last.content) ? last.content : [{ type: 'text', text: String(last.content || '') }]
      const next = Array.isArray(content) ? content : [{ type: 'text', text: String(content || '') }]
      last.content = [...prev, ...next]
    } else {
      out.push({ role, content })
    }
  }
  // 只有开头连续的 system 是稳定前缀（进 system 数组并打缓存断点）；
  // 历史之后的 system 是动态尾部（时间/召回/天气），原位保留为 user 文本块。
  // 旧版全部提升到 system 前部，每轮变化的动态内容把历史缓存整段打断。
  let leadingSystem = true
  for (const message of messages) {
    const role = String(message?.role || '')
    if (role === 'system' || role === 'developer') {
      if (leadingSystem) { systems.push(textOf(message.content)); continue }
      const text = textOf(message.content)
      if (text) push('user', [{ type: 'text', text }])
      continue
    }
    leadingSystem = false
    if (role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: String(message.tool_call_id || ''), content: strictTools&&typeof message.content!=='string'?JSON.stringify(message.content??''):textOf(message.content) }])
      continue
    }
    if (role === 'assistant') {
      const content = chatParts(message.content,'assistant',null,text=>({type:'text',text}))
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        content.push({
          type: 'tool_use',
          id: String(call.id || ''),
          name: String(call.function?.name || ''),
          input: (() => { try { return JSON.parse(safeArgs(call.function?.arguments)) } catch { if(strictTools)throw Error('工具调用参数无效');return {} } })(),
        })
      }
      push('assistant', content.length ? content : '')
      continue
    }
    const content=chatParts(message.content,'user',anthropicImage,text=>({type:'text',text}))
    if(content.length)push('user',stringContent&&typeof message.content==='string'?message.content:content)
  }
  const request = {
    model: String(body.model || ''),
    max_tokens: Math.max(1, Number(body.max_tokens || body.max_completion_tokens) || 8192),
    messages: out,
    stream: true,
  }
  if (systems.length) {
    request.system = systems.map((text, index) => ({
      type: 'text',
      text,
      ...(cacheSystem&&index === systems.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
    }))
  }
  // 历史末尾再打一个断点：下一轮 system+历史整段命中，动态尾部在断点之后。
  if (cacheSystem && out.length >= 2) {
    const prev = out[out.length - 2]
    const blocks = Array.isArray(prev.content) ? prev.content : [{ type: 'text', text: String(prev.content || '') }]
    if (blocks.length) {
      blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: 'ephemeral' } }
      prev.content = blocks
    }
  }
  const tools = convertTools(body.tools)
  if (tools.length) {
    request.tools = tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }))
    request.tool_choice = convertToolChoice(body.tool_choice, 'anthropic')
  }
  if (Number.isFinite(Number(body.temperature))) request.temperature = Number(body.temperature)
  if (Number.isFinite(Number(body.top_p))) request.top_p = Number(body.top_p)
  return request
}

/** Chat Completions messages → OpenAI/xAI Responses 请求体。 */
export function toResponsesRequest(body = {}) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const instructions = []
  const input = []
  // 同 Anthropic：只有开头连续 system 进 instructions（稳定前缀）；
  // 动态尾部的 system 原位留在 input 尾部，不再污染 instructions 打断历史缓存。
  let leadingSystem = true
  for (const message of messages) {
    const role = String(message?.role || '')
    if (role === 'system' || role === 'developer') {
      if (leadingSystem) { instructions.push(textOf(message.content)); continue }
      const text = textOf(message.content)
      if (text) input.push({ role: 'system', content: [{ type: 'input_text', text }] })
      continue
    }
    leadingSystem = false
    if (role === 'tool') {
      input.push({ type: 'function_call_output', call_id: String(message.tool_call_id || ''), output: typeof message.content==='string'?message.content:JSON.stringify(message.content??'') })
      continue
    }
    if (role === 'assistant') {
      const content=chatParts(message.content,'assistant',null,text=>({type:'output_text',text}))
      if(content.length)input.push({role:'assistant',content})
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        input.push({
          type: 'function_call',
          call_id: String(call.id || ''),
          name: String(call.function?.name || ''),
          arguments: safeArgs(call.function?.arguments),
        })
      }
      continue
    }
    const content=chatParts(message.content,'user',(image_url,detail)=>({
      type:'input_image',image_url,...(['auto','low','high'].includes(detail)?{detail}:{}),
    }),text=>({type:'input_text',text}))
    if(content.length)input.push({role:'user',content})
  }
  const request = {
    model: String(body.model || ''),
    input,
    stream: true,
    store: false,
  }
  if (instructions.length) request.instructions = instructions.join('\n\n')
  if (typeof body.prompt_cache_key === 'string' && body.prompt_cache_key) request.prompt_cache_key = body.prompt_cache_key
  const tools = convertTools(body.tools)
  if (tools.length) {
    request.tools = tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters }))
    request.tool_choice = convertToolChoice(body.tool_choice, 'responses')
  }
  return request
}

function sse(payload) {
  return 'data: ' + JSON.stringify(payload) + '\n\n'
}

/** 把一个上游 SSE 字节流拆成 {event,data}；兼容只有 data: 的实现。 */
export async function* sseEvents(stream, {maxBufferChars = STREAM_MAX_DELTA_CHARS + 65536} = {}) {
  const bufferCap = Math.max(1, Number(maxBufferChars) || STREAM_MAX_DELTA_CHARS + 65536)
  const decoder = new TextDecoder()
  let buffer = ''
  function parse(raw) {
    let event = ''
    const dataLines = []
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    return {event,data:dataLines.join('\n')}
  }
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    let match
    while ((match = /\r?\n\r?\n/.exec(buffer))) {
      const raw = buffer.slice(0, match.index)
      buffer = buffer.slice(match.index + match[0].length)
      const item = parse(raw)
      if (item.data) yield item
    }
    // 完整帧排空后残帧仍越限 = 单帧无分隔符无限涨：封顶明示
    // 报错，转换层 buffer 不无界涨内存（与 App 单行封顶同口径）。
    // 先排空再判，单 chunk 含多帧的正常大回复不误杀。
    if (buffer.length > bufferCap) throw new Error('模型输出超过单轮上限（' + STREAM_MAX_DELTA_CHARS + ' 字），已停止接收')
  }
  buffer += decoder.decode()
  const tail = parse(buffer)
  if (tail.data) yield tail
}

function toolCallChunk(tool, index) {
  return {
    index,
    id: tool.id || 'call_' + Math.random().toString(36).slice(2, 10),
    type: 'function',
    function: { name: tool.name || '', arguments: tool.args || '{}' },
  }
}

// 工具参数累积预算（P2-6 残留）：转换层此前 tool.args += 无
// 上限，封顶只在 App 读流与 sink 正文侧——上游无限吐工具
// 参数时转换层（服务端/本地后端进程）内存无界。累积（含
// id/名字）越单轮上限立即明示报错，不静默截断参数。
function createToolArgsBudget(maxToolArgsChars) {
  const cap = Math.max(1, Number(maxToolArgsChars) || STREAM_MAX_DELTA_CHARS)
  let total = 0
  const check = () => {
    if (total > cap) throw new Error('工具参数超过单轮上限（' + cap + ' 字），已停止接收；本轮工具调用未执行，可缩小任务后重试。')
  }
  return {
    add(chars) { total += Math.max(0, Number(chars) || 0); check() },
    // done 帧整份替换已累积参数：按差额调整，不重复计数误杀。
    replace(previousChars, nextChars) {
      total += Math.max(0, Number(nextChars) || 0) - Math.max(0, Number(previousChars) || 0)
      check()
    },
  }
}

function createSink(res, streaming, model) {
  let text = ''
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_tokens_details: { cached_tokens: 0 }, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  let finish = 'stop'
  let tools = []
  return {
    text(delta) {
      const chunk = String(delta || '')
      if (!chunk) return
      if (text.length + chunk.length > STREAM_MAX_DELTA_CHARS)
        throw new Error('模型输出超过单轮上限（' + STREAM_MAX_DELTA_CHARS + ' 字），已停止接收')
      text += chunk
      if (streaming) res.write(sse({ choices: [{ index: 0, delta: { content: chunk } }] }))
    },
    setTools(list, finishReason) {
      tools = Array.isArray(list) ? list.filter(tool => tool && tool.name) : []
      assertToolArgsWithinCap(tools)
      if (finishReason) finish = finishReason
      if (!streaming || !tools.length) return
      res.write(sse({ choices: [{ index: 0, delta: { tool_calls: tools.map((tool, i) => toolCallChunk(tool, i)) } }] }))
    },
    setUsage(value) {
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
    },
    finish() {
      if (!streaming) return
      const reason = tools.length ? 'tool_calls' : finish
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: reason }] }))
      res.write(sse({ choices: [], usage }))
      res.write('data: [DONE]\n\n')
    },
    result() {
      const message = { role: 'assistant', content: tools.length ? null : text }
      if (tools.length) message.tool_calls = tools.map((tool, i) => ({ index: i, id: tool.id || 'call_' + i, type: 'function', function: { name: tool.name, arguments: tool.args || '{}' } }))
      return {
        id: 'chatcmpl-sub', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
        choices: [{ index: 0, message, finish_reason: tools.length ? 'tool_calls' : finish }],
        usage,
      }
    },
  }
}

// Anthropic 的 input_tokens 不含缓存读/写；prompt_tokens 统一为总输入，
// 否则界面缓存命中率分母错误、命中数被 min(输入,命中) 截断。
export function anthropicUsage(usage = {}) {
  const input = usage.input_tokens, creation = usage.cache_creation_input_tokens, read = usage.cache_read_input_tokens
  return {
    ...(input != null ? { prompt_tokens: (Number(input) || 0) + (Number(creation) || 0) + (Number(read) || 0) } : {}),
    completion_tokens: usage.output_tokens,
    cache_creation_input_tokens: creation,
    cache_read_input_tokens: read,
  }
}

/** Anthropic Messages SSE → Chat Completions。 */
export async function convertAnthropicStream(stream, sink, {maxToolArgsChars} = {}) {
  const tools = new Map()
  const argsBudget = createToolArgsBudget(maxToolArgsChars)
  let finish = 'stop'
  for await (const { event, data } of sseEvents(stream)) {
    if (data === '[DONE]') break
    let payload
    try { payload = JSON.parse(data) } catch { continue }
    const type = payload.type || event
    if (type === 'message_start' && payload.message?.usage) {
      sink.setUsage(anthropicUsage(payload.message.usage))
    } else if (type === 'content_block_start' && payload.content_block?.type === 'tool_use') {
      argsBudget.add(String(payload.content_block.id || '').length + String(payload.content_block.name || '').length)
      tools.set(payload.index, { id: payload.content_block.id, name: payload.content_block.name, args: '' })
    } else if (type === 'content_block_delta') {
      const delta = payload.delta || {}
      if (delta.type === 'text_delta' && delta.text) sink.text(delta.text)
      else if (delta.type === 'input_json_delta' && delta.partial_json) {
        const tool = tools.get(payload.index)
        if (tool) { argsBudget.add(String(delta.partial_json).length); tool.args += delta.partial_json }
      }
    } else if (type === 'message_delta') {
      if (payload.delta?.stop_reason === 'tool_use') finish = 'tool_calls'
      if (payload.usage) sink.setUsage(anthropicUsage(payload.usage))
    } else if (type === 'message_stop') {
      break
    } else if (type === 'error') {
      throw new Error(payload.error?.message || 'Claude 返回错误')
    }
  }
  sink.setTools([...tools.values()].map(tool => ({ ...tool, args: tool.args || '{}' })), finish)
}

/** OpenAI/xAI Responses SSE → Chat Completions。 */
export async function convertResponsesStream(stream, sink, {maxToolArgsChars} = {}) {
  const calls = new Map()
  const argsBudget = createToolArgsBudget(maxToolArgsChars)
  let finish = 'stop'
  for await (const { data } of sseEvents(stream)) {
    if (data === '[DONE]') break
    let payload
    try { payload = JSON.parse(data) } catch { continue }
    const type = payload.type
    if (type === 'response.output_text.delta' && payload.delta) {
      sink.text(payload.delta)
    } else if (type === 'response.output_item.added' && payload.item?.type === 'function_call') {
      const key = payload.item.id || payload.item.call_id
      const initialArgs = typeof payload.item.arguments === 'string' ? payload.item.arguments : ''
      argsBudget.add(String(payload.item.call_id || payload.item.id || '').length + String(payload.item.name || '').length + initialArgs.length)
      calls.set(key, { id: payload.item.call_id || payload.item.id, name: payload.item.name, args: initialArgs })
    } else if (type === 'response.function_call_arguments.delta' && payload.delta) {
      const call = calls.get(payload.item_id)
      if (call) { argsBudget.add(String(payload.delta).length); call.args += payload.delta }
    } else if (type === 'response.output_item.done' && payload.item?.type === 'function_call') {
      const key = payload.item.id || payload.item.call_id
      const existing = calls.get(key) || {}
      const finalArgs = payload.item.arguments != null ? String(payload.item.arguments) : (existing.args || '')
      // done 整份参数替换已累积的：只按差额计，正常收尾不误杀；
      // 无 added 先行的 done 则整份计入（含 id/名字）。
      if (calls.has(key)) argsBudget.replace((existing.args || '').length, finalArgs.length)
      else argsBudget.add(String(payload.item.call_id || payload.item.id || '').length + String(payload.item.name || '').length + finalArgs.length)
      calls.set(key, {
        id: payload.item.call_id || payload.item.id || existing.id,
        name: payload.item.name || existing.name,
        args: finalArgs,
      })
    } else if (type === 'response.completed' || type === 'response.incomplete') {
      // response.completed / incomplete 是 Responses 的终止事件，必须
      // 在此收尾，不能等上游 EOF：上游保活 ping 或不关 socket 时，
      // 等 EOF 会让正文已完整发完的回复永远停在「输出中」（busy 不复位、
      // [DONE] 永不发出）。incomplete 是截断，标 length 不冒充 stop。
      const usage = payload.response?.usage
      if (usage) sink.setUsage({
        prompt_tokens: usage.input_tokens,
        completion_tokens: usage.output_tokens,
        total_tokens: usage.total_tokens,
        cached_tokens: usage.input_tokens_details?.cached_tokens,
      })
      if (type === 'response.incomplete' && !calls.size) finish = 'length'
      break
    } else if (type === 'response.failed' || type === 'error') {
      throw new Error(payload.response?.error?.message || payload.error?.message || payload.message || '订阅接口返回错误')
    }
  }
  const tools = [...calls.values()].filter(call => call.name)
  if (tools.length) finish = 'tool_calls'
  sink.setTools(tools.map(tool => ({ ...tool, args: tool.args || '{}' })), finish)
}

export function subscriptionProtocolConfig(protocol, token, accountId) {
  if (protocol === 'anthropic') {
    return {
      url: 'https://api.anthropic.com/v1/messages',
      headers: {
        Authorization: 'Bearer ' + token,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': CLAUDE_BETAS,
        'anthropic-dangerous-direct-browser-access': 'true',
        'User-Agent': 'claude-cli/2.1.280 (external, cli)',
        'x-app': 'cli',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      build: toAnthropicRequest,
      convert: convertAnthropicStream,
    }
  }
  if (protocol === 'grok') {
    return {
      url: 'https://api.x.ai/v1/responses',
      headers: {
        Authorization: 'Bearer ' + token,
        'X-XAI-Token-Auth': 'xai-grok-cli',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'User-Agent': 'qijian/2.3',
      },
      build: toResponsesRequest,
      convert: convertResponsesStream,
    }
  }
  const headers = {
    Authorization: 'Bearer ' + token,
    // Align ChatGPT-plan traffic with the current first-party Codex client identity.
    // The backend has tightened validation over time; stale qijian/0.159 metadata can
    // authenticate and list models yet still fail on /codex/responses.
    originator: 'codex_cli_rs',
    'User-Agent': CODEX_CLIENT_USER_AGENT,
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  }
  if (accountId) headers['chatgpt-account-id'] = accountId
  return {
    url: 'https://chatgpt.com/backend-api/codex/responses',
    headers,
    build: toResponsesRequest,
    convert: convertResponsesStream,
  }
}

/**
 * 执行一次订阅聊天。streaming 时直接写 res 的 SSE；非流式返回 json。
 * 返回 { status, streamed, json?, error? }。
 */
export async function handleSubscriptionChat({ protocol, token, accountId = '', body, res, signal, fetchImpl = fetch }) {
  if (!isSubscriptionProtocol(protocol)) return { status: 400, error: '未知的订阅聊天协议' }
  if (!token) return { status: 400, error: '订阅令牌为空，请重新登录' }
  const config = subscriptionProtocolConfig(protocol, token, accountId)
  const request = config.build(body || {})
  const streaming = body?.stream !== false
  let upstream
  try {
    upstream = await fetchImpl(config.url, {
      method: 'POST', headers: config.headers, body: JSON.stringify(request),
      redirect: 'error', signal,
    })
  } catch (error) {
    const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求被中断或超时' : (error?.cause?.code || error?.message || '请求失败')
    return { status: 502, error: '无法连接订阅接口：' + msg }
  }
  if (!upstream.ok) {
    const text = await readHttpErrorDetail(upstream)
    return { status: upstream.status, json:upstreamErrorBody(upstream.status,text,{label:'订阅接口',secrets:[token]}) }
  }
  if (!upstream.body) return { status: 502, error: '订阅接口没有返回内容' }
  const sink = createSink(res, streaming, String(body?.model || ''))
  if (streaming) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      'X-Accel-Buffering': 'no',
    })
  }
  try {
    await config.convert(upstream.body, sink)
    sink.finish()
  } catch (error) {
    if (streaming) {
      try { res.write(sse({ error: error instanceof Error ? error.message : '订阅接口返回错误' })); res.write('data: [DONE]\n\n') } catch { /* 连接已断开 */ }
      return { status: 200, streamed: true }
    }
    return { status: 502, error: error instanceof Error ? error.message : '订阅接口返回错误' }
  }
  return streaming ? { status: 200, streamed: true } : { status: 200, json: sink.result() }
}
