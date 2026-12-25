import test from 'node:test'
import assert from 'node:assert/strict'
import {normalizeWidgetState,parseWidgetRealtimeMessage,normalizeWidgetCommand,runWidgetJob} from '../src/phoneWidgetBridge.mjs'
import {chooseOfflineWhiteMove,gomokuBridgeState,gomokuWhiteCell,readGomokuBridgeState} from '../src/phoneWidgets/gomoku.mjs'

test('sandbox 互动只接受当前 iframe、空源与本轮 capability，限制事件及纯数据',()=>{
  const source={},token='frame-token'
  const payload={channel:'qijian-sandbox-v2',token,kind:'realtime',event:'user_action',action:'落子',clickId:1,id:1,state:{cell:[4,6]}}
  assert.deepEqual(parseWidgetRealtimeMessage({data:payload,origin:'null',source},source,token),{kind:'user_action',action:'落子',clickId:1,id:1,state:{cell:[4,6]}})
  assert.equal(parseWidgetRealtimeMessage({data:payload,origin:'https://else.invalid',source},source,token),null)
  assert.equal(parseWidgetRealtimeMessage({data:payload,origin:'null',source:{}},source,token),null)
  assert.equal(parseWidgetRealtimeMessage({data:payload,origin:'null',source},source,'old-token'),null)
  for(const patch of [{kind:'app_opened'},{clickId:0},{id:-1},{state:{url:'a'.repeat(900)}},{state:JSON.parse('{"__proto__": {"bad": true}}')}]) {
    assert.equal(parseWidgetRealtimeMessage({data:{...payload,...patch},origin:'null',source},source,token),null)
  }
  const cycle={};cycle.self=cycle
  assert.throws(()=>normalizeWidgetState(cycle),/过大/)
  assert.deepEqual(normalizeWidgetState({cells:Array(225).fill(1)}),{cells:Array(225).fill(1)})
})

test('仅白棋回合接受未占的棋位，伪造棋局与可执行指令拒绝',()=>{
  const game=gomokuBridgeState([0,15,1,16,2,17,3])
  assert.deepEqual(readGomokuBridgeState(game),game)
  assert.equal(readGomokuBridgeState({...game,winner:'black'}),null)
  assert.equal(readGomokuBridgeState({...game,moves:[0,0]}),null)
  const command=normalizeWidgetCommand({type:'gomoku_move',row:1,column:5,comment:'  我来接着下。  '},'gomoku')
  assert.equal(gomokuWhiteCell(game.moves,command),4)
  assert.equal(gomokuWhiteCell(game.moves,{...command,column:1}),null)
  assert.equal(gomokuWhiteCell(game.moves.slice(0,-1),command),null)
  assert.equal(chooseOfflineWhiteMove(game.moves),4)
  assert.equal(chooseOfflineWhiteMove(game.moves.slice(0,-1)),null)
  assert.equal(normalizeWidgetCommand({type:'gomoku_move',row:1.3,column:5},'gomoku'),null)
  assert.equal(normalizeWidgetCommand({type:'script',value:'console.log(1)'},'custom'),null)
  assert.equal(normalizeWidgetCommand({type:'widget_update',key:'constructor',value:'1'},'custom'),null)
  assert.deepEqual(normalizeWidgetCommand({type:'widget_update',key:'line',value:'<b>普通文字</b>'},'custom'),{type:'widget_update',key:'line',value:'<b>普通文字</b>'})
})

test('同一个棋局的同一回合只发起一次；异常释放回合可重试',async()=>{
  let called=0, release
  const start=()=>{called++;return new Promise(resolve=>{release=resolve})}
  const a=runWidgetJob('same-turn',start),b=runWidgetJob('same-turn',start)
  assert.equal(a,b)
  await Promise.resolve()
  assert.equal(called,1)
  release('saved')
  assert.deepEqual(await Promise.all([a,b]),['saved','saved'])
  await assert.rejects(runWidgetJob('same-turn',()=>{throw Error('未写入')}))
  assert.equal(await runWidgetJob('same-turn',()=>42),42)
})
