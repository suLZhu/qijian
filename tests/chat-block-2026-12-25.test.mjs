// 聊天块第一批：引用/收藏（糖罐改造）/搜历史/公式代码/小修模拟数据。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {makeQuote,normalizeQuote,quoteContextText,withQuoteContext,extractCodeBlocks} from '../src/chatQuote.mjs'
import {saveUserFavorite,readUserFavorites,removeUserFavorite,readSugarJar,saveSugarCard,runSugarJarTool,USER_SUGAR_OWNER} from '../src/sugarJar.mjs'
import {searchChatHistory} from '../src/chatSearch.mjs'
import {extractMath,markdownWithMath,markdownToHtml,highlightedCode} from '../src/richText.mjs'
import {normalizeChatDisplay,DEFAULT_CHAT_DISPLAY} from '../src/chatDisplayPrefs.mjs'
import {categoryOfLocalKey} from '../src/backupPlan.mjs'
import {BACKUP_KINDS} from '../src/backups.mjs'
import {makePending,recoverPending} from '../src/pendingSend.mjs'
import {createChatDraftStore} from '../src/chatDrafts.mjs'

const store=()=>{const rows=new Map();return{rows,getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)}}

test('引用整段与部分选中，锚点原样进上下文',()=>{
  const whole=makeQuote({conversationId:'conv-1',messageId:'m-1',authorName:'晏未晞',text:'今天的风有点凉，你出门记得把外套带上。'})
  assert.equal(whole.partial,undefined)
  assert.equal(whole.text,'今天的风有点凉，你出门记得把外套带上。')
  const partial=makeQuote({conversationId:'conv-1',messageId:'m-1',authorName:'晏未晞',
    text:'今天的风有点凉，你出门记得把外套带上。',selectedText:'记得把外套带上'})
  assert.equal(partial.partial,true)
  assert.equal(partial.text,'记得把外套带上')
  // 选的不是原文子串/等于整段 → 整段，不冒充部分
  assert.equal(makeQuote({conversationId:'c',messageId:'m',text:'整段话',selectedText:'别处的话'}).partial,undefined)
  const ctx=quoteContextText(partial)
  assert.match(ctx,/conv-1 \/ m-1/)
  assert.match(ctx,/记得把外套带上/)
  assert.equal(withQuoteContext('好，我带外套',partial),ctx+'好，我带外套')
  assert.equal(withQuoteContext('普通消息',null),'普通消息')
  assert.equal(normalizeQuote({text:'x'}),null)
  assert.equal(normalizeQuote(null),null)
})

test('代码块抽取：语言与 html 卡分开',()=>{
  const blocks=extractCodeBlocks('看这个\n```ts\nconst n=1\n```\n还有\n```html\n<main>hi</main>\n```\n```\nplain\n```')
  assert.deepEqual(blocks.map(b=>[b.kind,b.language]),[['code','ts'],['html','html'],['code','']])
  assert.equal(blocks[0].code,'const n=1')
  assert.deepEqual(extractCodeBlocks('没有代码'),[])
})

test('糖罐收藏：文字/代码/HTML 同一套，归属与助手罐不串',()=>{
  const storage=store()
  const anchor={conversationId:'conv-1',messageId:'m-9',assistantId:'yan'}
  const text=saveUserFavorite(storage,{kind:'text',source:'记得把外套带上',authorName:'晏未晞',partial:true,anchor})
  assert.equal(text.ownerKind,'user')
  assert.equal(text.partial,true)
  assert.deepEqual(text.anchor,anchor)
  const code=saveUserFavorite(storage,{kind:'code',source:'const n=1',language:'ts',authorName:'晏未晞',anchor})
  assert.equal(code.language,'ts')
  const html=saveUserFavorite(storage,{kind:'html',source:'<main>卡</main>',language:'html',anchor})
  assert.equal(html.kind,'html')
  assert.equal(readUserFavorites(storage).length,3)
  // 助手罐看不到顾惟收藏，工具也读不到
  assert.deepEqual(readSugarJar(storage,'yan'),[])
  assert.deepEqual(runSugarJarTool(storage,'yan',{operation:'list'}).cards,[])
  // 助手自己存的卡不进顾惟收藏
  saveSugarCard(storage,'yan',{kind:'code',source:'assistant own'})
  assert.equal(readUserFavorites(storage).length,3)
  assert.equal(readSugarJar(storage,'yan')[0].ownerKind,'assistant')
  // 同锚点同内容重复收藏幂等
  assert.equal(saveUserFavorite(storage,{kind:'text',source:'记得把外套带上',anchor}).id,text.id)
  assert.equal(removeUserFavorite(storage,text.id),true)
  assert.equal(readUserFavorites(storage).length,2)
})

test('旧糖罐存档兼容：无归属字段的旧卡读作助手卡',()=>{
  const storage=store()
  storage.setItem('ai-home.sugarJar.v1.yan',JSON.stringify([
    {id:'old-1',title:'旧卡',source:'old code',kind:'code',savedAt:1700000000000},
  ]))
  const rows=readSugarJar(storage,'yan')
  assert.equal(rows.length,1)
  assert.equal(rows[0].ownerKind,'assistant')
  assert.equal(rows[0].anchor,undefined)
  // 顾惟收藏罐旧备份里没有 → 空，不预填
  assert.deepEqual(readUserFavorites(storage),[])
  assert.equal(USER_SUGAR_OWNER,'__user__')
})

