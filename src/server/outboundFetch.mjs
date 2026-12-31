import { ProxyAgent, Agent, fetch as httpFetch } from 'undici'
import {lookup} from 'node:dns'
import {assertPublicUrl,isPrivateIp} from '../webRead.mjs'
import { checkOutboundPolicy } from './outboundPolicy.mjs'
const direct = new Agent()
// Lookup runs at socket connection, not just before fetch: the validated address
// is the address returned to the connector. No credentialed model channel uses it.
const publicWeb = new Agent({connect:{lookup(host,options,callback){
  lookup(host,{all:true,verbatim:true},(error,rows)=>{
    if(error||!rows?.length||rows.some(row=>isPrivateIp(row.address)))
      return callback(new Error('公开网页 DNS 解析失败或指向内网'))
    const valid=rows.filter(row=>!options.family||row.family===options.family)
    if(!valid.length)return callback(new Error('公开网页无可用地址'))
    if(options.all)return callback(null,valid)
    callback(null,valid[0].address,valid[0].family)
  })
}}})
export function publicWebFetch(url,options={}){
  const target=assertPublicUrl(url)
  const headers=new Headers()
  for(const name of ['accept','accept-language','user-agent']){
    const value=new Headers(options.headers).get(name);if(value)headers.set(name,value)
  }
  return httpFetch(target.href,{method:'GET',headers,signal:options.signal,redirect:'manual',dispatcher:publicWeb})
}
let proxy
let proxyUrl

export function directFetch(url, options = {}) {
  return httpFetch(url, { ...options, dispatcher: direct })
}

export async function subscriptionFetch(url, options = {}) {
  const configured = (process.env.QIJIAN_SUBSCRIPTION_PROXY || '').trim()
  const decision = checkOutboundPolicy({ policy: 'subscription-proxy', proxyReady: !!configured })
  if (!decision.allowed) throw new Error(decision.reason)
  if (proxyUrl !== configured) {
    let address
    try { address = new URL(configured) }
    catch { throw new Error('订阅代理地址格式无效') }
    if (!['http:', 'https:'].includes(address.protocol)) throw new Error('订阅代理仅支持 HTTP/HTTPS CONNECT')
    const replacement = new ProxyAgent(configured)
    if (proxy) void proxy.close().catch(() => {})
    proxy = replacement
    proxyUrl = configured
  }
  try {
    return await httpFetch(url, { ...options, dispatcher: proxy, redirect: 'error' })
  } catch (error) {
    if (options.signal?.aborted) throw error
    const code = error?.cause?.code
    const detail = typeof code === 'string' && /^[A-Z_0-9]+$/.test(code) ? '（' + code + '）' : ''
    throw new Error('经订阅代理连接上游失败' + detail)
  }
}
