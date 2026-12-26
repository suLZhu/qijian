export function assistantVoiceReplyKey(assistantId:string):string
export function assistantVoiceRepliesEnabled(assistantId:string,storage?:Pick<Storage,'getItem'>):boolean

export function assistantVoiceToolSchema(canTagSpeech?:boolean):{type:string;function:{name:string;description:string;parameters:unknown}}
