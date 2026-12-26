export type WidgetJson=null|boolean|number|string|WidgetJson[]|{[key:string]:WidgetJson}
export type WidgetEventKind='app_opened'|'user_action'|'game_finished'
export type GomokuBridgeState={moves:number[];turn:'black'|'white';winner:'black'|'white'|null;draw:boolean;lastMove:number|null}
type WidgetEventBase={kind:WidgetEventKind;person:string;actor?:string;shared?:boolean;widgetId:string;sessionId:string;eventId:string;action?:string}
export type WidgetEvent=WidgetEventBase&({game:'gomoku';state:GomokuBridgeState}|{game:'custom';state:WidgetJson})
export type GomokuMoveCommand={type:'gomoku_move';row:number;column:number;comment?:string}
export type GomokuCommentCommand={type:'gomoku_comment';comment:string}
export type WidgetUpdateCommand={type:'widget_update';key:string;value:string}
export type WidgetCommand=GomokuMoveCommand|GomokuCommentCommand|WidgetUpdateCommand
export type WidgetBridge=(event:WidgetEvent,signal?:AbortSignal)=>Promise<WidgetCommand|null>
export type WidgetRealtimeMessage={kind:'user_action'|'game_finished';id:number;clickId:number;action:string;state:WidgetJson}
export function normalizeWidgetState(input:unknown):WidgetJson
export function parseWidgetRealtimeMessage(event:Pick<MessageEvent,'source'|'origin'|'data'>,source:Window|null,token:string):WidgetRealtimeMessage|null
export function normalizeWidgetCommand(raw:unknown,game:'gomoku'):GomokuMoveCommand|GomokuCommentCommand|null
export function normalizeWidgetCommand(raw:unknown,game:'custom'):WidgetUpdateCommand|null
export function runWidgetJob<T>(key:string,callback:()=>Promise<T>|T):Promise<T>
