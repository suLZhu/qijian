import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyLocalTurnEmotion, decayedEmotion, nextEmotionForReply, EMOTION_DECAY_MS } from '../src/emotionState.mjs'

test('local emotion is optional and only derives explicit assistant wording',()=>{
  assert.equal(classifyLocalTurnEmotion('我很想你。').primaryEmotion,'思念')
  // The badge phrase is the assistant's own cue clause, never invented text.
  assert.equal(classifyLocalTurnEmotion('我很开心！').innerPhrase,'我很开心')
  for(const ambiguous of ['“我很开心”只是示例。','你很开心。','我先去看看。','我生气了？','我没有想你。','今天天气不错，我们去散步吧。'])
    assert.equal(classifyLocalTurnEmotion(ambiguous),null)
})

test('ordinary replies update the badge instead of freezing on an old phrase',()=>{
  // A question later in the reply no longer vetoes an explicit cue.
  assert.deepEqual(classifyLocalTurnEmotion('我有点想你了，今天过得怎么样？'),
    {primaryEmotion:'思念',emotionIntensity:2,confidence:0.55,innerPhrase:'我有点想你了'})
  assert.equal(classifyLocalTurnEmotion('别走嘛，再陪我一会儿。').primaryEmotion,'沉溺')
  assert.equal(classifyLocalTurnEmotion('你又去找别人聊天了？我有点吃醋。').primaryEmotion,'妒意')
  assert.equal(classifyLocalTurnEmotion('靠近一点，我想抱抱你。').primaryEmotion,'渴慕')
  assert.equal(classifyLocalTurnEmotion('没事，我在这儿陪着你。').primaryEmotion,'偏爱')
  // Two cues: last one lands as primary, earlier becomes secondary.
  const both=classifyLocalTurnEmotion('我很想你。我很开心。')
  assert.equal(both.primaryEmotion,'雀跃')
  assert.equal(both.secondaryEmotion,'思念')
})

test('new faces: shy, helpless, puzzled, smirk and sleepy cues are recognised',()=>{
  assert.equal(classifyLocalTurnEmotion('被你这么夸，我有点害羞了。').primaryEmotion,'害羞')
  assert.equal(classifyLocalTurnEmotion('我有点不好意思。').primaryEmotion,'害羞')
  assert.equal(classifyLocalTurnEmotion('真拿你没办法。').primaryEmotion,'无奈')
  assert.equal(classifyLocalTurnEmotion('我好无奈。').primaryEmotion,'无奈')
  assert.equal(classifyLocalTurnEmotion('我有点疑惑。').primaryEmotion,'疑惑')
  assert.equal(classifyLocalTurnEmotion('这个我有点搞不懂。').primaryEmotion,'疑惑')
  assert.equal(classifyLocalTurnEmotion('嘿嘿嘿，逗你玩呢。').primaryEmotion,'坏笑')
  assert.equal(classifyLocalTurnEmotion('我好困，想睡了。').primaryEmotion,'困倦')
  assert.equal(classifyLocalTurnEmotion('我不困。'),null)
  assert.equal(classifyLocalTurnEmotion('我有点心动了。').primaryEmotion,'悸动')
})

test('everyday affectionate replies update instead of freezing',()=>{
  for(const [text,tag] of [['哈哈哈哈你也太可爱了','雀跃'],['爱你，晚安','偏爱'],['抱抱，不难过了','渴慕'],['笨蛋，又熬夜','戏谑'],['我喜欢和你聊天','偏爱'],['😘','偏爱'],['🥺你都不理我','委屈'],['好累啊今天','困倦'],['想亲你','渴慕'],['好呀，那我们明天去','平淡']])
    assert.equal(classifyLocalTurnEmotion(text)?.primaryEmotion,tag,text)
})
test('no-cue replies settle to calm after three, stale emotion decays',()=>{
  let streak=0,state=null
  for(let i=0;i<3;i++){({state,streak}=nextEmotionForReply('嗯，我先去看看。',streak))}
  assert.equal(state.primaryEmotion,'平淡')
  assert.equal(nextEmotionForReply('我很想你。',2).streak,0)
  const old={primaryEmotion:'思念',emotionIntensity:3,innerPhrase:'想你'}
  assert.equal(decayedEmotion(old,1000,1000+EMOTION_DECAY_MS+1).primaryEmotion,'平淡')
  assert.equal(decayedEmotion(old,1000,2000).primaryEmotion,'思念')
})
