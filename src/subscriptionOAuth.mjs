// 订阅账号「网页登录」：GitHub 上 Kelivo / Codex CLI / Claude Code CLI 的公开做法。
// 只放官方公开的 OAuth 端点与开源实现里公开的参数，不硬编码任何来路不明的中转站。
//
// Android 通过系统浏览器打开 Codex 的公开 CLI 授权。官方 localhost 回调用
// 本机短时监听接收；若端口不可用，可在同一个 PKCE 尝试中粘贴回调或授权码。
//
// 边界（如实说明）：ChatGPT Plus / Claude Pro / Grok 这类「网页订阅」不是 API Key，
// 授权后拿到的是 OAuth 令牌，对应后端协议不是标准 /v1/chat/completions；
// 纯前端要把订阅额度稳定用于聊天仍需一层协议适配 / 兼容网关。

const str = (v) => String(v ?? '')

export const GATEWAY_REFERENCES = [
  { name: 'Kelivo（Flutter 客户端，Accounts 页登录 ChatGPT / Grok / Kimi Code 账号）', url: 'https://github.com/ShuYI-RE/Kelivo' },
  { name: 'CLIProxyAPI（把 Codex / Claude Code / Grok CLI 的 OAuth 登录转成兼容端点）', url: 'https://github.com/router-for-me/CLIProxyAPI' },
]

export const OAUTH_PROFILES = {
  gpt: {
    channelId: 'gpt',
    label: 'ChatGPT / Codex 订阅',
    flow: 'pkce',
    authorizeUrl: 'https://auth.openai.com/oauth/authorize',
    tokenUrl: 'https://auth.openai.com/oauth/token',
    clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
    redirectUri: 'http://localhost:1455/auth/callback',
    scope: 'openid profile email offline_access api.connectors.read api.connectors.invoke',
    // 官方 CLI 注册的回调：短时本地监听，仅接受本次状态值。
    callbackPrefixes: ['http://localhost:1455/auth/callback'],
    callbackHint: '浏览器授权后切回栖间。若浏览器未连上本地回调，可手动粘贴回调地址。',
    note: '取自开源 Codex OAuth 实现；client_id / 回调地址可能随官方 CLI 变更。',
  },
  claude: {
    channelId: 'claude',
    label: 'Claude Pro / Max 订阅',
    flow: 'legacy',
    tokenUrl: 'https://api.anthropic.com/v1/oauth/token',
    clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
    note: '不提供第三方 Claude.ai 登录；保留既有账号记录。',
  },
  grok: {
    channelId: 'grok',
    tokenUrl: 'https://auth.x.ai/oauth2/token',
    clientId: 'b1a00492-073a-47ea-816f-4c329264a828',
    label: 'Grok / X 订阅',
    flow: 'device',
    note: '使用现有 Grok CLI 设备码，不把网页登录页当成授权接口。',
  },
}

export function oauthProfile(channelId) {
  return OAUTH_PROFILES[str(channelId)] || null
}

export function oauthLoginUrl(channelId) {
  const p = oauthProfile(channelId)
  return p ? (p.authorizeUrl || p.loginUrl || '') : ''
}

