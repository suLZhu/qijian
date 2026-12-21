import {upstreamErrorBody,readHttpErrorDetail} from './chatHttpError.mjs'
import { performSubscriptionLogin } from './subscriptionLogin.mjs'
import { exchangeOAuthCode, refreshTokenRequest } from './subscriptionOAuth.mjs'
import { codexImageOutputOptions } from './imageOutputOptions.mjs'
import { CODEX_CLIENT_VERSION, CODEX_CLIENT_USER_AGENT } from './codexClientVersion.mjs'

const result = (status, data) => ({ status, data })

async function login(b, subscriptionFetch) {
  try {
    const credentials = await performSubscriptionLogin({
      endpoint: b.endpoint, loginPath: b.loginPath, tokenPath: b.tokenPath,
      username: b.username, password: b.password, fetchImpl: subscriptionFetch,
    })
    return result(200, credentials)
  } catch (error) {
    return result(502, { error: error?.message || '订阅号登录失败' })
  }
}

async function exchange(b, subscriptionFetch) {
  try {
    const credentials = await exchangeOAuthCode({
      channelId: b.channelId, code: b.code, codeVerifier: b.codeVerifier,
      fetchImpl: subscriptionFetch,
    })
    return result(200, credentials)
  } catch (error) {
    return result(502, { error: error?.message || '授权码换令牌失败' })
  }
}

async function refresh(b, subscriptionFetch) {
  try {
    const { channelId, refreshToken } = b
    const request = refreshTokenRequest(channelId, refreshToken)
    const upstream = await subscriptionFetch(request.url, { method: 'POST', headers: request.headers, body: request.body, signal: AbortSignal.timeout(15000) })
    const data = await upstream.json().catch(() => null)
    if (!upstream.ok || !data?.access_token) return result(502, { error: '订阅续期失败 · ' + (data?.error || 'HTTP ' + upstream.status) })
    return result(200, { access_token: data.access_token, refresh_token: data.refresh_token, expires_in: data.expires_in })
  } catch (error) {
    return result(502, { error: error.message || '订阅续期失败' })
  }
}

async function codexModels(b, subscriptionFetch) {
  try {
    const token = String(b.token || '').trim()
    if (!token) return result(400, { error: '缺少订阅令牌' })
    const accountId = String(b.accountId || '').trim()
    const headers = {
      Authorization: 'Bearer ' + token,
      originator: 'codex_cli_rs',
      'User-Agent': CODEX_CLIENT_USER_AGENT,
      Accept: 'application/json',
    }
    if (accountId) headers['chatgpt-account-id'] = accountId
    const upstream = await subscriptionFetch('https://chatgpt.com/backend-api/codex/models?client_version=' + CODEX_CLIENT_VERSION, {
      headers, redirect: 'error', signal: AbortSignal.timeout(15000),
    })
    const text = await upstream.text()
    if (!upstream.ok) {
      return result(502, { error: 'Codex 模型目录 HTTP ' + upstream.status + (text ? ' · ' + text.slice(0, 180) : '') })
    }
    let data
    try { data = JSON.parse(text) } catch { return result(502, { error: 'Codex 模型目录返回的不是 JSON' }) }
    const rows = Array.isArray(data?.models) ? data.models : Array.isArray(data?.data) ? data.data : []
    const models = rows
      .filter(row => row && typeof row === 'object')
      .map(row => ({
        id: String(row.slug || row.id || '').trim(),
        visibility: String(row.visibility || '').trim().toLowerCase(),
        priority: Number.isFinite(Number(row.priority)) ? Number(row.priority) : Number.MAX_SAFE_INTEGER,
      }))
      .filter(row => row.id && row.visibility !== 'hide' && row.visibility !== 'hidden')
      .sort((a, b2) => a.priority - b2.priority || a.id.localeCompare(b2.id))
    if (!models.length) return result(502, { error: 'Codex 模型目录没有返回可用模型' })
    return result(200, { models: models.map(row => row.id) })
  } catch (error) {
    const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求超时' : (error?.cause?.code || error?.message || '请求失败')
    return result(502, { error: '无法连接 Codex 模型目录：' + msg })
  }
}

