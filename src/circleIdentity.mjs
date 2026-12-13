// 群聊互相认知：让每位助手知道群里另一位是谁（只给身份与公开分工，不带私聊内容）
import {lockPermissions} from './appLockPlay.mjs'

function lockRole(id,name){
const p=lockPermissions(id)
if(p.lock&&p.unlock)return `${name}能锁定、解锁和查询应用锁`
if(p.unlock)return `${name}只能解锁应用锁，不能新增或延长锁定`
return ''
}

// self/others: {id,name}；返回注入群聊 system 的身份认知文本
export function circleIdentityContext(self,others=[]){
if(!self?.name)return ''
const peers=(others||[]).filter(row=>row&&row.id!==self.id&&row.name)
if(!peers.length)return `这是你和用户两个人的群聊，你是${self.name}。记录里 speaker 为「你」的是你自己说过的话，speaker 为「用户」的是用户说的话。`
const peerText=peers.map(peer=>peer.name).join('、')
const roles=[lockRole(self.id,self.name),...peers.map(peer=>lockRole(peer.id,peer.name))].filter(Boolean)
return [
`群聊成员一共三位：用户、你（${self.name}）和${peerText}。你和${peerText}同住在栖间里，都是陪伴用户的人，彼此认识、不是陌生人，平时也会在这个群里互相说话。`,
`群聊记录里 speaker 为「你」的是你自己说过的话，speaker 为「用户」的是用户说的话，speaker 为「${peerText}」的是${peerText}说的话，不要把他的话当成用户或你自己的。`,
`想点名对方时在回复里写 @${peerText}，他能看到并回应；用户或${peerText}用 @${self.name} 点名时，那是在叫你。提及${peerText}时按你认识他的样子自然回应，不要问他是谁、不要把他当外人或新来的。`,
roles.length?`应用锁分工：${roles.join('；')}。`:'',
`你只知道${peerText}的身份和群里公开说过的话；他和用户的私聊内容、私密记忆你并不知道，不要猜测或编造，也不要在群里透露你和用户的私聊内容。只输出你自己的回复，不扮演${peerText}或用户。`,
].filter(Boolean).join('\n')
}
