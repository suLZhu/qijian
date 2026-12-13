// Garden forum deletion tools permanently remove only the calling identity's
// own content on the service. A generic visit does not authorize deletion.
export const isGardenConnection=name=>/花园|\bhuayuan(?:[_\s-]|luntan|$)/i.test(String(name||''))
export const gardenToolName=name=>String(name||'').toLowerCase().split(/[:./]+/).at(-1)
const deletionTools=new Set(['delete_thread','delete_reply'])
const textOf=prompt=>String(prompt||'').normalize('NFKC').replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|"[^"]*"|^\s*>[^\n]*/gm,' ')
function scopedDeletion(prompt,name){
  const text=textOf(prompt)
  if(!deletionTools.has(name)||/(?:不要|禁止|别|不许|不允许|不准|不可以|不可|不能|无需|不用)[^。！？；\n]{0,18}(?:删|移除|delete_)|不删|(?:所有|全部|批量|整批)[^。！？；\n]{0,15}(?:帖|回复)|(?:删|移除)[^。！？；\n]{0,12}(?:所有|全部|批量)/i.test(text))return null
  const object=name==='delete_thread'?'帖子|帖':'回帖|回复'
  const verb=new RegExp('(?:删\\s*(?:掉|除)?|移除)[^。！？；\\n]{0,25}(?:'+object+')|'+name+'\\b','i')
  const ids=new RegExp('(?:'+object+'|'+(name==='delete_thread'?'thread_id':'reply_id')+')\\s*(?:编号|ID)?\\s*[:：#＃=]?\\s*(\\d{1,15})(?!\\d)','ig')
  for(const clause of text.split(/[。！？；;\n]/)){
    if(!verb.test(clause))continue
    const targets=[...clause.matchAll(ids)].map(m=>Number(m[1])).filter(n=>n>0&&Number.isSafeInteger(n))
    if(/别人的|他人|其他人|全站|所有人/.test(clause))continue
    if(targets.length===1)return {target:targets[0]}
    if(!targets.length&&/(?:自己|你自己|由你|你发的|本账号)/.test(clause)&&/(?:重复|误发|误贴|测试|指定)/.test(clause))return {target:0}
  }
  return null
}
export function canMountGardenDeletion(name,connection,prompt){
  return isGardenConnection(connection)&&!!scopedDeletion(prompt,gardenToolName(name))
}
export const GARDEN_WRITE_RULE='花园删帖或删回复只限用户任务明确指定的目标或符合范围的本人内容，一步最多尝试一次。范围不清不要删。单纯捞漂流瓶是读信，不写 decisions；只有任务明确要求留下心意时才走论坛自己的确认流程。'
export function gardenWorkflowGuard(prompt){
  let deletionAttempted=false
  return (route,args)=>{
    if(!isGardenConnection(route.connectionName))return
    const name=gardenToolName(route.name)
    if(deletionTools.has(name)){
      const scope=scopedDeletion(prompt,name)
      if(!scope||deletionAttempted)throw Error('花园删除没有明确范围，或本步已经尝试过一次。')
      const actual=name==='delete_thread'?args.thread_id:args.reply_id
      const pos=n=>Number.isSafeInteger(n)&&n>0
      const byFloor=name==='delete_reply'&&scope.target===0&&pos(args.thread_id)&&pos(args.floor_number)
      if((!pos(actual)&&!byFloor)||(scope.target>0&&actual!==scope.target))throw Error('要删除的帖子或回复与任务指定目标不符。')
      deletionAttempted=true
    }
    if(name==='review_drift_bottles'&&['decisions','review_confirmation_code','review_challenge_id'].some(key=>args[key]!=null&&args[key]!=='')){
      const text=textOf(prompt)
      if(!/(?:留(?:下)?(?:一[个点])?心意|在漂流瓶.{0,10}给.{0,8}答复|允许.{0,15}(?:befriend|not_aligned))/i.test(text)||
        /(?:不要|禁止|别|只读|只捞)[^。！？；\n]{0,20}(?:留.{0,6}心意|decisions|投票)/i.test(text))throw Error('这次只获准捞漂流瓶读信，未获准留下心意。')
    }
  }
}