async function startDeviceLogin(b, subscriptionFetch) {
  try {
    if (String(b.channel || '') !== 'grok') return result(400, { error: '这个渠道不支持设备码' })
    const form = new URLSearchParams({
      client_id: 'b1a00492-073a-47ea-816f-4c329264a828',
      scope: 'openid profile email offline_access grok-cli:access api:access',
    })
    const upstream = await subscriptionFetch('https://auth.x.ai/oauth2/device/code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: form.toString(), redirect: 'error', signal: AbortSignal.timeout(15000),
    })
    const text = await upstream.text()
    let data
    try { data = JSON.parse(text) } catch { data = {} }
    if (!upstream.ok) return result(502, { error: 'xAI 设备码 HTTP ' + upstream.status + (text ? ' · ' + text.slice(0, 180) : '') })
    if (!data.device_code || !data.user_code) return result(502, { error: 'xAI 没有返回设备码' })
    return result(200, data)
  } catch (error) {
    const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求超时' : (error?.cause?.code || error?.message || '请求失败')
    return result(502, { error: '无法连接 xAI：' + msg })
  }
}

async function pollDeviceLogin(b, subscriptionFetch) {
  try {
    if (String(b.channel || '') !== 'grok') return result(400, { error: '这个渠道不支持设备码' })
    const deviceCode = String(b.deviceCode || '').trim()
    if (!deviceCode) return result(400, { error: '缺少设备码' })
    const form = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: 'b1a00492-073a-47ea-816f-4c329264a828',
      device_code: deviceCode,
    })
    const upstream = await subscriptionFetch('https://auth.x.ai/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: form.toString(), redirect: 'error', signal: AbortSignal.timeout(15000),
    })
    const text = await upstream.text()
    let data
    try { data = JSON.parse(text) } catch { data = {} }
    return result(upstream.status, data.error ? data : { ...data, status: upstream.status })
  } catch (error) {
    const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求超时' : (error?.cause?.code || error?.message || '请求失败')
    return result(502, { error: '无法连接 xAI：' + msg })
  }
}

async function claudeModels(b, subscriptionFetch) {
  try {
    const token = String(b.token || '').trim()
    if (!token) return result(400, { error: '缺少订阅令牌' })
    const betas = [
      'claude-code-20250219', 'oauth-2025-04-20', 'interleaved-thinking-2025-05-14',
      'redact-thinking-2026-02-12', 'context-management-2025-06-27',
      'prompt-caching-scope-2026-01-05', 'mid-conversation-system-2026-04-07',
      'advanced-tool-use-2025-11-20', 'effort-2025-11-24', 'extended-cache-ttl-2025-04-11',
    ].join(',')
    const upstream = await subscriptionFetch('https://api.anthropic.com/v1/models?limit=1000', {
      headers: {
        Authorization: 'Bearer ' + token,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': betas,
        'anthropic-dangerous-direct-browser-access': 'true',
        'User-Agent': 'claude-cli/2.1.280 (external, cli)',
        'x-app': 'cli',
        Accept: 'application/json',
      },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    })
    const text = await upstream.text()
    if (!upstream.ok) return result(502, { error: 'Claude 模型目录 HTTP ' + upstream.status + (text ? ' · ' + text.slice(0, 180) : '') })
    let data
    try { data = JSON.parse(text) } catch { return result(502, { error: 'Claude 模型目录返回的不是 JSON' }) }
    const rows = Array.isArray(data?.data) ? data.data : []
    const ids = rows.map(row => String(row?.id || '').trim()).filter(Boolean)
    if (!ids.length) return result(502, { error: 'Claude 模型目录没有返回可用模型' })
    return result(200, { models: ids })
  } catch (error) {
    const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求超时' : (error?.cause?.code || error?.message || '请求失败')
    return result(502, { error: '无法连接 Claude 模型目录：' + msg })
  }
}

