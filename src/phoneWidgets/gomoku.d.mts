export const GOMOKU_SIZE:15
import type {GomokuBridgeState} from '../phoneWidgetBridge.mjs'
type Stone='black'|'white'
export function isGomokuTitle(title:unknown):boolean
export function gomokuPosition(moves:number[]):{cells:(Stone|null)[];winner:Stone|null;turn:Stone;draw:boolean}
export function gomokuMove(moves:number[],cell:number):number[]
export function gomokuMovesFromStore(raw:unknown):number[]
export function gomokuBridgeState(moves:number[]):GomokuBridgeState
export function readGomokuBridgeState(value:unknown):GomokuBridgeState|null
export function gomokuWhiteCell(moves:number[],command:unknown):number|null
export function chooseOfflineWhiteMove(moves:number[]):number|null
export function hasMeaningfulWidgetHtml(html:unknown,js:unknown):boolean
export function widgetRenderKind(state:unknown):'gomoku'|'custom'|'broken'