test('搜历史：私聊全量+群聊+收藏，锚点跳回',()=>{
  const result=searchChatHistory({
    assistants:[{id:'yan',name:'晏未晞'},{id:'shuo',name:'言朔'}],
    conversationsByAssistant:{
      yan:[{id:'c1',title:'日常',messages:[
        {id:'m1',role:'assistant',content:'外套记得带上',at:'2026-12-20T10:00:00Z'},
        {id:'m2',role:'user',content:'好',at:'2026-12-20T10:01:00Z'},
      ]}],
      shuo:[{id:'c2',title:'夜话',messages:[
        {id:'m3',role:'assistant',content:'外套在玄关',at:'2026-12-21T10:00:00Z'},
      ]}],
    },
    groupMessages:[{id:'g1',authorId:'yan',authorName:'晏未晞',text:'群里也说外套',at:'2026-12-22T10:00:00Z'}],
    groupConversationId:'circle:["shuo","yan"]',
    favorites:[{id:'f1',kind:'text',source:'外套带上',title:'外套',authorName:'晏未晞',savedAt:Date.parse('2026-12-23T10:00:00Z'),
      anchor:{conversationId:'c1',messageId:'m1',assistantId:'yan'}}],
    query:'外套',
  })
  assert.equal(result.total,4)
  assert.deepEqual(result.hits.map(h=>h.kind).sort(),['favorite','group','private','private'])
  const fav=result.hits.find(h=>h.kind==='favorite')
  assert.equal(fav.conversationId,'c1');assert.equal(fav.messageId,'m1')
  const group=result.hits.find(h=>h.kind==='group')
  assert.equal(group.conversationId,'circle:["shuo","yan"]');assert.equal(group.messageId,'g1')
  // 多词 AND
  assert.equal(searchChatHistory({conversationsByAssistant:{yan:[{id:'c',messages:[{id:'m',role:'user',content:'外套 玄关'}]}]},query:'外套 玄关'}).total,1)
  assert.equal(searchChatHistory({conversationsByAssistant:{yan:[{id:'c',messages:[{id:'m',role:'user',content:'外套'}]}]},query:'外套 玄关'}).total,0)
  assert.deepEqual(searchChatHistory({query:'  '}),{hits:[],total:0,truncated:false})
})

test('搜历史大库形状：两万条不静默少搜，截断明示总数',()=>{
  const messages=Array.from({length:20000},(_,i)=>({id:'m'+i,role:i%2?'assistant':'user',
    content:i===19999?'最后一句有针':'日常闲聊 '+i,at:'2026-12-01T00:00:00Z'}))
  const found=searchChatHistory({conversationsByAssistant:{yan:[{id:'big',title:'大库',messages}]},query:'有针'})
  assert.equal(found.total,1)
  assert.equal(found.hits[0].messageId,'m19999')
  const many=searchChatHistory({conversationsByAssistant:{yan:[{id:'big',messages}]},query:'日常闲聊'})
  assert.equal(many.total,19999)
  assert.equal(many.hits.length,100)
  assert.equal(many.truncated,true)
})

test('公式抽取：行内/块级，金额与代码里的 $ 不误判',()=>{
  const {maths}=extractMath('公式 $E=mc^2$ 和 $$\\frac{1}{2}$$ 金额 $5 和 $10 代码 `$x$`')
  assert.deepEqual(maths,[{tex:'\\frac{1}{2}',display:true},{tex:'E=mc^2',display:false}])
  const rendered=markdownWithMath('看 $x^2$')
  assert.match(rendered.html,/data-qj-math="0"/)
  assert.equal(rendered.maths[0].tex,'x^2')
  assert.doesNotMatch(markdownToHtml('价格 $5 起'),/data-qj-math/)
})

test('代码语言标签与函数/类型高亮',()=>{
  const html=markdownToHtml('```ts\nconst n=foo(42)\n```')
  assert.match(html,/data-lang="ts"/)
  assert.match(html,/qj-syntax-function">foo</)
  assert.match(highlightedCode('let x: Foo','ts'),/qj-syntax-type">Foo</)
  assert.doesNotMatch(markdownToHtml('```\nplain\n```'),/data-lang/)
})

test('孤儿展示字段删净，旧存档读入不带回',()=>{
  assert.equal('assistantName' in DEFAULT_CHAT_DISPLAY,false)
  assert.equal('userName' in DEFAULT_CHAT_DISPLAY,false)
  assert.equal('timePos' in DEFAULT_CHAT_DISPLAY,false)
  const normalized=normalizeChatDisplay({assistantName:false,userName:false,timePos:'below',fontSize:14})
  assert.equal('assistantName' in normalized,false)
  assert.equal('timePos' in normalized,false)
  assert.equal(normalized.fontSize,14)
})

test('糖罐键进聊天备份分类，待发送引用往返，群草稿落盘',()=>{
  assert.equal(categoryOfLocalKey('ai-home.sugarJar.v1.__user__'),'chat')
  assert.equal(categoryOfLocalKey('ai-home.sugarJar.v1.yan'),'chat')
  const chat=BACKUP_KINDS.find(k=>k.id==='chat')
  assert(chat.keyPrefixes.includes('ai-home.sugarJar.v1.'))
  const quote=makeQuote({conversationId:'c1',messageId:'m1',authorName:'晏未晞',text:'外套带上'})
  const pending=makePending('好',[],{assistantId:'yan',conversationId:'c1',quote})
  assert.deepEqual(recoverPending(JSON.parse(JSON.stringify(pending))).quote,quote)
  const storage=store()
  const drafts=createChatDraftStore(storage)
  drafts.set('circle:["shuo","yan"]','群里没写完的话')
  const reopened=createChatDraftStore(storage)
  assert.equal(reopened.get('circle:["shuo","yan"]'),'群里没写完的话')
})
