export type SandboxConfig={html:string;css:string;js:string;realtime?:true}
export const SANDBOX_CHANNEL:string
export const SANDBOX_MAX_INLINE_HEIGHT:number
export function normalizeSandboxConfig(input:unknown):SandboxConfig
export function widgetHttpsUrl(raw:unknown):string|null
export type SandboxMessage=
  |{kind:'ready'|'heartbeat'|'fullscreen'}
  |{kind:'height';height:number}
  |{kind:'error'|'blocked';message:string}
  |{kind:'request';id:number;op:'context'|'get'|'set';key?:string;value?:unknown}
  |{kind:'link';index:number}
  |{kind:'dialog';id:number;dialog:'alert'|'confirm'|'prompt';message:string;initial:string}
  |{kind:'realtime';event:string;clickId:number;id:number;action?:string;state:unknown}
export function parseSandboxMessage(event:MessageEvent,source:Window|null,token:string):SandboxMessage|null
export function widgetLinkMessage(event:MessageEvent,source:Window,token:string,links:readonly string[]):string|null
export function clampInlineHeight(height:number):number
export function planCommandFlush(commands:unknown[],sentCount:number,boundaryChanged:boolean):{send:unknown[];sentCount:number}
export function createSandboxFloodGate(options?:{limit?:number;windowMs?:number;heightIntervalMs?:number}):{admit(kind:string,now?:number):'accept'|'drop'|'height-throttled'}
export function sandboxStateKey(owner:string|null|undefined,source:string):string
type PreparedMarkup={html:string;styles:{css:string;media:string}[];scripts:{code:string;type:string}[];links:string[];bodyClass?:string;bodyStyle?:string}
export function buildSandboxDocument(input:{prepared:PreparedMarkup;css?:string;js?:string;token:string;theme?:Record<string,string>;initialState?:Record<string,unknown>;realtime?:boolean}):string
