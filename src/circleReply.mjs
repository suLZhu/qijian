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

export function circleReplyHttpHint(status) {
  if(status===401||status===403)return '模型授权失败，请核对 API Key 或订阅登录（HTTP '+status+'）'
  if(status===402||status===429)return '模型额度不足或受到限流（HTTP '+status+'）'
  if(status===400||status===404)return '模型不接受当前请求，请检查模型 ID 或接口配置（HTTP '+status+'）'
  if(status===503)return '模型或聚合线路暂不可用，请查看诊断与维护（HTTP 503）'
  return '模型接口请求失败，请查看诊断与维护（HTTP '+status+'）'
}

export async function readCircleReply(response) {
  if(!response.ok)throw new CircleReplyError(circleReplyHttpHint(response.status))
  const data=await response.json().catch(()=>null)
  const raw=data?.choices?.[0]?.message?.content??data?.choices?.[0]?.text??data?.content
  const reply=(typeof raw==='string'?raw:Array.isArray(raw)?raw.map(item=>typeof item?.text==='string'?item.text:'').join(''):'').trim().slice(0,1800)
  if(!reply)throw new CircleReplyError('模型没有返回可显示的文字，请查看诊断与维护')
  return reply
}
