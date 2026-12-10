export type SandboxConfig={html:string;css:string;js:string;realtime?:true}
export const sampleWidget:SandboxConfig
export function normalizeSandboxConfig(input:unknown):SandboxConfig
type EmbeddedWidgetStyle={css:string;media:string}
export function prepareSandboxMarkup(source:string,sanitize:(markup:string,options:{ALLOWED_TAGS:string[];ALLOWED_ATTR:string[];ALLOW_DATA_ATTR:boolean;ALLOW_ARIA_ATTR:boolean;FORBID_TAGS:string[]})=>string,doc?:Document):{html:string;embeddedStyles:EmbeddedWidgetStyle[];links:string[]}
export function sandboxDocument(input:SandboxConfig&{token:string;theme:Record<string,string>;embeddedStyles?:EmbeddedWidgetStyle[]}):string
export function widgetHttpsUrl(raw:unknown):string|null
export function widgetLinkMessage(event:MessageEvent,source:Window,token:string,links:readonly string[]):string|null
