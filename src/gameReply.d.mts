import type {GameReplyRequest} from './gameModuleTypes'
export function buildGameReplyMessages(input:{assistantName:string;request:GameReplyRequest}):{role:'system'|'user'|'assistant';content:string}[]
export function extractGameReply(payload:unknown):string
