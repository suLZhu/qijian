// 供应商中心：设置页一次配好「有哪些服务商 / 哪些模型 / 哪些 Key」，
// 聊天窗口只负责按名称分组勾选当前助手用哪个。纯函数、无 React 依赖，可直接单测。
// 安全边界：vendors 里的 API Key 只存本机，不写进云端快照；勾选出来的模型清单
// 会同步进 modelProfiles（随快照同步），因为它不含凭证。

// 常见 OpenAI 兼容服务商。只预置「名称 + 接口地址」，模型一律由用户按自己填的
// 网址实时拉取或手动添加，不再塞任何写死的默认模型（用户明确要求别出现别的默认模型）。
export const BUILTIN_VENDORS = [
  { id: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', avatar: '🐳', models: [] },
  { id: 'siliconflow', name: '硅基流动', endpoint: 'https://api.siliconflow.cn/v1', avatar: '◇', models: [] },
  { id: 'zhipu', name: '智谱 GLM', endpoint: 'https://open.bigmodel.cn/api/paas/v4', avatar: '◈', models: [] },
  { id: 'moonshot', name: '月之暗面', endpoint: 'https://api.moonshot.cn/v1', avatar: '☾', models: [] },
  { id: 'dashscope', name: '通义千问', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1', avatar: '❖', models: [] },
  { id: 'openai', name: 'OpenAI', endpoint: 'https://api.openai.com/v1', avatar: '✳', models: [] },
  { id: 'ollama', name: 'Ollama 本地', endpoint: 'http://127.0.0.1:11434/v1', avatar: '🦙', models: [] },
]

// 旧版本写死在供应商里的模型名。升级时清掉「未勾选」的预置项，
// 用户勾过或自己添加的模型原样保留，避免一升级就丢聊天可选模型。
const LEGACY_PRESET_MODELS = new Set([
  'deepseek-chat', 'deepseek-reasoner',
  'deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-8B', 'Qwen/Qwen2.5-7B-Instruct',
  'glm-4-flash', 'glm-4-plus', 'glm-4-air',
  'moonshot-v1-8k', 'moonshot-v1-32k',
  'qwen-plus', 'qwen-turbo', 'qwen-max',
  'gpt-4o-mini', 'gpt-4o', 'qwen2.5', 'llama3.1',
])

const str = (v) => String(v ?? '').trim()

// 订阅协议不进入供应商适配，旧供应商继续使用原来的兼容接口。
export function providerProtocolOf(vendor) {
  if (!vendor || vendor.subscription || vendor.subscriptionChannel || vendor.subscriptionAccountId || vendor.providerType==='antigravity') return ''
  if (['responses','anthropic','gemini'].includes(vendor.apiProtocol)) return vendor.apiProtocol
  return !vendor.apiProtocol && vendor.responseApi ? 'responses' : ''
}

export const DEFAULT_API_PATH = '/chat/completions'

export const ANTIGRAVITY_GATEWAY_NAME = 'Google Antigravity（网关）'
export const ANTIGRAVITY_GATEWAY_URL_HINT = '填写自己的 OpenAI 兼容网关地址；公网地址须使用 HTTPS。'

// Public HTTP should never carry a bearer key. Private LAN addresses remain
// available for an explicitly configured, trusted development gateway.
function localGatewayHost(hostname) {
  const host=hostname.toLowerCase().replace(/\.$/,'')
  if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host==='[::1]'||/^\[(?:fc|fd)[\da-f]{2}:/i.test(host))return true
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(host))return false
  const [a,b]=host.split('.').map(Number)
  return a===127||a===10||a===192&&b===168||a===172&&b>=16&&b<=31
}

export function normalizeAntigravityBaseUrl(raw) {
  let url
  try{url=new URL(str(raw))}catch{return ''}
  if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password||url.search||url.hash)return ''
  if(url.protocol==='http:'&&!localGatewayHost(url.hostname))return ''
  const path=url.pathname.replace(/\/+$/,'').replace(/\/(?:chat\/completions|models)$/i,'')
  return url.origin+(path||'/v1')
}

export function normalizeAntigravityToken(raw) {
  const key=str(raw)
  return /[\r\n]/.test(key)?'':key.replace(/^Bearer[ \t]+/i,'').trim()
}

// 只收相对 Base URL 的路径：'/chat/completions'、'v1/models' 都规范化成开头带 / 的形式。
export function normalizeApiPath(raw = '') {
  const s = str(raw) || DEFAULT_API_PATH
  return '/' + s.replace(/^\/+/, '').replace(/\/+$/, '')
}