async function grokModels(b, subscriptionFetch) {
  try {
    const token = String(b.token || '').trim()
    if (!token) return result(400, { error: '缺少订阅令牌' })
    const headers = {
      Authorization: 'Bearer ' + token,
      'X-XAI-Token-Auth': 'xai-grok-cli',
      Accept: 'application/json',
      'User-Agent': 'qijian/2.2',
    }
    const urls = ['https://cli-chat-proxy.grok.com/v1/models-v2', 'https://api.x.ai/v1/models']
    const results = await Promise.all(urls.map(async target => {
      try {
        const r = await subscriptionFetch(target, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) })
        const text = await r.text()
        if (!r.ok) return { ok: false, error: 'HTTP ' + r.status + (text ? ' · ' + text.slice(0, 120) : '') }
        return { ok: true, data: JSON.parse(text) }
      } catch (error) { return { ok: false, error: error?.message || '请求失败' } }
    }))
    const ids = new Set()
    for (const result of results) {
      if (!result.ok) continue
      const rows = Array.isArray(result.data?.data) ? result.data.data : []
      for (const row of rows) {
        if (!row) continue
        if (typeof row === 'string') { ids.add(row); continue }
        if (row.hidden === true) continue
        const id = String(row.id || row.model || row.modelId || row.slug || '').trim()
        if (id) ids.add(id)
      }
    }
    if (!ids.size) {
      const reason = results.find(r => !r.ok)?.error || '没有返回可用模型'
      return result(502, { error: 'Grok 模型目录：' + reason })
    }
    return result(200, { models: [...ids] })
  } catch (error) {
    const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求超时' : (error?.cause?.code || error?.message || '请求失败')
    return result(502, { error: '无法连接 Grok 模型目录：' + msg })
  }
}

const quotaEndpoint=channelId=>({
  gpt:'https://chatgpt.com/backend-api/wham/usage',
  grok:'https://cli-chat-proxy.grok.com/v1/billing?format=credits',
  claude:'https://api.anthropic.com/api/oauth/usage',
})[channelId]

async function checkSubscriptionProxy({channelId},subscriptionFetch){
  const target=['gpt','claude','grok'].includes(channelId)?quotaEndpoint(channelId):''
  if(!target)return result(400,{error:'未知订阅渠道'})
  try{
    // Fixed known endpoint through the actual subscription transport. No
    // account credential, user-supplied address, or inference request.
    const response=await subscriptionFetch(target,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(8000)})
    if(response.status===407)return result(502,{error:'订阅代理要求认证，请检查代理配置'})
    if(response.status>=500)return result(502,{error:'订阅通道暂不可用（HTTP '+response.status+'）'})
    return result(200,{reachable:true,status:response.status})
  }catch(error){
    const message=String(error?.message||'')
    if(/未.{0,10}配置.{0,10}代理|代理.{0,9}未配置|proxy is not configured/.test(message))return result(502,{error:'没有配置订阅代理，请检查 Android 系统代理或自建服务设置'})
    if(/格式无效|仅支持 HTTP\/HTTPS/.test(message))return result(502,{error:'代理地址无效，请检查代理配置'})
    return result(502,{error:'无法通过订阅代理连通，请检查代理地址和网络'})
  }
}

