import {startTravel,readTravelState,TRAVEL_THEMES} from './travelGame.mjs'
import {startQuestionsSession,readQuestionsState} from './questionsGame.mjs'
import {startSnackSession,readSnacksState,SNACKS} from './snacksGame.mjs'
export const BUILTIN_GAME_TOOL_NAMES=['builtin_game_start','builtin_game_status']
const names={travel:'童话旅行',questions:'默契五十问',snacks:'零食铺'}
export function builtinGameToolSchemas(){
  return [
    {type:'function',function:{name:'builtin_game_start',description:'在小手机游戏屋真实开局：travel 童话旅行（themeId 可选）/questions 默契五十问（question 自己出题，可选）/snacks 零食铺（flavor 可选）。mode=duo 默认你和用户，mode=trio 三人。原有进行中游戏不覆盖，用 builtin_game_status 查看并让用户在游戏屋继续。电子鱼塘由用户藏秘密词，不能替用户开。',parameters:{type:'object',properties:{kind:{type:'string',enum:Object.keys(names)},mode:{type:'string',enum:['duo','trio']},themeId:{type:'string'},question:{type:'string',maxLength:500},flavor:{type:'string'}},required:['kind'],additionalProperties:false}}},
    {type:'function',function:{name:'builtin_game_status',description:'查看你参加的游戏屋存档及进行进度（不读其他助手私人局，不读取尚未揭晓的默契答案或私人题包）。按 kind 选择游戏，省略则列三类；单类用 offset 续读；让用户在游戏屋继续原局，不重开。',parameters:{type:'object',properties:{kind:{type:'string',enum:Object.keys(names)},offset:{type:'integer',minimum:0}},additionalProperties:false}}}
  ]
}
const publicMeta=(session)=>({sessionId:session.id,players:session.players})
export function runBuiltinGameTool(name,args,{target,assistants,storage=globalThis.localStorage,now=Date.now(),scene='private'}){
  const kind=args.kind
  const ids=[...new Set(assistants.slice(0,2).map(a=>a.id))]
  if(!ids.includes(target))throw Error('当前助手不在游戏屋成员里')
  if(kind!==undefined&&!Object.hasOwn(names,kind))throw Error('kind 需为 travel/questions/snacks')
  if(name==='builtin_game_status'){
    const visible=t=>t.players.includes(target)&&(scene!=='group'||t.players.length===2&&ids.every(id=>t.players.includes(id)))
    const kinds=kind?[kind]:Object.keys(names)
    const candidates=kinds.map(kind=>{
      const base={kind,title:names[kind]}
      // 只投影参与者自己的进度，未揭晓答案及非参与局不进普通聊天。
      if(kind==='travel'){
        const s=readTravelState(storage)
        return {...base,sessions:s.trips.filter(visible).map(t=>({...publicMeta(t),active:s.activeId===t.id,theme:t.theme.title,turns:t.turns.length}))}
      }
      if(kind==='questions'){
        const s=readQuestionsState(storage)
        return {...base,sessions:s.sessions.filter(visible).map(t=>{
          const round=t.rounds[t.index]
          const revealed=Boolean(round?.revealed)
          return {...publicMeta(t),active:t.index<t.questions.length,answered:t.index,total:t.questions.length,...(round?{userSubmitted:!!round.human,selfSubmitted:round.assistants.some(a=>a.assistantId===target),revealed:!!revealed}: {})}
        })}
      }
      const s=readSnacksState(storage)
      return {...base,sessions:[...(s.session?[s.session]:[]),...s.archives].filter(visible).map(t=>({...publicMeta(t),active:s.session?.id===t.id&&now<t.expiresAt,flavor:t.label,turns:t.turns.length}))}
    })
    // 群聊只有 4100 字符工具回执额度。先组完整 JSON，再按真实可交付页填入，
    // 不能截断 JSON 或谎报续读点。进行中局优先；每类别各自续读。
    const offset=kind?Math.max(0,Math.floor(Number(args.offset)||0)):0
    const result={ok:true,games:candidates.map(g=>({kind:g.kind,title:g.title,total:g.sessions.length,sessions:[],nextOffset:g.sessions.length>offset?offset:null}))}
    const queues=candidates.map(g=>g.sessions.sort((a,b)=>Number(b.active)-Number(a.active)).slice(offset))
    let advanced=true
    while(advanced){
      advanced=false
      for(let i=0;i<queues.length;i++){
        const row=queues[i][0]
        if(!row)continue
        const game=result.games[i],oldNext=game.nextOffset
        game.sessions.push(row)
        game.nextOffset=queues[i].length>1?offset+game.sessions.length:null
        if(JSON.stringify(result).length>3800){game.sessions.pop();game.nextOffset=oldNext;continue}
        queues[i].shift();advanced=true
      }
    }
    return result
  }
  if(name!=='builtin_game_start'||!kind)throw Error('无效游戏工具')
  if(args.mode!==undefined&&!['duo','trio'].includes(args.mode))throw Error('请选择双人 duo 或三人 trio')
  if(args.mode==='trio'&&ids.length!==2)throw Error('三人模式需要两位助手')
  const players=args.mode==='trio'?ids:[target]
  const opened=(sessionId,extra={})=>({ok:true,kind,sessionId,players,...extra,message:names[kind]+'已开局，用户在公共客厅游戏屋里接着玩'})
  if(kind==='travel'){
    const choices=[...TRAVEL_THEMES,...readTravelState(storage).themes]
    const theme=args.themeId===undefined?choices[Math.floor(Math.random()*choices.length)]:choices.find(t=>t.id===args.themeId)
    if(!theme)throw Error('旅行主题不存在')
    const s=startTravel({themeId:theme.id,players},storage,now)
    return opened(s.activeId,{theme:theme.title})
  }
  if(kind==='questions'){
    const question=typeof args.question==='string'?args.question.trim():''
    const active=readQuestionsState(storage).sessions.some(s=>s.index<s.questions.length&&s.players.some(p=>players.includes(p)))
    if(active)throw Error('参与者已有未结束的默契问答，请先在游戏屋继续')
    const s=startQuestionsSession(question?{players,source:'assistant',question,questionAuthor:target}:{players,source:'practice'},storage,now)
    return opened(s.sessionId)
  }
  const flavor=args.flavor===undefined?SNACKS[Math.floor(Math.random()*SNACKS.length)].id:args.flavor
  if(!SNACKS.some(f=>f.id===flavor))throw Error('零食口味不存在')
  const s=startSnackSession({flavor,players},storage,now)
  return opened(s.session.id,{flavor})
}
