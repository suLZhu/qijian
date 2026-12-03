export const GOMOKU_SIZE=15
const capacity=GOMOKU_SIZE**2
const validCell=value=>Number.isInteger(value)&&value>=0&&value<capacity
const cellAt=(column,row)=>column>=0&&column<GOMOKU_SIZE&&row>=0&&row<GOMOKU_SIZE?row*GOMOKU_SIZE+column:-1

export function isGomokuTitle(title){
  // Recover recognizable installed games; other custom sandboxes are unchanged.
  const text=String(title??'')
  return /五子[棋棊]|\bgomoku\b/i.test(text)&&!/规则|教程|指南|计分|排行榜|rules?|guide|tutorial|scores?/i.test(text)
}

export function gomokuPosition(moves){
  const cells=Array(capacity).fill(null)
  let winner=null
  for(const [turn,cell] of moves.entries()){
    const color=turn%2?'white':'black'
    cells[cell]=color
    const x=cell%GOMOKU_SIZE,y=Math.floor(cell/GOMOKU_SIZE)
    for(const [dx,dy] of [[1,0],[0,1],[1,1],[1,-1]]){
      let length=1
      for(const sign of [-1,1]){
        for(let step=1;cells[cellAt(x+dx*step*sign,y+dy*step*sign)]===color;step++)length++
      }
      if(length>=5){winner=color;break}
    }
    if(winner)break
  }
  return {cells,winner,turn:moves.length%2?'white':'black',draw:moves.length===capacity&&!winner}
}
export function gomokuMove(moves,cell){
  if(!validCell(cell)||moves.includes(cell)||moves.length>=capacity||gomokuPosition(moves).winner)return moves
  return [...moves,cell]
}

function legacyCell(value){
  if(validCell(value))return value
  if(Array.isArray(value)&&value.length===2)return cellAt(value[0],value[1])
  if(value&&typeof value==='object'){
    const x=value.x??value.col,y=value.y??value.row
    if(Number.isInteger(x)&&Number.isInteger(y))return cellAt(x,y)
  }
  return -1
}

function legacyBoardMoves(board){
  if(!Array.isArray(board))return []
  const cells=board.length===GOMOKU_SIZE&&board.every(row=>Array.isArray(row)&&row.length===GOMOKU_SIZE)?board.flat():board
  if(cells.length!==capacity)return []
  const black=[],white=[]
  for(const [cell,value] of cells.entries()){
    if([1,'1','black','b','B','黑','黑棋','●'].includes(value))black.push(cell)
    else if([2,'2','white','w','W','白','白棋','○','◯'].includes(value))white.push(cell)
    else if(![null,undefined,0,'0','','empty','.','·'].includes(value))return []
  }
  if(black.length<white.length||black.length>white.length+1)return []
  const moves=black.flatMap((cell,index)=>index<white.length?[cell,white[index]]:[cell])
  const expectedWinner=black.length===white.length?'white':'black'
  const position=gomokuPosition(moves)
  if(!position.winner)return moves
  if(position.winner!==expectedWinner)return []
  // An old board has no move order. Accept a terminal board only when
  // removing a possible last move leaves a legitimate unfinished board.
  for(let index=moves.length-1;index>=0;index-=2){
    const candidate=moves.slice()
    const [last]=candidate.splice(index,1)
    // Removing an earlier stone must not shift which player owned the rest.
    for(let i=index;i<candidate.length-1;i+=2)[candidate[i],candidate[i+1]]=[candidate[i+1],candidate[i]]
    if(!gomokuPosition(candidate).winner&&gomokuPosition([...candidate,last]).winner===expectedWinner)return [...candidate,last]
  }
  return []
}

export function gomokuMovesFromStore(raw){
  const values=raw?.gomokuV1?.moves??raw?.moves??raw?.game?.moves
  if(values===undefined)return legacyBoardMoves(raw?.board??raw?.game?.board)
  if(!Array.isArray(values)||values.length>capacity)return []
  let moves=[]
  for(const value of values){
    const next=gomokuMove(moves,legacyCell(value))
    if(next===moves)return []
    moves=next
  }
  return moves
}
