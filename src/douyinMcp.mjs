// 抖音只读接入：抖音开放平台官方 OAuth（网站/移动应用），不是 CLI。
// CLI 的搜索/投稿/评论已被平台回收、底层接口不公开，手机里复刻不了；
// 发布/评论官方只给党政机关等主体，个人账号没有通道，所以这里只挂只读工具，
// 不挂假的发布/评论工具。凭证与 token 只存本机 localStorage，不进备份、不进日志。
import { directModelFetch } from './nativeSystem.mjs'
import {centralSet,centralRemove,centralAssertNoLeftover} from './centralWriteGate.mjs'

export const DOUYIN_MCP_URL = 'https://open.douyin.com'
export const DOUYIN_SCOPES = ['user_info', 'video.list', 'aweme.dy.video_search']
const AUTH_KEY = 'ai-home.douyin.auth'
const readTools = new Set(['douyin_user_info', 'douyin_my_videos', 'douyin_search_videos'])
export const isDouyinAllowedTool = name => readTools.has(String(name || ''))

const store = () => { try { return globalThis.localStorage || null } catch { return null } }
export function readDouyinAuth(storage = store()) {
  try {
    const raw = storage?.getItem(AUTH_KEY)
    const data = raw ? JSON.parse(raw) : null
    return data && typeof data === 'object' ? data : null
  } catch { return null }
}
function writeDouyinAuth(data, storage = store()) {
  if (!storage) throw new Error('本机存储不可用，抖音授权无法保存')
  // journal 禁写（rescan 82c0 P1-2）：授权 token 写/删都是凭证类
  // 写入，恢复未完成期间不落盘拼代，明示抛错不假装已连接/已断开。
  centralAssertNoLeftover(storage, data ? '抖音授权保存' : '抖音授权删除')
  if (data) centralSet(storage,AUTH_KEY, JSON.stringify(data))
  else centralRemove(storage,AUTH_KEY)
}
export const douyinLinked = (storage) => {
  const auth = readDouyinAuth(storage)
  return Boolean(auth?.accessToken && auth?.openId)
}
export function douyinStatus(storage, now = Date.now()) {
  const auth = readDouyinAuth(storage)
  if (!auth) return { linked: false }
  return {
    linked: douyinLinked(storage),
    clientKey: auth.clientKey || '',
    redirectUri: auth.redirectUri || '',
    scope: auth.scope || '',
    expiresAt: auth.expiresAt || 0,
    refreshExpiresAt: auth.refreshExpiresAt || 0,
    expired: Boolean(auth.expiresAt && auth.expiresAt <= now),
    refreshExpired: Boolean(auth.refreshExpiresAt && auth.refreshExpiresAt <= now),
  }
}
export const disconnectDouyin = (storage) => writeDouyinAuth(null, storage)

