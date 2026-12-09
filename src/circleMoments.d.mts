export type MomentSnapshot={id:string;audience:string|null;text:string;photo?:string;hasPhoto:boolean}
export type MomentReaction={like:boolean;comment:string}
export function momentForAssistant(postId:string,assistantId:string,storage?:Storage):MomentSnapshot|null
export function parseMomentReaction(value:unknown):MomentReaction|null
export function applyMomentReaction(snapshot:MomentSnapshot,assistantId:string,reaction:MomentReaction|null,storage?:Storage):boolean
