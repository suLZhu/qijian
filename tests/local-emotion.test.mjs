import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyLocalTurnEmotion } from '../src/emotionState.mjs'

test('local emotion is optional and only derives explicit assistant wording',()=>{
  assert.equal(classifyLocalTurnEmotion('我很想你。').primaryEmotion,'思念')
  assert.equal(classifyLocalTurnEmotion('我很开心！').innerPhrase,'')
  for(const ambiguous of ['“我很开心”只是示例。','你很开心。','我不开心。','我先去看看。','我生气了？','我很想你。我很开心。'])
    assert.equal(classifyLocalTurnEmotion(ambiguous),null)
})
