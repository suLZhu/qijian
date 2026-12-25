import {friendlyHttpError} from './chatHttpError.mjs'
const safeConfigHints=new Map([
  ['无法确认订阅凭据，请重新登录订阅账号','请重新登录订阅账号'],
  ['订阅账号不可用，请检查账号状态和凭据','请重新登录或更换订阅账号'],
  ['订阅模型需要 App 原生网络桥，请用最新 APK 或连接服务器。','订阅模型请用 Android 版，或连接已配置的服务器'],
  ['尚未配置可用的模型。','未配置模型，请先在该助手私聊里选择模型'],
])

export class CircleReplyError extends Error {}

export function circleReplyHint(error) {
  if(error instanceof CircleReplyError)return error.message
  if(error?.name==='TimeoutError')return '模型请求超时，请稍后重试'
  return safeConfigHints.get(error?.message)||'模型请求失败，请查看诊断与维护'
}

export function circleReplyHttpHint(status, detail) {
  return friendlyHttpError(status,detail,{includeHint:false})
}

