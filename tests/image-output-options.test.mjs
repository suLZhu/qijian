import test from 'node:test'
import assert from 'node:assert/strict'
import {imageOutputOptions,IMAGE_RATIOS} from '../src/imageOutputOptions.mjs'

test('默认不改旧请求；现代模型的精确分辨率满足比例',()=>{
  assert.deepEqual(imageOutputOptions('custom-img','',''),{})
  for(const ratio of IMAGE_RATIOS.filter(Boolean)){
    const [x,y]=ratio.split(':').map(Number)
    const {size,quality}=imageOutputOptions('gpt-image-2',ratio,'high')
    const [width,height]=size.split('x').map(Number)
    assert.equal(width*y,height*x)
    assert.equal(width%16,0);assert.equal(height%16,0)
    assert.equal(quality,'high')
  }
  assert.deepEqual(imageOutputOptions('custom-img','__proto__','repr'),{})
})

test('老型号使用其支持的像素档位、质量枚举',()=>{
  assert.deepEqual(imageOutputOptions('dall-e-2','16:9','high'),{size:'1024x1024',quality:'standard'})
  assert.deepEqual(imageOutputOptions('dall-e-3','16:9','high'),{size:'1792x1024',quality:'hd'})
  assert.deepEqual(imageOutputOptions('gpt-image-1.5','9:16','standard'),{size:'1024x1536',quality:'medium'})
})
