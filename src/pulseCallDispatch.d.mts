export function dispatchPulseCall(input:{
  quiet:boolean;interrupting:boolean;canFallback:boolean;
  ring:()=>boolean;nudge:()=>boolean;
}):boolean|'quiet-message'