export function douyinAuthorizeUrl({ clientKey, redirectUri, state = 'qijian' } = {}) {
  const key = String(clientKey || '').trim()
  const redirect = String(redirectUri || '').trim()
  if (!key) throw new Error('请先填抖音开放平台应用的 ClientKey')
  if (!/^https:\/\//i.test(redirect)) throw new Error('回调地址必须是 https:// 开头，且要和开放平台里配置的一致')
  const query = new URLSearchParams({
    client_key: key,
    response_type: 'code',
    scope: DOUYIN_SCOPES.join(','),
    redirect_uri: redirect,
    state: String(state || 'qijian'),
  })
  return 'https://open.douyin.com/platform/oauth/connect/?' + query.toString()
}

// 用户可能粘贴整个回调 URL，也可能只粘 code；两种都认。
export function extractDouyinCode(input) {
  const raw = String(input || '').trim()
  if (!raw) return ''
  try {
    const url = new URL(raw)
    return url.searchParams.get('code') || ''
  } catch {
    const match = raw.match(/[?&]code=([^&\s]+)/)
    return match ? decodeURIComponent(match[1]) : raw
  }
}

async function douyinRequest(path, { method = 'POST', form, query, headers = {}, fetchImpl } = {}) {
  const url = 'https://open.douyin.com' + path + (query ? '?' + new URLSearchParams(query).toString() : '')
  const init = { method, headers: { ...headers } }
  if (form) {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded'
    init.body = new URLSearchParams(form).toString()
  }
  const fetchFn = fetchImpl || directModelFetch
  let response
  try {
    response = await fetchFn(url, init)
  } catch (error) {
    throw new Error('连接抖音开放平台失败：' + (error?.message || '网络错误'))
  }
  const text = await response.text()
  let payload
  try { payload = JSON.parse(text) } catch { throw new Error('抖音接口返回了无法解析的内容（HTTP ' + response.status + '）') }
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {}
  const errorCode = data.error_code ?? payload?.err_no ?? 0
  if (errorCode) {
    const description = data.description || payload?.err_msg || payload?.message || ''
    const hint = errorCode === 10007 ? '（授权码 10 分钟内有效且只能用一次，请重新打开授权页拿新 code）'
      : errorCode === 10010 ? '（refresh_token 已过期，请重新授权）' : ''
    throw new Error('抖音接口报错 ' + errorCode + (description ? '：' + description : '') + hint)
  }
  if (response.status < 200 || response.status >= 300)
    throw new Error('抖音接口 HTTP ' + response.status + (payload?.message ? '：' + payload.message : ''))
  return data
}

function saveTokens(auth, data, now = Date.now()) {
  const next = {
    ...auth,
    accessToken: data.access_token || auth.accessToken || '',
    refreshToken: data.refresh_token || auth.refreshToken || '',
    openId: data.open_id || auth.openId || '',
    scope: data.scope || auth.scope || '',
    expiresAt: data.expires_in ? now + Number(data.expires_in) * 1000 : auth.expiresAt || 0,
    refreshExpiresAt: data.refresh_expires_in ? now + Number(data.refresh_expires_in) * 1000 : auth.refreshExpiresAt || 0,
    updatedAt: now,
  }
  if (!next.accessToken || !next.openId) throw new Error('抖音授权响应缺少 access_token/open_id，未保存')
  return next
}

export async function exchangeDouyinCode({ clientKey, clientSecret, redirectUri, code } = {}, { fetchImpl, storage, now } = {}) {
  const key = String(clientKey || '').trim()
  const secret = String(clientSecret || '').trim()
  const redirect = String(redirectUri || '').trim()
  const authCode = extractDouyinCode(code)
  if (!key) throw new Error('请先填 ClientKey')
  if (!secret) throw new Error('请先填 ClientSecret')
  if (!/^https:\/\//i.test(redirect)) throw new Error('回调地址必须是 https:// 开头，且要和开放平台里配置的一致')
  if (!authCode) throw new Error('请粘贴授权回调里的 code（或整个回调链接）')
  const data = await douyinRequest('/oauth/access_token/', {
    fetchImpl,
    form: { client_key: key, client_secret: secret, code: authCode, grant_type: 'authorization_code' },
  })
  const auth = saveTokens({ clientKey: key, clientSecret: secret, redirectUri: redirect }, data, now)
  writeDouyinAuth(auth, storage ?? store())
  return douyinStatus(storage ?? store(), now)
}

export async function refreshDouyinToken({ fetchImpl, storage, now = Date.now() } = {}) {
  const target = storage ?? store()
  const auth = readDouyinAuth(target)
  if (!auth?.refreshToken || !auth?.clientKey) throw new Error('抖音尚未授权，请先在 MCP 设置里连接抖音')
  const data = await douyinRequest('/oauth/refresh_token/', {
    fetchImpl,
    form: { client_key: auth.clientKey, grant_type: 'refresh_token', refresh_token: auth.refreshToken },
  })
  const next = saveTokens(auth, data, now)
  writeDouyinAuth(next, target)
  return next
}

// access_token 15 天、refresh_token 30 天：临近过期自动刷新，刷新失败如实报错不装连通。
async function freshAuth({ fetchImpl, storage, now = Date.now() } = {}) {
  const target = storage ?? store()
  const auth = readDouyinAuth(target)
  if (!auth?.accessToken || !auth?.openId) throw new Error('抖音尚未授权，请先在 MCP 设置里连接抖音')
  if (auth.expiresAt && auth.expiresAt - now < 24 * 3600 * 1000) {
    if (auth.refreshExpiresAt && auth.refreshExpiresAt <= now)
      throw new Error('抖音授权已过期（refresh_token 30 天到期），请在 MCP 设置里重新授权')
    return refreshDouyinToken({ fetchImpl, storage: target, now })
  }
  return auth
}

export const DOUYIN_TOOLS = [
  {
    name: 'douyin_user_info',
    description: '只读：看用户抖音账号的公开信息（昵称、头像、简介等，scope user_info）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'douyin_my_videos',
    description: '只读：列用户自己抖音账号发布的作品（标题、封面、发布时间等，scope video.list，需应用已申请该权限）。cursor 分页，count 每页条数。',
    inputSchema: {
      type: 'object',
      properties: {
        cursor: { type: 'integer', minimum: 0, description: '分页游标，第一页 0' },
        count: { type: 'integer', minimum: 1, maximum: 20, description: '每页条数，默认 10' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'douyin_search_videos',
    description: '只读：按关键词搜索抖音视频（scope aweme.dy.video_search，需应用已获批「抖音视频垂搜」权限；未获批会如实报错，不要假装搜到了）。发布/评论官方没给个人账号通道，没有这类工具。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', minLength: 1, description: '搜索关键词' },
        cursor: { type: 'integer', minimum: 0, description: '分页游标，第一页 0' },
        count: { type: 'integer', minimum: 1, maximum: 20, description: '每页条数，默认 10' },
        sort_type: { type: 'integer', enum: [0, 1, 2], description: '0 综合，1 最多点赞，2 最新发布' },
        publish_time: { type: 'integer', enum: [0, 1, 7, 180], description: '0 不限，1 一天内，7 七天内，180 半年内' },
      },
      required: ['keyword'],
      additionalProperties: false,
    },
  },
]

const clampCount = value => Math.min(20, Math.max(1, Number(value) || 10))
const clampCursor = value => Math.max(0, Number(value) || 0)

export async function callDouyinTool(name, args = {}, options = {}) {
  if (!isDouyinAllowedTool(name)) throw new Error('抖音该工具未开放（只读接入，没有发布/评论工具）')
  const auth = await freshAuth(options)
  if (name === 'douyin_user_info') {
    return douyinRequest('/oauth/userinfo/', {
      fetchImpl: options.fetchImpl,
      form: { open_id: auth.openId, access_token: auth.accessToken },
    })
  }
  if (name === 'douyin_my_videos') {
    return douyinRequest('/video/list/', {
      method: 'GET',
      fetchImpl: options.fetchImpl,
      query: {
        open_id: auth.openId,
        access_token: auth.accessToken,
        cursor: String(clampCursor(args.cursor)),
        count: String(clampCount(args.count)),
      },
    })
  }
  const keyword = String(args.keyword || '').trim()
  if (!keyword) throw new Error('请给搜索关键词')
  const query = {
    keyword,
    cursor: String(clampCursor(args.cursor)),
    count: String(clampCount(args.count)),
    device_id: '0',
    open_id: auth.openId,
  }
  if (args.sort_type !== undefined) query.sort_type = String(args.sort_type)
  if (args.publish_time !== undefined) query.publish_time = String(args.publish_time)
  try {
    return await douyinRequest('/dy_open_api/v1/search/video/', {
      method: 'GET',
      fetchImpl: options.fetchImpl,
      query,
      headers: { 'access-token': auth.accessToken, 'content-type': 'application/json' },
    })
  } catch (error) {
    throw new Error(error.message + '。若是权限类报错，说明应用还没获批「抖音视频垂搜」权限（aweme.dy.video_search），需在开放平台申请；用户信息和自己作品不受影响。')
  }
}

// 与 Notion/Gmail 同形的 MCP 客户端外壳：tools/list 给只读工具目录，
// tools/call 真调抖音开放平台；未授权时目录为空、调用如实报错。
export function createDouyinMcpClient(options = {}) {
  return {
    client: {
      async rpc(method, params, signal) {
        signal?.throwIfAborted()
        if (method === 'tools/list') {
          if (!douyinLinked(options.storage)) throw new Error('抖音尚未授权，请先在 MCP 设置里连接抖音')
          return { tools: DOUYIN_TOOLS }
        }
        if (method === 'tools/call') {
          const data = await callDouyinTool(params?.name, params?.arguments || {}, options)
          return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
        }
        throw new Error('抖音只读接入不支持 ' + method)
      },
      async close() {},
    },
  }
}
