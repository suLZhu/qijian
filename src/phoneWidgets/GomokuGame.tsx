import {useEffect,useMemo,useState} from 'react'
import {widgetStorageKey} from '../widgetContext.mjs'
import {GOMOKU_SIZE,gomokuMove,gomokuMovesFromStore,gomokuPosition} from './gomoku.mjs'

const changed='qijian:gomoku-updated'
const colorName={black:'黑棋',white:'白棋'}

function readGame(key:string):Record<string,unknown>{
  const raw:unknown=JSON.parse(localStorage.getItem(key)||'{}')
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('棋局数据格式无效')
  return raw as Record<string,unknown>
}
function loadMoves(key:string){
  try{return gomokuMovesFromStore(readGame(key))}catch{return []}
}

export function GomokuGame({person,id}:{person:string;id:string}){
  const key=widgetStorageKey(person,id)
  const [moves,setMoves]=useState(()=>loadMoves(key))
  const [error,setError]=useState('')
  useEffect(()=>{
    const refresh=(event:Event)=>{
      if((event instanceof StorageEvent?event.key:(event as CustomEvent<string>).detail)===key)setMoves(loadMoves(key))
    }
    setMoves(loadMoves(key))
    window.addEventListener(changed,refresh)
    window.addEventListener('storage',refresh)
    return()=>{window.removeEventListener(changed,refresh);window.removeEventListener('storage',refresh)}
  },[key])
  const game=useMemo(()=>gomokuPosition(moves),[moves])
  function play(cell:number|null){
    try{
      const raw=readGame(key)
      const saved=gomokuMovesFromStore(raw)
      const next=cell===null?[]:gomokuMove(saved,cell)
      if(cell!==null&&next===saved)return
      localStorage.setItem(key,JSON.stringify({...raw,gomokuV1:{moves:next}}))
      setMoves(next)
      setError('')
      window.dispatchEvent(new CustomEvent(changed,{detail:key}))
    }catch{setError('棋局保存失败，未覆盖原有存档。')}
  }
  return <section className="qj-gomoku" aria-label="五子棋">
    <div className="qj-gomoku-bar">
      <span role="status">{game.winner?colorName[game.winner]+'获胜':game.draw?'平局':colorName[game.turn]+'落子'}</span>
      <button type="button" onClick={()=>play(null)}>新开局</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    <div className="qj-gomoku-board" role="group" aria-label="15×15 五子棋棋盘">
      {game.cells.map((stone,cell)=>{
        const row=Math.floor(cell/GOMOKU_SIZE)+1,column=cell%GOMOKU_SIZE+1
        return <button type="button" className="qj-gomoku-cell" key={cell} data-stone={stone||undefined}
          data-star={(row===8&&column===8)||([4,12].includes(row)&&[4,12].includes(column))?'true':undefined}
          aria-label={`第${row}行第${column}列${stone?'，'+colorName[stone]:''}`}
          disabled={!!stone||!!game.winner||game.draw} onClick={()=>play(cell)}>
          {stone&&<span className="qj-gomoku-stone" aria-hidden="true"/>}
        </button>
      })}
    </div>
  </section>
}
