// 订阅令牌聊天链路续期：聊天前发现令牌过期/将过期就先续，不等 401。
// 纯逻辑 + 注入 post，便于测试；真正的持久化由调用方完成。
export function subscriptionNeedsRefresh(account, now = Date.now()) {
  if (!account?.loggedIn || !account?.refreshToken) return false
  const expiry = Date.parse(account.tokenExpiresAt || '')
  return !Number.isFinite(expiry) || expiry <= now + 60_000
}

const inflight = new Map()
export async function refreshSubscriptionToken(account, post, signal) {
  if (!account?.refreshToken) throw new Error('缺少续期凭证，请重新登录')
  const key = account.id || account.channelId
  if (inflight.has(key)) return inflight.get(key)
  const job = (async () => {
    const response = await post('/api/subscription/oauth/refresh',
      { channelId: account.channelId, refreshToken: account.refreshToken }, signal)
    if (!response?.access_token || response.error) throw new Error(response?.error || '订阅续期失败，请重新登录')
    return {
      token: String(response.access_token),
      refreshToken: String(response.refresh_token || account.refreshToken),
      tokenExpiresAt: Number(response.expires_in) > 0
        ? new Date(Date.now() + Number(response.expires_in) * 1000).toISOString() : account.tokenExpiresAt || '',
    }
  })()
  inflight.set(key, job)
  try { return await job } finally { inflight.delete(key) }
}
