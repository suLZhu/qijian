type Route={id:string;name:string;person:string}
export const LATENT_OPENINGS_KEY:string
export function successfulLatentOpening(result:unknown):boolean
export function createLatentWindowRecall(storage:Pick<Storage,'getItem'|'setItem'>|undefined,assistantId:string,conversationId:string):{
  completed(route?:Route):boolean
  begin(route?:Route):boolean|null
  finish(route:Route,result:unknown):void
}
