export const GOMOKU_SIZE:15
type Stone='black'|'white'
export function isGomokuTitle(title:unknown):boolean
export function gomokuPosition(moves:number[]):{cells:(Stone|null)[];winner:Stone|null;turn:Stone;draw:boolean}
export function gomokuMove(moves:number[],cell:number):number[]
export function gomokuMovesFromStore(raw:unknown):number[]
