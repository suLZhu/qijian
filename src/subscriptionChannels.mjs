// 订阅渠道目录：可授权渠道和只保留旧账号的渠道统一展示。
// 网页登录用官方 OAuth / 设备码流程（见 subscriptionOAuth.mjs）；凭据只落本机
// localStorage（'ai-home.subscriptions' 与 vendors.keys），不进云端快照。

const str = (v) => String(v ?? '').trim()

export const SUBSCRIPTION_STORAGE_KEY = 'ai-home.subscriptions'

// vendorId：复用已有内置供应商的 id，避免同一个渠道在「供应商」和「订阅账号」里
// 变成两套重复配置；内置表里没有的渠道用 'sub-' 前缀新建一条自定义供应商。
export const SUBSCRIPTION_CHANNELS = [
  {
    id: 'gpt', name: 'GPT / OpenAI', short: 'GPT', category: '订阅账号',
    aliases: ['gpt', 'openai', 'chatgpt', 'codex', 'o1', 'o3', 'gpt4o', 'gpt-4o', 'sora'],
    endpoint: 'https://api.openai.com/v1', vendorId: 'openai',
    hint: 'ChatGPT / Codex 订阅：官方账号授权后自动同步可用模型。', needsCompatibleUrl: false,
  },
  {
    id: 'grok', name: 'Grok / xAI', short: 'GR', category: '订阅账号',
    aliases: ['grok', 'xai', 'x.ai', 'grok-3', 'grok3', '马斯克'],
    endpoint: 'https://api.x.ai/v1', vendorId: 'sub-xai',
    hint: 'Grok / X 订阅：官方设备码登录后自动同步可用模型。', needsCompatibleUrl: false,
  },
  {
    id: 'claude', name: 'Claude / Anthropic', short: 'CL', category: '订阅账号',
    aliases: ['claude', 'anthropic', 'opus', 'sonnet', 'haiku', 'claude-code', '克劳德'],
    endpoint: '', vendorId: 'sub-anthropic',
    hint: '保留旧账号。第三方 App 新接入使用 Claude API Key，不使用 Claude 订阅额度。',
    needsCompatibleUrl: false,
  },
  {
    id: 'gemini', name: 'Gemini / Google', short: 'GM', category: '订阅账号',
    aliases: ['gemini', 'google', 'google one'],
    endpoint: '', vendorId: 'sub-gemini', needsCompatibleUrl: false,
    hint: '可用 Gemini API Key 接入；Google AI 订阅额度不会转到这里。',
  },
]

export function channelById(id) {
  return SUBSCRIPTION_CHANNELS.find((c) => c.id === str(id))
}

// 本机存储归一化：非法条目丢弃、字段补默认值、id 去重、模型清单限长。
// 已经从目录里删掉的渠道（Gemini / DeepSeek 等）在这里一并清掉。
export function normalizeSubscriptions(raw) {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const out = []
  for (const x of list) {
    if (!x || typeof x !== 'object' || typeof x.channelId !== 'string' || !x.channelId) continue
    const ch = channelById(x.channelId)
    if (!ch) continue
    let id = str(x.id) || 'sub-' + x.channelId
    if (seen.has(id)) id = id + '-' + out.length
    seen.add(id)
    const models = (v) => (Array.isArray(v) ? v : [])
      .filter((m) => typeof m === 'string' && m.trim())
      .map((m) => str(m)).slice(0, 200)
    const mode = x.loginMode === 'password' || x.loginMode === 'token' || x.loginMode === 'web'
      ? x.loginMode
      : (str(x.apiKey) ? 'token' : 'web')
    out.push({
      id,
      channelId: x.channelId,
      label: str(x.label) || ch.name,
      endpoint: str(x.endpoint) || ch.endpoint,
      apiPath: str(x.apiPath),
      modelsPath: str(x.modelsPath),
      apiKey: str(x.apiKey),
      // 默认「网页登录」；旧数据里只有 Key 的条目自动切到令牌方式。
      loginMode: mode,
      username: str(x.username),
      password: str(x.password),
      loginPath: str(x.loginPath),
      tokenPath: str(x.tokenPath),
      tokenSource: str(x.tokenSource),
      refreshToken: str(x.refreshToken),
      tokenExpiresAt: str(x.tokenExpiresAt),
      vendorId: str(x.vendorId) || ch.vendorId || ('sub-' + x.channelId),
      vendorKeyId: str(x.vendorKeyId),
      loggedIn: !!x.loggedIn,
      accountId: str(x.accountId),
      identity: str(x.identity).slice(0, 120),
      lastAuthAttempt: str(x.lastAuthAttempt).slice(0, 80),
      ...(x.channelId === 'grok' && str(x.mergedInto) && str(x.mergedInto) !== id ? { mergedInto: str(x.mergedInto) } : {}),
      modelSource: x.modelSource === 'account' || x.modelSource === 'candidate' ? x.modelSource : '',
      modelCount: Number.isFinite(Number(x.modelCount)) ? Math.max(0, Number(x.modelCount)) : 0,
      lastVerified: str(x.lastVerified),
      availableModels: models(x.availableModels),
      pickedModels: models(x.pickedModels),
      manualModels: models(x.manualModels),
    })
  }
  return out.map(account => {
    if (!account.mergedInto || out.some(owner => owner.id === account.mergedInto && owner.channelId === 'grok' && !owner.mergedInto)) return account
    const {mergedInto, ...visible} = account
    return visible
  })
}

export function blankSubscription(channel) {
  const ch = channelById(channel?.id) || channelById('gpt')
  return {
    id: 'account-' + Math.random().toString(36).slice(2, 10),
    channelId: ch.id,
    label: ch.name,
    endpoint: ch.endpoint,
    apiPath: '',
    modelsPath: '',
    apiKey: '',
    loginMode: 'web',
    username: '',
    password: '',
    loginPath: '',
    tokenPath: '',
    tokenSource: '',
    refreshToken: '',
    tokenExpiresAt: '',
    vendorId: ch.vendorId || ('sub-' + ch.id),
    vendorKeyId: '',
    loggedIn: false,
    accountId: '',
    modelSource: '',
    modelCount: 0,
    lastVerified: '',
    availableModels: [],
    pickedModels: [],
    manualModels: [],
  }
}

// 修32：过期要明说。token 过期且没 refreshToken = 需重新登录；
// 有 refreshToken = 待续期（下次用时自动续）；没过期记录按已登录。
export function subscriptionLoginState(account, now = Date.now()) {
  if (!account?.loggedIn) return { state: 'unauthorized', label: '未授权' }
  const raw = account.tokenExpiresAt
  const expires = typeof raw === 'number' ? raw : raw ? Date.parse(raw) : NaN
  if (Number.isFinite(expires) && expires <= now)
    return account.refreshToken
      ? { state: 'refresh-pending', label: '令牌待续期' }
      : { state: 'expired', label: '需重新登录' }
  return { state: 'logged-in', label: '已登录' }
}
