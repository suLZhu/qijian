import test from 'node:test'
import assert from 'node:assert/strict'
import {circleMentions,circleReplyPrefs,circleReplyTargets} from '../src/circleReplyModes.mjs'
const a={id:'A',name:'晏'}, b={id:'B',name:'晏未晞'}
const members=[a,b]
test('轮流接话默认一次一个，能恢复上一位并沿用新显示名',()=>{
 const first=circleReplyTargets(members,'晚上好',circleReplyPrefs(null,members))
 assert.deepEqual(first,{targets:[a],lastSpeaker:'A'})
 const renamed=[{...a,name:'小晏'},b]
 assert.deepEqual(circleReplyTargets(renamed,'继续',circleReplyPrefs({mode:'turn',lastSpeaker:first.lastSpeaker},renamed)),{targets:[b],lastSpeaker:'B'})
 assert.deepEqual(circleReplyPrefs({mode:'未知',lastSpeaker:'别的助手'},members),{mode:'turn',lastSpeaker:''})
})
test('两人顺序，临时 @ 不改变轮换游标，纯点名模式没点名时不发请求',()=>{
 assert.deepEqual(circleReplyTargets(members,'晚上好',{mode:'sequence'}).targets,members)
 assert.deepEqual(circleReplyTargets(members,'@晏未晞，你好',{mode:'turn',lastSpeaker:'A'}),{targets:[b]})
 assert.deepEqual(circleReplyTargets(members,'你好小晏',{mode:'mention'}).targets,[])
 assert.deepEqual(circleReplyTargets(members,'＠晏未晞、@晏 @晏未晞',{mode:'mention'}).targets,[b,a])
 assert.deepEqual(circleReplyTargets(members,'@晏未晞别串台',{mode:'mention'}).targets,[])
})
test('同名助手仍可用不同点名标签选中',()=>{
 const twins=[a,{...b,name:a.name}]
 assert.deepEqual(circleMentions(twins).map(member=>member.alias),['晏（1）','晏（2）'])
 assert.deepEqual(circleReplyTargets(twins,'@晏（2） 行吗？',{mode:'mention'}).targets,[twins[1]])
 assert.deepEqual(circleReplyTargets([],'你好',{mode:'turn'}).targets,[])
})