function joinEndpoint(base, path) {
  const b = str(base).replace(/\/+$/, '')
  if (!b) return ''
  const p = path.startsWith('/') ? path : '/' + path
  return b.toLowerCase().endsWith(p.toLowerCase()) ? b : b + p
}

// 聊天请求真实发出去的地址（UI 里的「请求地址」预览、modelProfiles.endpoint 都用它）。
export function chatRequestUrl(vendor) {
  const base=vendor?.providerType==='antigravity'?normalizeAntigravityBaseUrl(vendor.endpoint):vendor?.endpoint
  return joinEndpoint(base, normalizeApiPath(vendor?.apiPath))
}

// 模型列表地址：Base URL 以 /vN 结尾时补 /models，否则补 /v1/models；
// 用户可在「模型列表路径」里自定义相对路径覆盖自动推导。
export function modelListUrl(vendor) {
  // 容错：有人把完整 chat 地址粘进 Base URL 时，先剥掉末尾的 chat 路径再推导。
  if(vendor?.providerType==='antigravity')return joinEndpoint(normalizeAntigravityBaseUrl(vendor.endpoint),vendor.modelsPath||'/models')
  const base = str(vendor?.endpoint).replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
  if (!base) return ''
  const custom = str(vendor?.modelsPath)
  const suffix = custom
    ? '/' + custom.replace(/^\/+/, '').replace(/\/+$/, '')
    : vendor?.apiProtocol === 'gemini' || /\/v\d+(?:[.-]\w+)?$/i.test(base) ? '/models' : '/v1/models'
  return joinEndpoint(base, suffix)
}

// 把 /models 返回的模型 ID 按「大厂 / 大系列」折叠：GPT、Claude、DeepSeek… 各自一组，
// 不再把 sonnet/opus、R1/V3.2/V4 这种版本差异拆成一条一个类。
// 纯函数，便于单测；组内保持上游返回顺序，组按固定系列顺序排列，未知系列统一进「其他」。
// 大系列识别：只看名字里有没有品牌标记（CLAUDE / GPT / GEMINI…），
// 前面粘的「反重力」「按次」这类前缀一律不参与判断；中文品牌名也认。
// 太短、容易误伤的别名（yi / phi / o1-o9）单独加边界保护。
import { normalizeModelSpec } from './modelSpecs.mjs'
import { normalizeBalanceConfig, isLoopbackEndpoint } from './relayMonitor.mjs'

const familyRule = (id, label, words) => ({ id, label, re: new RegExp(words) })
const MODEL_FAMILIES = [
  familyRule('gpt', 'GPT', 'gpt|chatgpt|codex|davinci|(?:^|[^a-z0-9])o[1-9](?![0-9])'),
  familyRule('claude', 'Claude', 'claude|sonnet|opus|haiku'),
  familyRule('deepseek', 'DeepSeek', 'deepseek|深度求索'),
  familyRule('gemini', 'Gemini', 'gemini|gemma|palm'),
  familyRule('grok', 'Grok', 'grok'),
  familyRule('qwen', 'Qwen', 'qwen|qwq|tongyi|通义'),
  familyRule('glm', 'GLM', 'glm|chatglm|zhipu|智谱'),
  familyRule('kimi', 'Kimi', 'kimi|moonshot|月之暗面'),
  familyRule('llama', 'Llama', 'llama'),
  familyRule('mistral', 'Mistral', 'mistral|mixtral|codestral|pixtral|magistral'),
  familyRule('doubao', '豆包', 'doubao|豆包'),
  familyRule('ernie', '文心', 'ernie|文心'),
  familyRule('hunyuan', '混元', 'hunyuan|混元'),
  familyRule('yi', 'Yi', '(?:^|[^a-z])yi(?:[^a-z]|$)'),
  familyRule('command', 'Command', 'command'),
  familyRule('phi', 'Phi', '(?:^|[^a-z])phi(?:[^a-z]|$)'),
  familyRule('nova', 'Nova', 'nova'),
  familyRule('jamba', 'Jamba', 'jamba'),
]
const FAMILY_ORDER = new Map(MODEL_FAMILIES.map((f, i) => [f.id, i]))

function familyOf(id) {
  const lower = id.toLowerCase()
  const known = MODEL_FAMILIES.find(f => f.re.test(lower))
  if (known) return known
  // 认不出大厂的（Aeon 3.0 / Agnes 2.5 / Big Pickle…）：按名字里的第一个词自成一组，
  // 既不硬塞「其他」，也不会一条一个类。
  const token = id.split(/[\s/_.-]+/).filter(Boolean)[0] || id
  return { id: 'name:' + token.toLowerCase(), label: token.charAt(0).toUpperCase() + token.slice(1) }
}

