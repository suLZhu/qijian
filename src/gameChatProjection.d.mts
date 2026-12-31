export type GameChatKind='questions'|'travel'|'snacks'
export const gameChatEvents:string[]
export const gameChatLabels:Record<GameChatKind,string>
export type GameChatRow={owner:string;phase:'invite'|'answer'|'sealed'|'skipped';inviteId:string;message:{id:string;taskRunId:string;role:'user'|'assistant';content:string;at:string;contextNote:string;taskDetails:string;nonFactual?:boolean}}
export function gameChatRows(kind:GameChatKind,storage?:Storage,userName?:string):GameChatRow[]
export function gameChatHistoryText(message:{id?:string;nonFactual?:boolean;taskDetails?:string;contextNote?:string},text:string):string