function base64url(bytes) {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// PKCE：浏览器 Web Crypto 生成 verifier / challenge / state。
export async function makePkce() {
  const random = (n) => crypto.getRandomValues(new Uint8Array(n))
  const verifier = base64url(random(32))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return {
    verifier,
    challenge: base64url(new Uint8Array(digest)),
    state: base64url(random(16)),
  }
}

export function buildAuthorizeUrl(channelId, opts = {}) {
  const p = oauthProfile(channelId)
  if (!p || p.flow !== 'pkce') return ''
  const u = new URL(p.authorizeUrl)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', str(opts.clientId) || p.clientId)
  u.searchParams.set('redirect_uri', p.redirectUri)
  u.searchParams.set('scope', p.scope)
  u.searchParams.set('code_challenge', str(opts.codeChallenge))
  u.searchParams.set('code_challenge_method', 'S256')
  u.searchParams.set('state', str(opts.state))
  u.searchParams.set('id_token_add_organizations', 'true')
  u.searchParams.set('codex_cli_simplified_flow', 'true')
  return u.toString()
}

// 交给 Android 系统浏览器或手动回调的一次性 PKCE 配置。
export function buildLoginConfig(channelId, pkce = {}) {
  const p = oauthProfile(channelId)
  if (!p || p.flow !== 'pkce') return null
  const cfg = {
    channelId,
    url: buildAuthorizeUrl(channelId, { codeChallenge: str(pkce.challenge), state: str(pkce.state) }),
    callbackPrefixes: [...p.callbackPrefixes],
    state: str(pkce.state),
    tokenUrl: p.tokenUrl,
    tokenBody: {
      grant_type: 'authorization_code',
      client_id: p.clientId,
      redirect_uri: p.redirectUri,
      code_verifier: str(pkce.verifier),
    },
    tokenHeaders: {},
  }
  return cfg.url ? cfg : null
}

// 授权码 → 令牌。浏览器直连官方 token 接口会被 CORS 拦住；
// Android 走原生 HttpURLConnection（MainActivity），服务端仍保留这个代发函数。
export async function exchangeOAuthCode({ channelId, code, codeVerifier, fetchImpl = fetch }) {
  const p = oauthProfile(channelId)
  if (!p || p.flow !== 'pkce') throw new Error('这个渠道不支持授权码换取令牌。')
  const c = str(code), v = str(codeVerifier)
  if (!/^[A-Za-z0-9._~-]{8,1024}$/.test(c) || !/^[A-Za-z0-9._~-]{43,128}$/.test(v)) {
    throw new Error('缺少有效的授权码或 PKCE verifier，请重新点「打开登录页」。')
  }
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code: c, code_verifier: v,
    client_id: p.clientId, redirect_uri: p.redirectUri,
  })
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
  const r = await fetchImpl(p.tokenUrl, { method: 'POST', headers, body: body.toString(), redirect: 'error', signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw new Error('官方令牌接口返回 HTTP ' + r.status)
  const data = await r.json().catch(()=>null)
  const token = str(data?.access_token)
  if (!token) throw new Error('令牌接口没有返回 access_token')
  return { token, refreshToken: str(data?.refresh_token), expiresIn: Number(data?.expires_in || 0), idToken: str(data?.id_token) }
}

export function refreshTokenRequest(channelId, refreshToken) {
  const profile = oauthProfile(channelId)
  if (!profile?.clientId || !profile.tokenUrl) throw new Error('这个账号暂不支持自动续期')
  if (!str(refreshToken)) throw new Error('缺少续期凭证，请重新登录')
  const params = { grant_type: 'refresh_token', client_id: profile.clientId, refresh_token: str(refreshToken) }
  const claude = channelId === 'claude'
  const headers = { Accept: 'application/json', 'Content-Type': claude ? 'application/json' : 'application/x-www-form-urlencoded' }
  if (claude) {
    headers['anthropic-beta'] = 'oauth-2025-04-20'
    headers['User-Agent'] = 'anthropic-sdk-typescript/0.68.0 userOAuthProvider'
  }
  return { url: profile.tokenUrl, headers, body: claude ? JSON.stringify(params) : new URLSearchParams(params).toString() }
}

export function looksLikeToken(v) {
  const s = str(v)
  return /^(sk-|xai-|eyJ[A-Za-z0-9_-]{6,})/.test(s) && !/\s/.test(s) && s.length >= 16
}

// Manual fallback is a one-time code for the current PKCE attempt, not an access-token importer.
export function parseOAuthCallback(raw, expectedState = '') {
  const text = str(raw).trim()
  const error = message=>({ok:false,error:message})
  if (!expectedState || !text || text.length>4096) return error('没有有效登录尝试或回调为空')
  if (looksLikeToken(text)) return error('请粘贴授权码，而不是访问令牌')
  const isCode = value=>/^[A-Za-z0-9._~-]{8,1024}$/.test(value || '')
  if (isCode(text)) return {ok:true,code:text,state:''}
  let url
  try { url = new URL(text) } catch { return error('请粘贴授权码或浏览器完整回调地址') }
  const query = new URLSearchParams(url.search)
  url.search = ''
  if (url.href!==OAUTH_PROFILES.gpt.redirectUri || text.includes('#')) return error('不是官方 localhost 回调地址')
  if (query.getAll('state').length!==1 || query.get('state')!==expectedState) return error('state 校验失败，请使用本次回调')
  if (query.has('error')) return error('授权被拒绝或取消，请重新登录')
  const code = query.get('code')
  if (query.getAll('code').length!==1 || !isCode(code)) return error('地址中没有有效授权码')
  return {ok:true,code,state:expectedState}
}

/** 解析 JWT 的 payload（不校验签名）；失败返回 null。 */
export function decodeJwtPayload(token) {
  try {
    const part = String(token || '').split('.')[1]
    if (!part) return null
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - base64.length % 4) % 4)
    let text
    if (typeof atob === 'function') text = atob(padded)
    else text = Buffer.from(padded, 'base64').toString('binary')
    const bytes = Uint8Array.from(text, c => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch { return null }
}

/** ChatGPT 的 Codex 接口要求 chatgpt-account-id；从 id_token 里取。 */
export function chatGptAccountIdFromToken(token) {
  const payload = decodeJwtPayload(token)
  const auth = payload && payload['https://api.openai.com/auth']
  return String(auth?.chatgpt_account_id || payload?.chatgpt_account_id || '')
}