export function groupModels(ids) {
  const groups = new Map()
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = str(raw)
    if (!id) continue
    const family = familyOf(id)
    if (!groups.has(family.id)) groups.set(family.id, { id: family.id, label: family.label, models: [] })
    groups.get(family.id).models.push(id)
  }
  // 已知大厂按固定顺序在前；认不出的按名字分组，保持首次出现顺序排在后面。
  const rank = (g) => FAMILY_ORDER.has(g.id) ? FAMILY_ORDER.get(g.id) : MODEL_FAMILIES.length + 1
  return [...groups.values()].sort((a, b) => rank(a) - rank(b))
}

// 多 KEY 的角色：备用优先于主号（用户要「先用备用再用主号」）。
// 旧数据没有 role 时按备注名推断，再按位置兜底：第一把主号、其余备用。
function normalizeRole(raw, label, index) {
  const r = str(raw).toLowerCase()
  if (r === 'primary' || r === 'backup') return r
  const l = str(label).toLowerCase()
  if (/备用|备号|backup|spare|secondary/.test(l)) return 'backup'
  if (/主号|主力|主|primary|main/.test(l)) return 'primary'
  return index === 0 ? 'primary' : 'backup'
}

export function keyRoleLabel(role) {
  return role === 'primary' ? '主号' : '备用'
}

// 稳定排序：备用(0) → 未分类(1) → 主号(2)，同角色保持填写顺序。
export function orderedKeys(keys) {
  const rank = (role) => role === 'backup' ? 0 : role === 'primary' ? 2 : 1
  return (Array.isArray(keys) ? keys : [])
    .map((k, i) => ({ k, i }))
    .sort((a, b) => rank(a.k?.role) - rank(b.k?.role) || a.i - b.i)
    .map((x) => x.k)
}

function normalizeKeys(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((k) => k && typeof k === 'object' && typeof k.id === 'string' && k.id)
    .map((k, index) => ({
      id: k.id,
      label: str(k.label) || 'Key',
      value: str(k.value),
      role: normalizeRole(k.role, k.label, index),
    }))
}

// 供应商协议类型：暂只按 OpenAI 兼容发请求，类型用于标识与后续切换。
export function normalizeProviderType(raw) {
  const v = str(raw).toLowerCase()
  return v === 'google' || v === 'claude' || v === 'antigravity' ? v : 'openai'
}

// 模型规格覆盖表：{ [modelId]: ModelSpec }，只存用户改过的字段；坏数据直接丢掉。
function normalizeOverrides(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, spec] of Object.entries(raw)) {
    const key = str(id)
    if (!key || !spec || typeof spec !== 'object') continue
    out[key] = normalizeModelSpec(spec)
  }
  return out
}

function normalizeModels(raw, fallback) {
  const saved = new Map(
    (Array.isArray(raw) ? raw : [])
      .filter((m) => m && typeof m === 'object' && typeof m.id === 'string' && m.id)
      .map((m) => [m.id, m]),
  )
  const list = (Array.isArray(fallback) ? fallback : []).map((name) => {
    const s = saved.get(name)
    return { id: name, name: str(s?.name) || name, selected: !!(s && s.selected), source: str(s?.source), hidden: !!s?.hidden, ...(!s?.selected && s?.pausedSelection === true && { pausedSelection: true }) }
  })
  // 用户自己追加 / 已勾选的模型要保留；旧版本写死、且从未勾选过的预置模型不再出现。
  for (const [id, m] of saved) {
    if (list.some((x) => x.id === id)) continue
    if (!m.selected && m.pausedSelection !== true && LEGACY_PRESET_MODELS.has(id)) continue
    list.push({ id, name: str(m.name) || id, selected: !!m.selected, source: str(m.source), hidden: !!m.hidden, ...(!m.selected && m.pausedSelection === true && { pausedSelection: true }) })
  }
  return list
}

