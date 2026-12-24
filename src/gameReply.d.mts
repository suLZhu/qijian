import type {GameDialogue,GameReplyRequest} from './gameModuleTypes'
export function buildGameReplyMessages(input:{assistantName:string;persona?:string;request:GameReplyRequest;recent?:GameDialogue[]}):{role:'system'|'user'|'assistant';content:string}[]
export function extractGameReply(payload:unknown):string
