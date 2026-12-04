import test from 'node:test'
import assert from 'node:assert/strict'
import {matchingLocationPlace,normalizeLocationPlaces,normalizeLocationPoint} from '../src/chatLocation.mjs'
import {loadChatInjection,saveChatInjection} from '../src/chatInjectionPrefs.mjs'
import {buildOptionalChatContext} from '../src/chatInjectionContext.mjs'

const home={latitude:35.621,longitude:139.762,accuracy:25,label:'家中',address:'模拟小区'}
const office={latitude:35.637,longitude:139.781,accuracy:35,label:'公司',address:'模拟办公楼'}

test('精确定位匹配保存的地点；位置粗略、过远或有多个候选时不猜测',()=>{
  assert.equal(matchingLocationPlace({...home,latitude:35.62115},[office,home]).label,'家中')
  assert.equal(matchingLocationPlace({...home,accuracy:600},[office,home]),null)
  assert.equal(matchingLocationPlace({...home,latitude:35.626},[office,home]),null)
  assert.equal(matchingLocationPlace(home,[home,{...home,label:'邻近店铺',latitude:35.6211}]),null)
  assert.equal(normalizeLocationPoint({latitude:91,longitude:0,accuracy:20}),null)
  assert.equal(normalizeLocationPoint({latitude:'35.61',longitude:139,accuracy:40}),null)
  assert.equal(normalizeLocationPlaces([home,home,{...office,accuracy:1500}]).length,1)
})

test('地点地址默认不发送，开启后仍不发送坐标，关闭注入立即生效',()=>{
  const prefs={locationEnabled:true,locationLabel:home.label,locationAddress:home.address,locationPlaces:[home]}
  const labelOnly=buildOptionalChatContext(prefs,[]).join(' ')
  assert.match(labelOnly,/家中/)
  assert.doesNotMatch(labelOnly,/模拟小区|35\.621|139\.762/)
  const withAddress=buildOptionalChatContext({...prefs,locationIncludeAddress:true},[]).join(' ')
  assert.match(withAddress,/【地点地址】.*模拟小区/)
  assert.doesNotMatch(withAddress,/35\.621|139\.762/)
  assert.deepEqual(buildOptionalChatContext({...prefs,locationIncludeAddress:true,locationEnabled:false},[]),[])
})

test('地点标签和详细地址按助手存储，旧配置默认没有地址分享',()=>{
  const data=new Map()
  const store={getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)}
  assert.deepEqual(loadChatInjection('a','UTC',store).locationPlaces,[])
  saveChatInjection('a',{timeZone:'UTC',locationEnabled:true,locationLabel:'家中',locationAddress:'模拟小区',locationIncludeAddress:true,locationPlaces:[home]},store)
  saveChatInjection('b',{timeZone:'Asia/Tokyo',locationEnabled:true,locationLabel:'公司',locationPlaces:[office]},store)
  assert.equal(loadChatInjection('a','UTC',store).locationAddress,'模拟小区')
  assert.deepEqual(loadChatInjection('b','UTC',store).locationPlaces,[office])
  assert.equal(loadChatInjection('b','UTC',store).locationIncludeAddress,false)
})
