import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  TAGLET_CARD_PROMPT, parseTagletBlocks, hasTagletCards,
  applyTagletResolution, tagletResolutionFor, stripTagletCards,
} from '../src/tagletCards.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {categoryOfLocalKey} from '../src/backupPlan.mjs'

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')

test('单选卡：问题+2-4选项，正文顺序保留',()=>{
  const blocks=parseTagletBlocks('好呀。<option>{"question":"今晚想怎么过？","choices":["看部电影","出去散步","早点睡"]}</option>你选一个。')
  assert.deepEqual(blocks.map(b=>b.kind),['text','option','text'])
  assert.equal(blocks[1].question,'今晚想怎么过？')
  assert.deepEqual(blocks[1].choices,['看部电影','出去散步','早点睡'])
  assert.equal(blocks[1].blockKey,'b0')
  assert.equal(blocks[0].text,'好呀。')
  assert.equal(blocks[2].text,'你选一个。')
})

test('追问胶囊与确认卡：字段与默认发送文本',()=>{
  const blocks=parseTagletBlocks(
    '<action>{"type":"prompt","title":"再讲讲刚才那个"}</action>\n'
    +'<action>{"type":"prompt","title":"换个话题","detail":"聊聊周末"}</action>'
    +'<action>{"type":"confirm","title":"明早八点叫你起床","note":"叫不醒会再叫一次","confirm":"好，明早八点叫我","cancel":"先不用了"}</action>')
  const actions=blocks.filter(b=>b.kind==='action')
  assert.equal(actions[0].sendText,'再讲讲刚才那个')
  assert.equal(actions[1].sendText,'换个话题（聊聊周末）')
  assert.equal(actions[0].groupKey,actions[1].groupKey,'连续胶囊同组')
  const confirm=actions[2]
  assert.equal(confirm.actionType,'confirm')
  assert.equal(confirm.confirmText,'好，明早八点叫我')
  assert.equal(confirm.cancelText,'先不用了')
  assert.equal(confirm.confirmLabel,'确认')
  const bare=parseTagletBlocks('<action>{"type":"confirm","title":"删掉这条提醒"}</action>')[0]
  assert.equal(bare.confirmText,'确认：删掉这条提醒')
  assert.equal(bare.cancelText,'先不用了')
})

test('多块混排：正文/单选/胶囊/确认交错，blockKey 递增',()=>{
  const blocks=parseTagletBlocks('先说结论。\n<option>{"choices":["甲","乙"]}</option>\n中间一句。\n'
    +'<action>{"type":"prompt","title":"细说"}</action>\n'
    +'<action>{"type":"confirm","title":"就这么定"}</action>\n收尾。')
  assert.deepEqual(blocks.filter(b=>b.kind!=='text').map(b=>b.blockKey),['b0','b1','b2'])
  assert.equal(blocks.at(-1).text.trim(),'收尾。')
  assert.ok(hasTagletCards(blocks))
})

test('流式防闪烁：半截标签/JSON 不上屏，闭合后成卡',()=>{
  for(const partial of ['好呀。<','好呀。<opt','好呀。<option','好呀。<option>',
    '好呀。<option>{"question":"今','好呀。<option>{"question":"今晚？","choices":["电影"',
    '好呀。<action>{"type":"prompt","title":"再']){
    const blocks=parseTagletBlocks(partial,{streaming:true})
    const shown=blocks.filter(b=>b.kind==='text').map(b=>b.text).join('')
    assert.equal(shown,'好呀。','半截内容泄漏：'+partial)
    assert.ok(!JSON.stringify(blocks).includes('question'),'JSON 泄漏：'+partial)
  }
  const pending=parseTagletBlocks('好呀。<option>{"question":"今',{streaming:true})
  assert.deepEqual(pending.map(b=>b.kind),['text','pending'])
  const closed=parseTagletBlocks('好呀。<option>{"choices":["电影","散步"]}</option>',{streaming:true})
  assert.deepEqual(closed.map(b=>b.kind),['text','option'])
  // 非流式未闭合：原样纯文本，不吞正文，后面的卡照常解析。
  const unclosed=parseTagletBlocks('前<option>{"choices":["甲","乙"]}<action>{"type":"prompt","title":"细说"}</action>')
  assert.ok(unclosed.some(b=>b.kind==='text'&&b.text.includes('<option>')))
  assert.ok(unclosed.some(b=>b.kind==='action'))
})

test('代码块内示例标签不解析（fenced + inline）',()=>{
  const fenced='示例：\n```\n<option>{"choices":["甲","乙"]}</option>\n```\n真卡：<option>{"choices":["丙","丁"]}</option>'
  const blocks=parseTagletBlocks(fenced)
  assert.equal(blocks.filter(b=>b.kind==='option').length,1)
  assert.deepEqual(blocks.find(b=>b.kind==='option').choices,['丙','丁'])
  assert.ok(blocks[0].text.includes('```'))
  const inline='写 `<action>{"type":"prompt","title":"x"}</action>` 这样，``<option>{"choices":["甲","乙"]}</option>`` 这样。'
  assert.equal(hasTagletCards(parseTagletBlocks(inline)),false)
  const tilde='~~~\n<action>{"type":"prompt","title":"x"}</action>\n~~~'
  assert.equal(hasTagletCards(parseTagletBlocks(tilde)),false)
})