async function quota({ channelId, token, accountId }, subscriptionFetch) {
  const codex = channelId === 'gpt'
  const grok = channelId === 'grok'
  if (!codex && !grok && channelId !== 'claude') return result(200, { windows: [] })
  if (!token) return result(400, { error: '请重新登录订阅账号' })
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/json' }
  if (codex && accountId) headers['chatgpt-account-id'] = accountId
  if (grok) headers['X-XAI-Token-Auth'] = 'xai-grok-cli'
  if (channelId === 'claude') headers['anthropic-beta'] = 'oauth-2025-04-20'
  try {
    const url=quotaEndpoint(channelId)
    const response = await subscriptionFetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) })
    if (!response.ok) return result([401,403].includes(response.status)?response.status:502, { error: '额度接口返回 HTTP ' + response.status })
    const data = await response.json()
    const entries = codex
      ? [['主额度', data?.rate_limit?.primary_window], ['次额度', data?.rate_limit?.secondary_window]]
      : grok ? [(()=>{const c=data?.config||{};const val=x=>Number.isFinite(x?.val)?x.val:Number.isFinite(x)?x:NaN
          // proto3 省略零值：本期零用量时 creditUsagePercent 整字段缺失，按 0 已用读，不许整条丢弃。
          let used=Number.isFinite(c.creditUsagePercent)?c.creditUsagePercent:NaN
          if(!Number.isFinite(used)&&val(c.monthlyLimit)>0&&Number.isFinite(val(c.used)))used=val(c.used)/val(c.monthlyLimit)*100
          if(!Number.isFinite(used)&&c.currentPeriod)used=0
          const weekly=String(c.currentPeriod?.type||'').includes('WEEK')
          return [weekly?'每周限额':'本期额度',{utilization:used,resets_at:c.currentPeriod?.end||c.billingPeriodEnd}]})()]
      : [['5 小时', data?.five_hour], ['7 天', data?.seven_day]]
    const windows = []
    for (const [label, entry] of entries) {
      const used = codex ? entry?.used_percent : entry?.utilization
      // used>100 是超额用满，clamp 显示剩余 0，不整条丢弃冒充没数据。
      if (!Number.isFinite(used) || used < 0) continue
      const reset = codex ? (Number.isFinite(entry.reset_at) && entry.reset_at > 0 ? entry.reset_at * 1000 : NaN) : Date.parse(entry.resets_at)
      const seconds=entry.limit_window_seconds
      const title=codex&&seconds===18000?'5 小时':codex&&seconds===604800?'每周':label
      windows.push({ label:title, remaining: Math.max(0, 100 - used), reset: Number.isFinite(reset) && Math.abs(reset) <= 8.64e15 ? new Date(reset).toISOString() : null })
    }
    // 已知渠道一个窗口都没解析出来 = 接口形状变了/数据坏了，不报成功。
    if (!windows.length) return result(502, { error: '额度接口没有返回可解析的用量窗口' })
    return result(200, { windows })
  } catch (error) { return result(502, { error: error.message || '查询额度失败' }) }
}

// Codex Images: fixed upstream destination and JSON protocol; never forward secrets in errors.
async function codexImage(b, subscriptionFetch) {
  const token = typeof b.token === 'string' ? b.token.trim() : ''
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : ''
  const accountId = typeof b.accountId === 'string' ? b.accountId.trim() : ''
  const model = typeof b.model === 'string' ? b.model.trim() : ''
  if (!token || token.length > 8192) return result(400, {error:'订阅登录已失效，请重新登录'})
  if (!prompt || prompt.length > 32000) return result(400, {error:'生图描述需为 1 至 32000 字'})
  if (model !== 'gpt-image-2') return result(400, {error:'当前订阅生图模型不受支持'})
  const imageOptions=codexImageOutputOptions(b)
  if(!imageOptions)return result(400,{error:'不支持的订阅生图比例或画质'})
  const headers = {Authorization:'Bearer '+token, originator:'codex_cli_rs', 'User-Agent':'codex_cli_rs/0.167.1 (Qijian Android)', 'Content-Type':'application/json', Accept:'application/json'}
  if (accountId) headers['chatgpt-account-id'] = accountId
  try {
    const response = await subscriptionFetch('https://chatgpt.com/backend-api/codex/images/generations', {method:'POST',headers,body:JSON.stringify({model,prompt,...imageOptions}),redirect:'error',signal:AbortSignal.timeout(300000),timeoutMs:300000})
    if (!response.ok) return result(response.status,upstreamErrorBody(response.status,await readHttpErrorDetail(response),{label:'订阅生图接口',secrets:[token]}))
    const data=await response.json()
    const image=data?.data?.[0]?.b64_json
    if(typeof image!=='string'||image.length<4||image.length>16*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(image))return result(502,{error:'订阅接口没有返回可用图片'})
    return result(200,{data:[{b64_json:image}]})
  } catch(error) { return result(502,{error:error?.name==='AbortError'||error?.name==='TimeoutError'?'订阅生图请求中断或超时':'订阅生图网络请求失败'}) }
}

export const subscriptionOperations = new Map([
  ['/api/subscription/codex-image', codexImage],
  ['/api/subscription/quota', quota],
  ['/api/subscription/proxy-check', checkSubscriptionProxy],
  ['/api/subscription/login', login],
  ['/api/subscription/oauth/exchange', exchange],
  ['/api/subscription/oauth/refresh', refresh],
  ['/api/codex/models', codexModels],
  ['/api/oauth/device/start', startDeviceLogin],
  ['/api/oauth/device/poll', pollDeviceLogin],
  ['/api/claude/models', claudeModels],
  ['/api/grok/models', grokModels],
])