// 兼容原则：旧版本没有 vendors 数据时，只给出预置「服务商 + 接口地址」，模型清单为空。
export function normalizeVendors(raw) {
  // 只在首次启动时填充预置项；已有列表按用户保存的顺序恢复，删除不会在重启后复活。
  const input = Array.isArray(raw) ? raw : BUILTIN_VENDORS
  const presets = new Map(BUILTIN_VENDORS.map(item => [item.id, item]))
  const seen = new Set()
  return input.filter(v => v && typeof v === 'object' && typeof v.id === 'string' && v.id && !seen.has(v.id) && seen.add(v.id)).map(v => {
    const preset = presets.get(v.id)
    const providerType=normalizeProviderType(v.providerType)
    const gateway=providerType==='antigravity'
    const endpoint=typeof v.endpoint==='string'?str(v.endpoint):(preset?.endpoint||'')
    return {
      id: v.id,
      name: str(v.name) || preset?.name || (gateway?ANTIGRAVITY_GATEWAY_NAME:'自定义供应商'),
      endpoint: gateway?normalizeAntigravityBaseUrl(endpoint):endpoint,
      apiPath: str(v.apiPath), modelsPath: str(v.modelsPath),
      builtin: !!preset, enabled: v.enabled !== false, hidden: v.hidden === true,
      usage: v.usage === 'function' ? 'function' : 'chat',
      group: str(v.group), avatar: str(v.avatar) || preset?.avatar || '',
      providerType, apiProtocol: gateway?'openai': ['openai','responses','anthropic','gemini'].includes(v.apiProtocol) ? v.apiProtocol : v.responseApi === true ? 'responses' : 'openai', responseApi: !gateway && v.responseApi === true,
      promptCacheKey: v.promptCacheKey === true,
      subscription: !gateway&&!!v.subscription, subscriptionChannel: gateway?'':str(v.subscriptionChannel),
      subscriptionAccountId: gateway?'':str(v.subscriptionAccountId),
      keys: normalizeKeys(v.keys).map(key=>gateway?{...key,value:normalizeAntigravityToken(key.value)}:key), models: normalizeModels(v.models, preset?.models || []),
      // 中转站余额监控配置（不含凭证）：自定义供应商默认开，预置/订阅默认关。
      balance: normalizeBalanceConfig(v.balance, !preset && !v.subscription && !v.subscriptionChannel && !v.subscriptionAccountId && !gateway && !isLoopbackEndpoint(endpoint)),
      modelOverrides: normalizeOverrides(v.modelOverrides),
    }
  })
}

// Keep the catalog intact: this restriction is for chat discovery, not feature configuration.
export function vendorAllowsChat(vendor) {
  return vendor?.enabled !== false && vendor?.usage !== 'function'
}

export function vendorModelProfileId(vendorId, modelId) {
  return 'vendor:' + vendorId + ':' + modelId
}

// 勾选 / 取消勾选模型后，把「可用模型池」同步进 modelProfiles。
// 手动添加的老预设（id 不以 vendor: 开头）原样保留，不会被覆盖。
export function syncVendorProfiles(vendors, profiles) {
  const existing = Array.isArray(profiles) ? profiles : []
  const manual = existing.filter((p) => p && typeof p.id === 'string' && !p.id.startsWith('vendor:'))
  const previous = new Map(existing.filter(p => p && typeof p.id === 'string').map(p => [p.id, p]))
  const picked = []
  for (const v of Array.isArray(vendors) ? vendors : []) {
    if (!v || v.enabled === false) continue
    for (const m of Array.isArray(v.models) ? v.models : []) {
      if (!m || !m.selected) continue
      const id = vendorModelProfileId(v.id, m.id)
      const old = previous.get(id)
      picked.push({
        ...(old || {}),
        id,
        name: str(m.name) || m.id,
        endpoint: str(v.endpoint),
        model: m.id,
        vendor: str(v.name) || v.id,
        vendorId: v.id,
        inputPrice: old?.inputPrice ?? '', outputPrice: old?.outputPrice ?? '', cachedInputPrice: old?.cachedInputPrice ?? '', usdToCny: old?.usdToCny ?? '7.2',
      })
    }
  }
  return [...picked, ...manual]
}

// 多 KEY：把所有供应商的 Key 展平成「按供应商分组」的可选列表；
// 组内按备用 → 主号排序，聊天窗口下拉看到的顺序就是实际尝试顺序。
export function allVendorKeys(vendors) {
  const out = []
  for (const v of Array.isArray(vendors) ? vendors : []) {
    if (!v || v.enabled === false) continue
    for (const k of orderedKeys(normalizeKeys(v.keys))) {
      const value=v.providerType==='antigravity'?normalizeAntigravityToken(k?.value):k?.value
      if (!k || !value) continue
      out.push({ id: k.id, label: k.label, role: k.role, vendorId: v.id, vendorName: v.name, value })
    }
  }
  return out
}

