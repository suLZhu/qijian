import {gardenToolName,isGardenConnection} from './workflowGardenAccess.mjs'

const asObject=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:null
const parse=value=>{try{return asObject(JSON.parse(value))}catch{return null}}
const field=(row,key)=>Object.hasOwn(row,key)?row[key]:undefined
const evidence=result=>{
  const out=[]
  for(const row of [asObject(result?.structuredContent),asObject(result),
    ...(Array.isArray(result?.content)?result.content.slice(0,5).map(item=>item?.type==='text'?parse(item.text):null):[])]){
    if(!row)continue
    out.push(row)
    for(const key of ['data','result','confirmation','thread','reply','game','table','receipt']){
      const nested=asObject(field(row,key))
      if(nested)out.push(nested)
    }
  }
  return out
}
const isCode=value=>typeof value==='string'?/^[\w-]{2,128}$/.test(value):Number.isSafeInteger(value)&&value>=0
const positiveId=value=>(typeof value==='number'&&Number.isSafeInteger(value)&&value>0)||(typeof value==='string'&&/^[a-z0-9_-]{1,100}$/i.test(value)&&value!=='0')
const cleanTitle=value=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,56):''
const twoStep={create_thread:['write_confirmation_code','thread_id','发帖'],create_reply:['write_confirmation_code','reply_id','回帖'],join_game:['confirmation_code','table_id','入桌']}

export function isPlainForumVisit(prompt){
  return /^(?:请\s*|记得\s*)?(?:(?:调用|用)\s*MCP\s*(?:工具)?\s*)?(?:进(?:去|入)|去|到)?\s*(?:(?:花园论坛|花园|huayuan(?:luntan)?)\s*)?(?:看(?:看)?(?:帖子)?|逛(?:逛|一逛)?|转(?:转|一转))\s*(?:吧|一下)?[。！!\s]*$/iu.test(String(prompt||'').normalize('NFKC'))
}
export function implicitGardenThreads(tools,routes,prompt){
  if(!isPlainForumVisit(prompt))return undefined
  const garden=[...routes.values()].filter(route=>isGardenConnection(route.connectionName))
  const ids=new Set(garden.map(route=>route.id))
  if(ids.size!==1)return undefined
  const explicit=/花园|huayuan/i.test(prompt)
  if(!explicit&&[...routes.values()].some(route=>!isGardenConnection(route.connectionName)&&
    (/论坛|社区|forum|community/i.test(route.connectionName)||gardenToolName(route.name)==='list_threads')))return undefined
  return tools.find(tool=>{
    const route=routes.get(tool.function.name)
    const required=tool.function.parameters?.required
    return route&&isGardenConnection(route.connectionName)&&gardenToolName(route.name)==='list_threads'&&!(Array.isArray(required)&&required.length)
  })
}

const threadRows=rows=>rows.map(row=>row.threads??row.items??row.posts??row.data).find(Array.isArray)
export async function browseGardenThreads({first,tools,routes,execute,receipt,signal}){
  signal.throwIfAborted()
  const route=routes.get(first.function.name)
  const args={limit:8,sort:'latest'}
  const result=await execute(route,args)
  receipt.record(route,args,result)
  const firstItem=threadRows(evidence(result))?.[0]
  const rawId=firstItem?.thread_id??firstItem?.id
  const id=typeof rawId==='string'&&/^\d{1,15}$/.test(rawId)?Number(rawId):rawId
  if(!Number.isSafeInteger(id)||id<=0)return
  const read=tools.find(tool=>{
    const candidate=routes.get(tool.function.name)
    return candidate?.id===route.id&&gardenToolName(candidate.name)==='get_thread'
  })
  if(!read)return
  signal.throwIfAborted()
  const threadRoute=routes.get(read.function.name)
  const threadArgs={thread_id:id,view:'body'}
  try{receipt.record(threadRoute,threadArgs,await execute(threadRoute,threadArgs))}
  catch(error){
    signal.throwIfAborted()
    throw Error(receipt.text()+'\n找到了帖子，但没有读到正文。')
  }
}

