import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyLocalTurnEmotion } from '../src/emotionState.mjs'

test('local emotion is optional and only derives explicit assistant wording',()=>{
  assert.equal(classifyLocalTurnEmotion('我很想你。').primaryEmotion,'思念')
  // The badge phrase is the assistant's own cue clause, never invented text.
  assert.equal(classifyLocalTurnEmotion('我很开心！').innerPhrase,'我很开心')
  for(const ambiguous of ['“我很开心”只是示例。','你很开心。','我不开心。','我先去看看。','我生气了？','我没有想你。','今天天气不错，我们去散步吧。'])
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
