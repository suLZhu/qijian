export function miniChatAvatar(value:unknown):string
export function miniChatSnapshot(conversation:unknown,known?:ReadonlySet<string>,readSticker?:(id:string)=>string|undefined):Array<{role:'assistant'|'user';text:string;stickers?:Array<{src:string;alt:string}>}>|null
