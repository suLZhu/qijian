import {test} from 'node:test'
import assert from 'node:assert/strict'
import {widgetHttpsUrl,widgetLinkMessage} from '../src/sandboxCard.mjs'

test('external widget destinations require an absolute standard HTTPS URL without credentials',()=>{
  assert.equal(widgetHttpsUrl('https://example.test:443/login?q=test'), 'https://example.test/login?q=test')
  for(const url of ['/login','//example.test/login','http://example.test','javascript:alert(1)','intent://foo','file:///a','data:text/html,oops','https://user:pass@example.test','https://example.test:81','https://example.test\\one','https://examp\nle.test','https:/example.test']){
    assert.equal(widgetHttpsUrl(url),null,url)
  }
})
test('widget messages can reference declared destinations only from the current sandbox',()=>{
  const source={},token='test',urls=['https://example.test/login']
  const data={channel:'qijian-sandbox-v2',kind:'link',token,index:0,url:'https://other.test/'}
  assert.equal(widgetLinkMessage({source,origin:'null',data},source,token,urls),urls[0])
  assert.equal(widgetLinkMessage({source:{},origin:'null',data},source,token,urls),null)
  assert.equal(widgetLinkMessage({source,origin:'https://app.test',data},source,token,urls),null)
  assert.equal(widgetLinkMessage({source,origin:'null',data:{...data,token:'wrong'}},source,token,urls),null)
  for(const index of [-1,1,'0',0.5])assert.equal(widgetLinkMessage({source,origin:'null',data:{...data,index}},source,token,urls),null)
})
