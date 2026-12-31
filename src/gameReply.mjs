import {cleanupMessageText} from './messageCleanup.mjs'
import {stripTagletCards} from './tagletCards.mjs'
const KINDS=new Set(['travel','questions','snacks'])
const label={travel:'童话旅行',questions:'默契问答',snacks:'零食铺'}
const clearText=v=>cleanupMessageText(stripTagletCards(String(v??''))).replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi,'').trim()
function boundedDialogue(history,maxCount=12,maxChars=7000){
 if(!Array.isArray(history))return []
 const out=[];let remaining=maxChars
 for(let i=history.length-1;i>=0&&out.length<maxCount&&remaining>0;i--){const row=history[i];if(!row||!['user','assistant'].includes(row.role)||typeof row.content!=='string')continue;const raw=clearText(row.content);if(!raw)continue;const content=raw.slice(0,Math.min(1600,remaining));remaining-=content.length;out.unshift({role:row.role,content})}
 return out
}
// Only explicit game UI requests reach this function. No game-state store or tool registry is imported here.
// The questions lane is blind even if a caller accidentally supplies its previous game messages.
export function buildGameReplyMessages({assistantName,request}){
 if(!request||!KINDS.has(request.kind)||typeof request.prompt!=='string'||!request.prompt.trim()||request.prompt.length>8000)throw Error('游戏请求无效或太长')
 const kind=request.kind,blind=kind==='questions',generating=blind&&request.purpose==='question'
 const identity=String(assistantName||'助手').slice(0,100)
 const rules=generating?'你负责创作一道默契题，而不是作答。只输出一道问题，不包含答案、不透露私人对话。':blind?'这是独立作答的一轮默契问答。只用自己的角度作答，不猜测其他玩家的答案，不代替其他人作答。涉及过去的事实，只有明确证据才回答，缺少依据就坦率跳过。':kind==='travel'?'这是用户自愿开启的虚构童话旅行游戏。语言生动但明确是想象，不能把场景、旅行或角色的内部机制当现实事实。只用自己的角色发言。':'这是用户自愿开启的虚构零食铺游戏。零食只是一种可随时停止的创意表达风格，不是药物、醉酒或真实参数变化，不强迫情绪、依恋或亲密行为；你可以自然拒绝或调整表达。只用自己的身份说话。'
 const messages=[{role:'system',content:`你是${identity}。当前是小游戏「${label[kind]}」，请使用当前真实助手的身份、允许的主聊天历史与记忆；游戏回复由游戏保存，未交换的答案不得公开；本轮不使用工具。${rules} 不要假装调用工具、修改记忆、读取未提供的信息或执行现实操作。直接回复真实的文字，不输出代码或工具协议。`}]
 if(!blind)messages.push(...boundedDialogue(request.history))
 messages.push({role:'user',content:request.prompt.trim()})
 return messages
}
export function extractGameReply(payload){
 const choice=payload?.choices?.[0],message=choice?.message
 if(['length','content_filter','tool_calls','function_call'].includes(choice?.finish_reason)||message?.tool_calls?.length||message?.function_call)throw Error('模型回复未完成或不是游戏文字，未记录，请重试')
 const raw=message?.content??choice?.text
 const text=clearText(Array.isArray(raw)?raw.filter(p=>p?.type==='text'&&typeof p.text==='string').map(p=>p.text).join('\n'):typeof raw==='string'?raw:'')
 if(!text)throw Error('模型没有返回可用游戏回复，未记录，请重试')
 if(text.length>12000)throw Error('模型回复过长，未记录，请重试')
 return text
}