// 聊天请求用哪个 Key：助手绑定了某个供应商 Key 就优先用它，否则回退旧的按助手 Key。
export function resolveVendorKey(vendors, keyId) {
  if (!keyId) return ''
  const found = allVendorKeys(vendors).find((k) => k.id === keyId)
  return found ? found.value : ''
}

// 一次请求的 Key 候选队列：默认「备用优先、主号兜底」，服务端按顺序自动换下一把。
// vendorId 限定在模型所属供应商内（不同供应商的 Key 不能混用）；显式选中的 Key 提到最前。
// 旧的「按助手一份」Key 永远排在最后，保证老配置零影响。
export function resolveKeyCandidates(vendors, keyId, fallbackKey = '', vendorId = '') {
  const all = allVendorKeys(vendors)
  const owner = vendorId || all.find(k => k.id === keyId)?.vendorId
  const vendor = (Array.isArray(vendors) ? vendors : []).find(v => v.id === owner)
  const subscription = !!(vendor?.subscription || vendor?.subscriptionChannel)
  const scoped = all.filter(k => k.vendorId === owner && (vendorId || !subscription))
  const selected = scoped.findIndex(k => k.id === keyId)
  if (selected > 0) scoped.unshift(scoped.splice(selected, 1)[0])
  const out = [...new Set(scoped.map(k => k.value))]
  const fb = str(fallbackKey)
  const belongsElsewhere = (Array.isArray(vendors) ? vendors : []).some(v =>
    v?.id !== owner && v?.keys?.some(k => str(k?.value) === fb))
  if (!subscription && vendor?.providerType!=='antigravity' && fb && !belongsElsewhere && !out.includes(fb)) out.push(fb)
  return out.slice(0, 6)
}

// 订阅账号保存的 vendorKeyId 是授权令牌与供应商 Key 的关联。
export function resolveChatAccess(vendors, subscriptions, vendorId, keyId, fallbackKey) {
  const keys = resolveKeyCandidates(vendors, keyId, fallbackKey, vendorId)
  const vendor = vendors.find(item => item.id === vendorId)
  if(vendor?.providerType==='antigravity') return {apiKeys:keys,protocol:'',accountId:''}
  const accounts = subscriptions.filter(item => item.vendorId === vendorId && item.vendorKeyId)
  const tokenFor = account => vendor?.keys.find(key => key.id === account.vendorKeyId)?.value
  const reserved = new Set(accounts.map(tokenFor).filter(Boolean))
  const selected = vendor?.keys.find(key => key.id === keyId)
  const account = selected
    ? accounts.find(item => item.vendorKeyId === selected.id || tokenFor(item) === selected.value)
    : accounts.find(item => item.loggedIn)
  const direct = { apiKeys: keys.filter(key => !reserved.has(key)), protocol: '', accountId: '' }
  if (!accounts.length && (vendor?.subscription || vendor?.subscriptionChannel)) {
    return { ...direct, apiKeys: [], error: '无法确认订阅凭据，请重新登录订阅账号' }
  }
  if (!account) return direct
  const protocol = { gpt: 'codex', claude: 'anthropic', grok: 'grok' }[account.channelId]
  const token = tokenFor(account)
  if (!protocol || !account.loggedIn || !token || vendor?.enabled === false) {
    return { ...direct, apiKeys: [], error: '订阅账号不可用，请检查账号状态和凭据' }
  }
  return { apiKeys: [token], protocol, accountId: account.accountId || vendor.subscriptionAccountId || '' }
}

// 可重试的上游状态：这些基本都是额度 / 鉴权 / 限流问题，换一把 Key 有意义。
export function isRetryableKeyStatus(status) {
  return [401, 402, 403, 408, 429, 500, 502, 503, 504].includes(Number(status))
}

// 服务端读候选队列：兼容只带单个 apiKey 的旧客户端。最多 6 把，避免无限重试。
export function readKeyCandidates(body) {
  const list = body && Array.isArray(body.apiKeys)
    ? body.apiKeys.map((k) => str(k)).filter(Boolean).slice(0, 6)
    : []
  if (list.length) return list
  const single = str(body?.apiKey)
  return single ? [single] : []
}

// 自定义供应商 / 自定义模型的空白模板。
export function blankVendor(name = '', endpoint = '') {
  return { id: 'custom-' + Math.random().toString(36).slice(2, 10), name, endpoint, apiPath: '', modelsPath: '', builtin: false, enabled: true, usage: 'chat', group: '', avatar: '', providerType: 'openai', apiProtocol: 'openai', responseApi: false, promptCacheKey: false, keys: [], models: [], modelOverrides: {}, balance: normalizeBalanceConfig(null, true) }
}