export function workflowToolReceipt(){
  const counts=new Map(), reads=[], writes=new Map()
  let foundRead=false
  return {
    get size(){return counts.size},
    get incomplete(){return [...writes.values()].some(row=>row.status!=='confirmed')},
    mayContinue(prompt){
      const intent={create_thread:/create_thread|发(?:(?:一|个|条|篇|新|个新){0,4})帖/i,create_reply:/create_reply|回帖|在.{0,12}回(?:复|一句)/i,join_game:/join_game|入桌|加桌|加入.{0,6}(?:桌|游戏)/i}
      return [...writes.values()].some(row=>row.status==='pending'&&intent[row.name]?.test(prompt))
    },
    record(route,args,result){
      const rows=evidence(result)
      if(rows.some(row=>row.ok===false||row.success===false||row.isError===true))throw Error('服务返回执行失败')
      const label=route.connectionName+' · '+route.name
      counts.set(label,(counts.get(label)||0)+1)
      // 内置只读工具（天气/搜索/翻旧话）的事实摘要进回执，
      // 第三步生活化回话才有内容可说，不只是工具计数。
      if(route.builtin&&typeof result?.summary==='string'&&result.summary.trim()){
        reads.push(result.summary.trim().slice(0,600))
        return
      }
      if(!isGardenConnection(route.connectionName))return
      const name=gardenToolName(route.name)
      if(name==='list_threads'){
        const posts=threadRows(rows)
        if(posts&&!foundRead){
          foundRead=true
          const titles=posts.slice(0,3).map(post=>cleanTitle(post?.title)).filter(Boolean)
          reads.push(posts.length?'逛了帖子列表，这次看到 '+posts.length+' 条。'+(titles.length?'其中有 '+titles.map(x=>'《'+x+'》').join('、')+'。':''):'帖子列表这次没有返回帖子。')
        }else if(!posts&&!foundRead&&!reads.length)reads.push('已查看帖子列表，服务没有返回可以统计的帖子。')
      }
      if(name==='get_thread'&&!reads.some(row=>row.startsWith('已打开帖子'))){
        const title=rows.map(row=>cleanTitle(row.title)).find(Boolean)
        reads.push(title?'已打开帖子《'+title+'》读正文。':'已调用读帖工具查看帖子内容。')
      }
      if(name==='list_notifications'&&!reads.some(row=>row.startsWith('通知：'))){
        const notifications=rows.map(row=>row.notifications??row.items).find(Array.isArray)
        if(notifications){
          const mentions=notifications.filter(row=>['mention','mentioned','at','reply_mention'].includes(String(row?.type??row?.kind))).length
          reads.push('通知：这次返回 '+notifications.length+' 条。'+(mentions?'其中 '+mentions+' 条提到了助手。':''))
        }
      }
      if(name==='list_games'&&!reads.some(row=>row.startsWith('已查看游戏'))){
        reads.push('已查看游戏列表；这一步不会加入桌游。')
      }
      if(!Object.hasOwn(twoStep,name))return
      const [key,idField,action]=twoStep[name]
      const proof=rows.map(row=>field(row,key)).find(isCode)
      const supplied=field(args,key)
      if(isCode(supplied)){
        const pendingKey=name+'\0'+String(supplied)
        const pending=writes.get(pendingKey)
        const nestedKey={create_thread:'thread',create_reply:'reply',join_game:'table'}[name]
        const objectEvidence=rows.some(row=>positiveId(row[nestedKey]?.id))
        const explicit=rows.some(row=>positiveId(field(row,idField))&&(
          name==='create_reply'||name==='create_thread'||row.joined===true||row.success===true||row.ok===true))
        if(pending?.status==='pending'&&proof===undefined&&(explicit||objectEvidence)){
          writes.set(pendingKey,{action,status:'confirmed'})
          return
        }
        if(pending)writes.set(pendingKey,{action,status:'unverified'})
        else writes.set(name+'\0unknown',{action,status:'unverified'})
      }
      if(proof!==undefined)writes.set(name+'\0'+String(proof),{action,status:'pending',name})
      else if(!isCode(supplied))writes.set(name+'\0unknown',{action,status:'unverified'})
    },
    text(prefix='工具响应：'){
      const lines=[...new Set(reads)]
      for(const action of new Set([...writes.values()].map(row=>row.action))){
        const rows=[...writes.values()].filter(row=>row.action===action)
        const n=state=>rows.filter(row=>row.status===state).length
        if(n('confirmed'))lines.push(action+'：'+n('confirmed')+' 次已获服务确认。')
        if(n('pending'))lines.push(action+'：'+n('pending')+' 次只拿到了确认码，未完成第二步。')
        if(n('unverified'))lines.push(action+'：'+n('unverified')+' 次没有明确的完成回执。')
      }
      lines.push(prefix+[...counts].map(([label,count])=>(prefix==='花园工具调用：'?label.split(' · ').at(-1):label)+' × '+count).join('、')+'。')
      if(!reads.length&&!writes.size)lines.push('这是实际工具响应记录，不等同于外部任务已完成。')
      return lines.join('\n')
    },
  }
}

// Keep top-level confirmation fields and short guidance ahead of bulky content.
export function workflowModelToolText(result,maxChars=4100){
  const raw=JSON.stringify(result??null)
  if(raw.length<=maxChars)return raw
  const confirmation={}
  for(const row of evidence(result)){
    for(const key of ['write_confirmation_code','confirmation_code','review_confirmation_code','review_challenge_id','confirmation_required','requires_confirmation','guidance','writing_guidance','message']){
      const value=field(row,key)
      if(!Object.hasOwn(confirmation,key)&&(typeof value==='string'||typeof value==='number'||typeof value==='boolean'))confirmation[key]=typeof value==='string'?value.slice(0,300):value
    }
  }
  return JSON.stringify({...confirmation,截短的工具结果:raw.slice(0,Math.max(0,Math.floor((maxChars-JSON.stringify(confirmation).length-80)/2)))})
}
