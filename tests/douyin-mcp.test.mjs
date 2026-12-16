import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  DOUYIN_TOOLS, callDouyinTool, createDouyinMcpClient, douyinAuthorizeUrl,
  douyinLinked, douyinStatus, exchangeDouyinCode, extractDouyinCode, isDouyinAllowedTool,
} from '../src/douyinMcp.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {collectBackupLocal} from '../src/backups.mjs'

function storage(entries={}) {
  const m=new Map(Object.entries(entries))
  return {get length(){return m.size},key:i=>[...m.keys()][i]??null,
    getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),_m:m}
}
const jsonResponse=(data,status=200)=>new Response(JSON.stringify({data,message:'success'}),{status})

test('授权链接带 scope 与回调，code 可粘整个回调链接',()=>{
  const url=douyinAuthorizeUrl({clientKey:'ck',redirectUri:'https://example.com/cb'})
  assert.match(url,/^https:\/\/open\.douyin\.com\/platform\/oauth\/connect\/\?/)
  assert.match(url,/scope=user_info%2Cvideo\.list%2Caweme\.dy\.video_search/)
  assert.throws(()=>douyinAuthorizeUrl({clientKey:'ck',redirectUri:'http://x'}),/https/)
  assert.equal(extractDouyinCode('https://example.com/cb?code=abc123&state=qijian'),'abc123')
  assert.equal(extractDouyinCode('abc123'),'abc123')
})

test('code 换 token 存本机，状态报到期，凭证不进整体备份',async()=>{
  const store=storage()
  const calls=[]
  const fetchImpl=async(url,init)=>{calls.push([url,init]);return jsonResponse({
    access_token:'act.x',refresh_token:'rft.y',open_id:'oid',scope:'user_info,video.list',
    expires_in:1296000,refresh_expires_in:2592000,error_code:0})}
  const now=1_700_000_000_000
  const status=await exchangeDouyinCode(
    {clientKey:'ck',clientSecret:'cs',redirectUri:'https://example.com/cb',code:'https://example.com/cb?code=abc'},
    {fetchImpl,storage:store,now})
  assert.equal(calls[0][0],'https://open.douyin.com/oauth/access_token/')
  assert.match(calls[0][1].body,/grant_type=authorization_code/)
  assert.match(calls[0][1].body,/code=abc/)
  assert.equal(status.linked,true)
  assert.equal(status.expiresAt,now+1296000*1000)
  assert.equal(douyinLinked(store),true)
  const backup=collectBackupLocal(store,'full')
  assert.equal(backup['ai-home.douyin.auth'],undefined,'抖音凭证不进备份')
})

test('只读工具真调官方端点，搜索带 access-token 头，发布评论不存在',async()=>{
  const store=storage({'ai-home.douyin.auth':JSON.stringify({
    clientKey:'ck',clientSecret:'cs',redirectUri:'https://example.com/cb',
    accessToken:'act.x',refreshToken:'rft.y',openId:'oid',
    expiresAt:Date.now()+10*86400000,refreshExpiresAt:Date.now()+20*86400000})})
  const calls=[]
  const fetchImpl=async(url,init)=>{calls.push([url,init]);return jsonResponse({error_code:0,nickname:'顾惟',list:[]})}
  await callDouyinTool('douyin_user_info',{},{fetchImpl,storage:store})
  assert.equal(calls[0][0],'https://open.douyin.com/oauth/userinfo/')
  await callDouyinTool('douyin_my_videos',{cursor:0,count:5},{fetchImpl,storage:store})
  assert.match(calls[1][0],/^https:\/\/open\.douyin\.com\/video\/list\/\?/)
  assert.match(calls[1][0],/count=5/)
  await callDouyinTool('douyin_search_videos',{keyword:'猫'},{fetchImpl,storage:store})
  assert.match(calls[2][0],/^https:\/\/open\.douyin\.com\/dy_open_api\/v1\/search\/video\/\?/)
  assert.equal(calls[2][1].headers['access-token'],'act.x')
  assert.deepEqual(DOUYIN_TOOLS.map(t=>t.name),['douyin_user_info','douyin_my_videos','douyin_search_videos'])
  assert.equal(isDouyinAllowedTool('douyin_publish'),false)
  await assert.rejects(callDouyinTool('douyin_publish',{},{fetchImpl,storage:store}),/未开放/)
})

test('临近过期自动刷新，搜索权限未批如实报错',async()=>{
  const now=Date.now()
  const store=storage({'ai-home.douyin.auth':JSON.stringify({
    clientKey:'ck',accessToken:'act.old',refreshToken:'rft.y',openId:'oid',
    expiresAt:now+3600000,refreshExpiresAt:now+20*86400000})})
  const urls=[]
  const fetchImpl=async(url)=>{
    urls.push(url)
    if(url.includes('refresh_token'))return jsonResponse({access_token:'act.new',expires_in:1296000,error_code:0})
    return jsonResponse({error_code:28001008,description:'无权限'})
  }
  await assert.rejects(
    callDouyinTool('douyin_search_videos',{keyword:'猫'},{fetchImpl,storage:store,now}),
    /垂搜/)
  assert.match(urls[0],/oauth\/refresh_token/)
  assert.match(store.getItem('ai-home.douyin.auth'),/act\.new/)
})

test('未授权目录报错不装连通，能力清单如实标注抖音只读',async()=>{
  const client=createDouyinMcpClient({storage:storage()})
  await assert.rejects(client.client.rpc('tools/list'),/尚未授权/)
  const caps=buildCapabilities({toolNames:['douyin_my_videos']})
  const douyin=caps.categories.find(row=>row.id==='douyin')
  assert.ok(douyin)
  assert.match(douyin.what,/发布和评论官方没给个人账号通道/)
  assert.equal(douyin.tools.find(t=>t.name==='douyin_my_videos').available,true)
  assert.equal(douyin.tools.find(t=>t.name==='douyin_search_videos').available,false)
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/连接抖音（只读）/)
  assert.match(app,/service\.provider==='douyin'/)
  const backend=readFileSync(new URL('../src/localBackend.mjs',import.meta.url),'utf8')
  assert.match(backend,/\/api\/mcp\/douyin/)
})
