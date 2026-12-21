export const GOMOKU_SIZE=15
const capacity=GOMOKU_SIZE**2
const validCell=value=>Number.isInteger(value)&&value>=0&&value<capacity
const cellAt=(column,row)=>column>=0&&column<GOMOKU_SIZE&&row>=0&&row<GOMOKU_SIZE?row*GOMOKU_SIZE+column:-1
const directions=[[1,0],[0,1],[1,1],[1,-1]]
function winningMove(cells,cell,color){
  const x=cell%GOMOKU_SIZE,y=Math.floor(cell/GOMOKU_SIZE)
  return directions.some(([dx,dy])=>{
    let length=1
    for(const sign of [-1,1]){
      for(let step=1;cells[cellAt(x+dx*step*sign,y+dy*step*sign)]===color;step++)length++
    }
    return length>=5
  })
}

export function isGomokuTitle(title){
  // Recover recognizable installed games; other custom sandboxes are unchanged.
  const text=String(title??'')
  return /五子[棋棊]|棋局|下棋|对弈|\bgomoku\b/i.test(text)&&!/规则|教程|指南|计分|排行榜|rules?|guide|tutorial|scores?/i.test(text)
}

export function hasMeaningfulWidgetHtml(html,js){
  // 旧版已装棋盘的 config.html 只是占位（「黑棋 / 新开局」一类）；
  // 除占位外，任何写了内容的 HTML 都是真内容（小账本也可能只有
  // 一小段），有真内容永不因标题/game 参数变棋盘。
  if(typeof js==='string'&&js.trim())return true
  if(typeof html!=='string'||!html.trim())return false
  if(/<(button|input|select|textarea|table|canvas|form|a|img|ul|ol|details)\b/i.test(html))return true
  const text=html.replace(/<[^>]*>/g,'').trim()
  if(!text)return false
  return !/^(黑棋|白棋|五子棋|新开局|gomoku|[\s\/·|、，,：:.-])+$/i.test(text)
}

// 渲染分派唯一口径：有真内容 HTML 永远按自定义组件渲染，
// 哪怕存量 state 还带着 game:'gomoku'（先棋后账本串台根因）。
// 36：HTML 已被旧版吞掉的存量（标题不是棋、只剩 game 标记）
// 判 'broken' 显示恢复页，绝不拿棋盘冒充账本。
export function widgetRenderKind(state){
  const cfg=state?.config
  if(state?.broken===true)return 'broken'
  if(hasMeaningfulWidgetHtml(cfg?.html,cfg?.js))return 'custom'
  // config 损坏/缺失（非棋盘）走 broken 恢复，不渲染便利贴样本冒充。
  if(state?.game!=='gomoku')return 'broken'
  const title=String(state?.title||'').trim()
  if(!title||isGomokuTitle(title))return 'gomoku'
  return 'broken'
}

export function gomokuPosition(moves){
  const cells=Array(capacity).fill(null)
  let winner=null
  for(const [turn,cell] of moves.entries()){
    const color=turn%2?'white':'black'
    cells[cell]=color
    if(winningMove(cells,cell,color))winner=color
    if(winner)break
  }
  return {cells,winner,turn:moves.length%2?'white':'black',draw:moves.length===capacity&&!winner}
}
export function gomokuMove(moves,cell){
  if(!validCell(cell)||moves.includes(cell)||moves.length>=capacity||gomokuPosition(moves).winner)return moves
  return [...moves,cell]
}

export function gomokuBridgeState(moves){
  const {winner,turn,draw}=gomokuPosition(moves)
  return {moves:[...moves],turn,winner,draw,lastMove:moves.at(-1)??null}
}

export function readGomokuBridgeState(value){
  const moves=value?.moves
  if(!Array.isArray(moves)||moves.length>capacity||moves.some(cell=>!validCell(cell)))return null
  let accepted=[]
  for(const cell of moves){
    const next=gomokuMove(accepted,cell)
    if(next===accepted)return null
    accepted=next
  }
  const result=gomokuBridgeState(accepted)
  return value.winner===result.winner&&value.turn===result.turn&&value.draw===result.draw&&value.lastMove===result.lastMove?result:null
}

export function gomokuWhiteCell(moves,command){
  const {turn,winner,draw,cells}=gomokuPosition(moves)
  if(winner||draw||turn!=='white'||command?.type!=='gomoku_move'||!Number.isInteger(command.row)||!Number.isInteger(command.column))return null
  const cell=cellAt(command.column-1,command.row-1)
  return validCell(cell)&&!cells[cell]?cell:null
}

export function chooseOfflineWhiteMove(moves){
  const {turn,winner,draw,cells}=gomokuPosition(moves)
  if(winner||draw||turn!=='white')return null
  let block=null,best=null,bestScore=-Infinity
  for(let cell=0;cell<capacity;cell++){
    if(cells[cell])continue
    if(winningMove(cells,cell,'white'))return cell
    if(block===null&&winningMove(cells,cell,'black'))block=cell
    const x=cell%GOMOKU_SIZE,y=Math.floor(cell/GOMOKU_SIZE)
    let score=-(Math.abs(x-7)+Math.abs(y-7))*.15
    for(const [dx,dy] of directions)for(const sign of [-1,1])for(let radius=1;radius<=2;radius++){
      const neighbor=cells[cellAt(x+dx*sign*radius,y+dy*sign*radius)]
      score+=(neighbor==='black'?5:neighbor==='white'?4:0)/radius
    }
    if(score>bestScore){best=cell;bestScore=score}
  }
  return block??best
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
