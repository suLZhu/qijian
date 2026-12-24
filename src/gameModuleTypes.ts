export type GameKind='travel'|'questions'|'snacks'
export type GameDialogue={role:'user'|'assistant';content:string}
export type GameReplyRequest={kind:GameKind;purpose?:'question';prompt:string;history?:GameDialogue[];useRecent?:boolean}
export type GameReply=(assistantId:string,request:GameReplyRequest,signal:AbortSignal)=>Promise<string>
export type GameModuleProps={assistants:{id:string;name:string}[];onReply?:GameReply;onBack:()=>void}
