export type CircleReplyMode='turn'|'sequence'|'mention'
export type CircleReplyPrefs={mode:CircleReplyMode;lastSpeaker:string}
type Member={id:string;name:string}

export function circleReplyPrefs(value:unknown,members:readonly Member[]):CircleReplyPrefs
export function circleMentions<T extends Member>(members:readonly T[]):Array<T&{alias:string}>
export function circleReplyTargets<T extends Member>(members:readonly T[],text:string,prefs:CircleReplyPrefs):{targets:readonly T[];lastSpeaker?:string}

export function circleMentionAt(text:string,caret:number):{start:number;end:number;query:string}|null
export function circleMentionFollowUps<T extends Member>(members:readonly T[],authorId:string,text:string,alreadyReplied:Set<string>):T[]