test('非法 JSON/字段不合规降级纯文本，不崩不吞正文',()=>{
  for(const bad of ['<option>{oops}</option>','<option>{"choices":["只有一个"]}</option>',
    '<option>{"choices":"不是数组"}</option>','<action>{"type":"widget","title":"x"}</action>',
    '<action>{"type":"prompt"}</action>','<action>[1,2]</action>']){
    const blocks=parseTagletBlocks('前'+bad+'后')
    assert.equal(hasTagletCards(blocks),false,bad)
    assert.equal(blocks.map(b=>b.text).join(''),'前'+bad+'后')
  }
  // 选项超 4 个截到 4 个；JSON 包了围栏也认。
  const many=parseTagletBlocks('<option>{"choices":["1","2","3","4","5"]}</option>')[0]
  assert.equal(many.choices.length,4)
  const fencedJson=parseTagletBlocks('<option>```json\n{"choices":["甲","乙"]}\n```</option>')[0]
  assert.equal(fencedJson.kind,'option')
  // 超限的卡降级文本（单选最多 2、action 最多 4）。
  const over=parseTagletBlocks('<option>{"choices":["甲","乙"]}</option>'.repeat(3))
  assert.equal(over.filter(b=>b.kind==='option').length,2)
})

test('已选状态：按 blockKey 记、胶囊整组已处理、可回滚',()=>{
  const blocks=parseTagletBlocks('<option>{"choices":["甲","乙"]}</option>'
    +'<action>{"type":"prompt","title":"细说"}</action><action>{"type":"prompt","title":"换个话题"}</action>')
  let resolutions=applyTagletResolution(undefined,'b0',{choice:'乙',at:'2026-12-22T00:00:00Z'})
  resolutions=applyTagletResolution(resolutions,'b1',{choice:'细说'})
  // 持久化往返（消息对象 JSON 落盘/备份的形态）。
  resolutions=JSON.parse(JSON.stringify(resolutions))
  assert.equal(tagletResolutionFor(blocks,resolutions,blocks[0]).choice,'乙')
  assert.equal(tagletResolutionFor(blocks,resolutions,blocks[2]).choice,'细说','同组胶囊已处理')
  const rolledBack=applyTagletResolution(resolutions,'b0',null)
  assert.equal(tagletResolutionFor(blocks,rolledBack,blocks[0]),null)
  assert.equal(tagletResolutionFor(blocks,undefined,blocks[0]),null)
})

test('朗读/复制剥离：卡片变可读文本，非法标签原样',()=>{
  const text='好呀。<option>{"question":"今晚？","choices":["电影","散步"]}</option>'
    +'<action>{"type":"prompt","title":"再讲讲"}</action>'
    +'<action>{"type":"confirm","title":"明早叫你","note":"八点"}</action>'
  const stripped=stripTagletCards(text)
  assert.ok(stripped.includes('今晚？')&&stripped.includes('电影 / 散步'))
  assert.ok(!stripped.includes('<option>')&&!stripped.includes('再讲讲'))
  assert.equal(stripTagletCards('普通文本'), '普通文本')
  assert.equal(stripTagletCards('<option>{oops}</option>'),'<option>{oops}</option>')
})

test('提示词：教何时用与克制，静态文本进稳定前缀',()=>{
  assert.match(TAGLET_CARD_PROMPT,/<option>/)
  assert.match(TAGLET_CARD_PROMPT,/"type":"prompt"/)
  assert.match(TAGLET_CARD_PROMPT,/"type":"confirm"/)
  assert.match(TAGLET_CARD_PROMPT,/日常闲聊不要每条都挂卡/)
  assert.match(TAGLET_CARD_PROMPT,/不要用卡代替正常说话/)
  const app=read('src/App.tsx')
  // 私聊（含工作流回合共用 system 组装）与群聊都注入同一份静态提示词。
  assert.ok(app.includes('TAGLET_CARD_PROMPT,'),'私聊 system 未注入')
  assert.ok(app.includes("TAGLET_CARD_PROMPT},"),'群聊 system 未注入')
  const caps=buildCapabilities({category:'cards'})
  assert.equal(caps.categories.length,1)
  assert.match(caps.categories[0].what,/单选卡/)
})

test('点选发送路径接线：私聊/群聊/工作流共用现有通道，已选随消息备份',()=>{
  const app=read('src/App.tsx')
  assert.match(app,/function chooseTagletCard/)
  assert.match(app,/sendChatMessage\(sendText,\[\],undefined,true,true\)/,'点选须保留草稿且生成中排队')
  assert.match(app,/tagletChoices\?: TagletResolutions/,'已选状态记在私聊消息上')
  assert.match(app,/onTagletChoose=\{chooseTagletCard\}/)
  const list=read('src/ChatMessageList.tsx')
  assert.match(list,/TagletMessageText/)
  assert.match(list,/streaming=\{Boolean\(props\.sending/,'流式标志须传给解析器')
  assert.match(list,/resolutions=\{m\.tagletChoices\}/)
  const circle=read('src/CompanionCircle.tsx')
  assert.match(circle,/function chooseGroupTaglet/)
  assert.match(circle,/authorId:null,authorName:'用户',text:sendText/,'群聊点选归属用户')
  assert.match(circle,/enqueueGroupTurn\(userMessage,delivery,fishRoundId\)/,'群聊点选走发送队列')
  assert.match(circle,/tagletChoices\?:TagletResolutions/,'已选状态记在群聊消息上')
  // 备份归类：群聊记录键归聊天类；私聊消息在会话快照里同走聊天类。
  assert.equal(categoryOfLocalKey('ai-home.companionCircle.chat.v1.[]'),'chat')
  // 图标不走内联 svg。
  assert.ok(!read('src/TagletCards.tsx').includes('<svg'))
})
