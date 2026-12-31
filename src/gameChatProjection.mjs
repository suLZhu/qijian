import {readQuestionsState,visibleQuestionAnswers,QUESTIONS_EVENT} from './questionsGame.mjs'
import {readTravelState,TRAVEL_EVENT} from './travelGame.mjs'
import {readSnacksState,SNACKS_EVENT} from './snacksGame.mjs'
export const gameChatEvents=[QUESTIONS_EVENT,TRAVEL_EVENT,SNACKS_EVENT]
export const gameChatLabels={questions:'默契五十问',travel:'童话旅行',snacks:'零食铺'}
export function gameChatRows(kind,storage=globalThis.localStorage,userName='用户'){
 const rows=[]
 const label='游戏屋 · '+gameChatLabels[kind]
 function push(owner,id,phase,content,at,details,inviteId){
  rows.push({owner,phase,inviteId,message:{id,taskRunId:id,role:phase==='invite'?'user':'assistant',content,at:new Date(at).toISOString(),contextNote:label,taskDetails:details,nonFactual:phase!=='answer'||undefined}})
 }
 const invitation=(owner,id,at,details)=>push(owner,id,'invite',String(userName).slice(0,80)+'邀请你玩游戏。\n'+details,at,details,id)
 if(kind==='questions'){
  for(const session of readQuestionsState(storage).sessions){
   for(let i=0;i<=Math.min(session.index,session.questions.length-1);i++){
    const round=session.rounds[i],visible=visibleQuestionAnswers(session,i),details='第 '+(i+1)+' 题：'+session.questions[i]
    for(const owner of session.players){
     const base='questions:'+session.id+':'+i+':'+owner,inviteId='game-invite:'+base
     invitation(owner,inviteId,session.startedAt,details)
     const own=round.assistants.find(a=>a.assistantId===owner)
     if(!own)continue
     const revealed=visible?.assistants.find(a=>a.assistantId===owner)
     push(owner,'game-reply:'+base,own.skipped?'skipped':revealed?'answer':'sealed',own.skipped?'已跳过本题':revealed?revealed.text:'已提交密封答案，交换后才显示。',own.at,details,inviteId)
    }
   }
  }
 }else{
  const state=kind==='travel'?readTravelState(storage):readSnacksState(storage)
  const sessions=kind==='travel'?state.trips:[...state.archives,...(state.session?[state.session]:[])]
  for(const session of sessions)for(const owner of session.players){
   const base=kind+':'+session.id+':'+owner,inviteId='game-invite:'+base
   invitation(owner,inviteId,session.startedAt,kind==='travel'?session.theme.title:session.label)
   for(const turn of session.turns){
    const answer=(kind==='travel'?turn.replies:turn.answers).find(row=>row.assistantId===owner)
    if(answer)push(owner,'game-reply:'+base+':'+turn.id,'answer',answer.text,answer.at,kind==='travel'?turn.observation:turn.text,inviteId)
   }
  }
 }
 return rows
}
export function gameChatHistoryText(message,text){
 return message.id?.startsWith('game-reply:')&&!message.nonFactual&&message.taskDetails&&message.contextNote
  ? '【'+message.contextNote+'】 '+message.taskDetails+'\n'+text:text
}
