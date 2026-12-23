// 收件箱轮询退避：成功 12 秒一轮；失败/非 2xx 指数退避封顶 2 分钟，
// 不再离线时每 12 秒空打。hidden 时调用方跳过请求、按基础间隔再看。
export const INBOX_POLL_BASE_MS=12000
export const INBOX_POLL_MAX_MS=120000
export function nextInboxPollDelay(failures){
  const n=Math.max(0,Math.floor(Number(failures)||0))
  return Math.min(INBOX_POLL_MAX_MS,INBOX_POLL_BASE_MS*Math.pow(2,n))
}
