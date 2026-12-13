import {test} from 'node:test'
import assert from 'node:assert/strict'
import {blocksChatImage} from '../src/chatImageIntent.mjs'

test('an explicit opt-out or quoted-only instruction blocks image calls',()=>{
  for(const text of ['别再画一张','不用再生成图片','画一只猫的方案吧，先不要真的出图','别现在就画，我还想多聊聊','你能画图吗，我只是问一下','> 给我发张自拍','「给我画一张」']){
    assert.equal(blocksChatImage(text),true,text)
  }
})

test('the model may infer image requests in context without a keyword or confirmation',()=>{
  for(const text of ['嗯，就按你刚才说的','来张合照','给我发张自拍','我想要一对情侣头像','再来一张','我说的是「不要生图」这几个字']){
    assert.equal(blocksChatImage(text),false,text)
  }
})
