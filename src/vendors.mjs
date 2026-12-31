// 供应商中心：设置页一次配好「有哪些服务商 / 哪些模型 / 哪些 Key」，
// 聊天窗口只负责按名称分组勾选当前助手用哪个。纯函数、无 React 依赖，可直接单测。
// 安全边界：vendors 里的 API Key 只存本机，不写进云端快照；勾选出来的模型清单
// 会同步进 modelProfiles（随快照同步），因为它不含凭证。
import { normalizeModelSpec } from './modelSpecs.mjs'
import { normalizeBalanceConfig, isLoopbackEndpoint } from './relayMonitor.mjs'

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
    // 协议只认 apiProtocol 一份（并14）：providerType/responseApi 都是
    // 由它派生的兼容字段，存量三份打架时以 apiProtocol 为准；
    // antigravity 是网关标记，单独保留。
    const gateway=normalizeProviderType(v.providerType)==='antigravity'
    const apiProtocol=gateway?'openai':['openai','responses','anthropic','gemini'].includes(v.apiProtocol)?v.apiProtocol:v.responseApi===true?'responses':'openai'
    const providerType=gateway?'antigravity':apiProtocol==='anthropic'?'claude':apiProtocol==='gemini'?'google':'openai'
    const endpoint=typeof v.endpoint==='string'?str(v.endpoint):(preset?.endpoint||'')
    return {
      id: v.id,
      name: str(v.name) || preset?.name || (gateway?ANTIGRAVITY_GATEWAY_NAME:'自定义供应商'),
      endpoint: gateway?normalizeAntigravityBaseUrl(endpoint):endpoint,
      apiPath: str(v.apiPath), modelsPath: str(v.modelsPath),
      builtin: !!preset, enabled: v.enabled !== false, hidden: v.hidden === true,
      usage: v.usage === 'function' ? 'function' : 'chat',
      group: str(v.group), avatar: str(v.avatar) || preset?.avatar || '',
      providerType, apiProtocol, responseApi: apiProtocol==='responses',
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

// 聊天可用口径全线一致（并9/10）：停用、功能专用、隐藏的供应商
// 不进聊天选模型/模型池/聚合，发送侧也真拦；目录本身保留不删。
export function vendorAllowsChat(vendor) {
  return vendor?.enabled !== false && vendor?.usage !== 'function' && vendor?.hidden !== true
}
// 功能侧（生图/语音/听觉/后台便宜模型）可用：功能专用可以，
// 但停用和隐藏全线排除（拍板6：隐藏就是哪儿都不用）。
export function vendorAllowsFunction(vendor) {
  return !!vendor && vendor.enabled !== false && vendor.hidden !== true
}
// 某个模型在某家是否真可用：目录里有、已勾选、没隐藏。聚合取消
// 勾选真拦（并11）与隐藏排除都走这一处；目录里根本没有 = 模型已
// 被删，与取消勾选同口径真拦（复扫 P1-4，此前查不到当可用、删了
// 照样发，和 aggregateNodeIssues 的口径打架）。
export function vendorModelUsable(vendor, modelId) {
  const models=Array.isArray(vendor?.models)?vendor.models:[]
  const model=models.find(m=>m?.id===modelId)
  if(!model) return false
  return model.selected===true && model.hidden!==true
}
// 聊天发送侧阻断原因（复扫 P1-3）：存量 profile 指向功能专用/隐藏/
// 停用供应商或隐藏/取消勾选/已删模型时，私聊/群聊/游戏/翻译/后台
// 全查这一处，明说原因真拦，不照发。pausedSelection 是顾惟把模型
// 移出可选目录但已绑助手继续用的既定口径，不拦。
export function chatModelBlockReason(vendor, modelId) {
  if (!vendor) return '模型所属供应商已被删除'
  const name = '「' + (vendor.name || vendor.id) + '」'
  if (vendor.hidden === true) return name + '已隐藏，不参与聊天'
  if (vendor.enabled === false) return name + '已停用，不参与聊天'
  if (vendor.usage === 'function') return name + '是功能专用，不参与聊天'
  const model = (Array.isArray(vendor.models) ? vendor.models : []).find(m => m?.id === modelId)
  if (!model) return '模型「' + modelId + '」已从' + name + '删除'
  if (model.hidden === true) return '模型「' + modelId + '」已隐藏'
  if (model.selected !== true && model.pausedSelection !== true) return '模型「' + modelId + '」已取消勾选'
  return ''
}
// 开机校正模型池（复扫 P1-3）：存量 profile 里供应商还在、但已切
// 功能专用/隐藏/停用，或模型已隐藏/取消勾选/被删的，移出池子，
// 不让同步回来的旧 profile 继续照发。供应商整个不在本机（换机
// 只恢复了快照、供应商还没配回来）时保留 profile 不丢配置，
// 发送侧 chatModelBlockReason 会明说。手动预设原样保留。
export function reconcileVendorProfiles(vendors, profiles) {
  const list = Array.isArray(vendors) ? vendors : []
  return (Array.isArray(profiles) ? profiles : []).filter(p => {
    if (!p || typeof p.id !== 'string') return false
    if (!p.id.startsWith('vendor:')) return true
    const vendor = list.find(v => v?.id === p.vendorId)
      || list.find(v => p.id.startsWith('vendor:' + v.id + ':'))
    if (!vendor) return true
    return !chatModelBlockReason(vendor, p.model)
  })
}
export const KEY_ORDER_NOTE='多把 Key 按「备用先用、主号兜底」排队，失败自动换下一把；聊天/聚合/生图/语音/听觉/拉模型/试连通都是这个顺序。'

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
    if (!vendorAllowsChat(v)) continue
    for (const m of Array.isArray(v.models) ? v.models : []) {
      if (!m || !m.selected || m.hidden) continue
      const id = vendorModelProfileId(v.id, m.id)
      const old = previous.get(id)
      picked.push({
        ...(old || {}),
        id,
        name: str(v.modelOverrides?.[m.id]?.displayName) || str(m.name) || m.id,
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
    if (!v || v.enabled === false || v.hidden === true) continue
    for (const k of orderedKeys(normalizeKeys(v.keys))) {
      const value=v.providerType==='antigravity'?normalizeAntigravityToken(k?.value):k?.value
      if (!k || !value) continue
      out.push({ id: k.id, label: k.label, role: k.role, vendorId: v.id, vendorName: v.name, value })
    }
  }
  return out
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

// 新增/详情保存同一套校验（修36）：名称、地址必填且是 http(s)，
// 同名同地址不重复建；公网 http 带 Key 给警告（界面确认后才放行），
// 没填 Key 也明示（可先建后填，但拉模型/聊天用不了）。
export function validateVendorDraft({ name='', endpoint='', key='', vendors=[], excludeId='' }={}) {
  const errors=[], warnings=[]
  const cleanName=str(name), cleanEndpoint=str(endpoint).replace(/\/+$/,'')
  if(!cleanName)errors.push('请填写供应商名称。')
  let url=null
  if(!cleanEndpoint)errors.push('请填写 API Base URL。')
  else{
    try{url=new URL(cleanEndpoint)}catch{errors.push('请输入以 http:// 或 https:// 开头的有效地址。')}
    if(url&&!['http:','https:'].includes(url.protocol))errors.push('请输入以 http:// 或 https:// 开头的有效地址。')
  }
  const others=(Array.isArray(vendors)?vendors:[]).filter(v=>v&&v.id!==excludeId)
  if(cleanName&&others.some(v=>str(v.name).toLowerCase()===cleanName.toLowerCase()
    &&str(v.endpoint).replace(/\/+$/,'').toLowerCase()===cleanEndpoint.toLowerCase()))
    errors.push('已经有一家同名同地址的供应商，不用重复添加。')
  else if(cleanName&&others.some(v=>str(v.name).toLowerCase()===cleanName.toLowerCase()))
    warnings.push('已有同名供应商，列表里会分不清是哪家。')
  if(url&&url.protocol==='http:'&&str(key)&&!localGatewayHost(url.hostname))
    warnings.push('这是公网 http 地址，API Key 会明文发出去。确认这家只能用 http 再继续。')
  if(!str(key))warnings.push('还没填 API Key：可以先建，但拉模型和聊天要用得先填。')
  return { errors, warnings, name:cleanName, endpoint:cleanEndpoint }
}
