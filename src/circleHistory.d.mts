export function circleGroupKey(assistants:{id:string}[]):string
export function circleConversationFor(rows:unknown,groupKey:string):{id:string;title:string;messages:{id:string;at:string;role:string;content:string}[]}|null
export function readCircleConversation(assistants:{id:string}[],storage?:{getItem(key:string):string|null}):ReturnType<typeof circleConversationFor>
export function conversationsWithCircle<T>(conversations:T[],assistants:{id:string}[],storage?:{getItem(key:string):string|null}):(T|NonNullable<ReturnType<typeof circleConversationFor>>)[]
