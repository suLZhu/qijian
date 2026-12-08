import {test} from 'node:test'
import assert from 'node:assert/strict'
import {requestsChatImage} from '../src/chatImageIntent.mjs'

test('the current user can explicitly request an image or redraw',()=>{
  for(const text of ['画一只小猫','生成一张照片','请生成一张图','生成一张棕色小猫的照片','给我画个海报','再画一张','换个风格，重画', 'Could you generate an image of a cat?']){
    assert.equal(requestsChatImage(text),true,text)
  }
})
test('a just-generated image supplies context for short redraws, not ordinary chat',()=>{
  for(const text of ['再来一张～','换一张','把上张的背景改成蓝色','another one']){
    assert.equal(requestsChatImage(text),false,text)
    assert.equal(requestsChatImage(text,{recentImage:true}),true,text)
  }
  for(const text of ['么么么么么～','画得好看','猫猫太可爱了','别再画一张','不用再生成图片','你会画画吗','怎么生成一张图','这张图是什么','生成一张图怎么做','他说“画一只小猫”','不用做图，先聊天','继续聊呀']){
    assert.equal(requestsChatImage(text,{recentImage:true}),false,text)
  }
})
