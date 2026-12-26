import {historicalTimestamp} from './chatInjectionContext.mjs'
/** Follow the owner's latest real conversation, not the drawer's last view,
 * a newly created blank chat, or a thread touched only by automation. */
export function workflowConversation(conversations,activeId,now=Date.now()){
  const available=conversations.filter(row=>!row.archived)
  let picked, latest=-1
  for(const row of available){
    const messages=row.messages||[]
    for(let i=messages.length-1;i>=0;i--){
      const m=messages[i]
      if(m.role!=='user'||m.pending||m.streaming||m.taskRunId||m.nonFactual||m.id?.startsWith('pending-'))continue
      const at=historicalTimestamp(m.at,now)
      if(at===undefined)continue
      if(at>latest||at===latest&&row.id===activeId){picked=row;latest=at}
      break
    }
  }
  return picked??available.find(row=>row.id===activeId)??available[0]
}
