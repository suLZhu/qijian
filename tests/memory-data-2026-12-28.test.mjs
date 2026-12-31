import test from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import * as C from '../src/memoryCore.mjs'
import { readCoreState, readIdentityCard, saveCoreState, coreKey, convergeLocalMemorySnapshot, migrateLegacyMemoryOnce } from '../src/memoryCoreStore.mjs'
import { openMemoryDatabase, MEMORY_DATABASE } from '../src/memoryDatabase.mjs'
import { readVectorConfig, writeVectorConfig, vectorConfigKey } from '../src/vectorRecall.mjs'
import { STATE_KEY, __resetIdbStateForTests } from '../src/idbStateStore.mjs'
import { localHandle } from '../src/localBackend.mjs'

const storage = (initial={}) => {const map = new Map(Object.entries(initial));return {
  get length(){return map.size}, key:i=>[...map.keys()][i]??null,
  getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)
}}
const append=(state,id,text,at,extra={})=>C.appendRecord(state,{id,text,at,...extra}).state
const person='assistant-a'

test('身份卡明确纠正可落盘；时间任务、裸动作、引述、第三人称不写身份卡',()=>{
  const original=C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card
  for(const phrase of ['明早叫我起床','叫我起床','不要叫我起床','明晚提醒我叫我吃饭','他让我叫我小明','“叫我小顾”','我说过叫我小明','他说不要叫我先生，叫我小顺','如果我让你叫我小顾','我叫你帮忙']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original)
  }
  const set=C.applyIdentityCorrection(original,'以后叫我「山月」')
  assert.equal(set.card.fields.callName,'山月')
  assert.match(set.applied.receipt,/山月/)
  const changed=C.applyIdentityCorrection(set.card,'不要叫我先生，叫我小顺')
  assert.equal(changed.card.fields.callName,'小顺')
  assert.deepEqual(changed.card.bannedCallNames,['先生'])
  assert.equal(C.applyIdentityCorrection(changed.card,'我的名字是顾惟').card.fields.name,'顾惟')
})

test('身份卡 P1-1：第三人称句绝不落成用户名字/称呼（整类）',()=>{
  const original=C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card
  for(const phrase of ['我叫他哥哥','我叫她姐姐','我叫它主人','我叫他们老师','我叫他老师','叫我他哥哥','叫我她姐姐','我叫我哥哥','我叫我妈','我叫你帮忙','叫他过来']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  // 明确形里带第三人称也不静默改，明示询问且卡不变
  const explicit=C.applyIdentityCorrection(original,'称呼我为他哥哥')
  assert.equal(explicit.applied.kind,'clarify');assert.deepEqual(explicit.card,original)
  assert.match(explicit.applied.receipt,/第三人称/)
})

test('身份卡 P1-2：普通名字纠正落卡+回执+可逆，组合句整句落',()=>{
  const original=C.setIdentityField(C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card,'pronoun','他').card
  for(const [phrase,field,value] of [
    ['叫我顾惟','callName','顾惟'],['叫我惟惟','callName','惟惟'],['叫我大哥','callName','大哥'],
    ['叫我惟','callName','惟'],['我叫顾惟','name','顾惟'],['叫我王小明','callName','王小明'],
    ['叫我王老师','callName','王老师'],['叫我欧阳娜娜','callName','欧阳娜娜'],
  ]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields[field],value,phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
    assert.ok(r.card.history.some(h=>h.field===field&&h.to===value),phrase+' 留版本')
  }
  // 可逆回退
  const changed=C.applyIdentityCorrection(original,'叫我顾惟')
  assert.equal(C.revertIdentityField(changed.card,'callName').card.fields.callName,'小顾')
  // 禁旧+设新（有无逗号都落）
  for(const phrase of ['不要叫我先生，叫我顾惟','不要叫我先生叫我顾惟','以后别叫我先生，叫我顾惟']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,'顾惟',phrase)
    assert.deepEqual(r.card.bannedCallNames,['先生'],phrase)
    assert.match(r.applied.receipt,/先生.*顾惟/,phrase)
  }
  // 代词组合：禁旧+落新整句生效，不再整句 null
  for(const phrase of ['不要用他称呼我，用她','不要用他，用她','用她，不要用他','不要用他称呼我用她']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.pronoun,'她',phrase)
    assert.match(r.applied.receipt,/她/,phrase)
  }
  // 名字+代词组合
  const both=C.applyIdentityCorrection(original,'我叫顾惟，用她称呼我')
  assert.equal(both.card.fields.name,'顾惟');assert.equal(both.card.fields.pronoun,'她')
  const both2=C.applyIdentityCorrection(original,'不要叫我先生，叫我顾惟，用她')
  assert.equal(both2.card.fields.callName,'顾惟');assert.equal(both2.card.fields.pronoun,'她')
  assert.deepEqual(both2.card.bannedCallNames,['先生'])
  // 注入面同一源：新称呼/代词/禁用都进 identityContext
  const ctx=C.identityContext(both2.card)
  assert.match(ctx,/称呼用户为「顾惟」/);assert.match(ctx,/不要称呼用户为：「先生」/);assert.match(ctx,/代词是「她」/)
})

test('身份卡含糊纠正形明示询问不静默，明确形随后落卡',()=>{
  const original=C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card
  for(const phrase of ['叫我清风月','我叫小明同学','叫我小明同学','叫我扫地']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase)
    assert.deepEqual(r.card,original,phrase+' 先不改')
    assert.match(r.applied.receipt,/先没改/,phrase)
  }
  const landed=C.applyIdentityCorrection(original,'称呼我为清风月')
  assert.equal(landed.card.fields.callName,'清风月')
  // 日常动作句不弹窗不动卡
  for(const phrase of ['叫我起床','叫我吃饭','叫我回电话','以后叫我起床','叫我滚']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
})

test('身份卡 P1-1 残留：日常疑问/祈使双字整类不落卡不弹窗，昵称与明确形不退化',()=>{
  const original=C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card
  // 独立复扫句单：裸双字日常句曾静默改名，「我叫了」与
  // 「叫我名字」曾弹窗骚扰。全部应不动不弹窗。
  for(const phrase of [
    '叫我干嘛','叫我干啥','叫我有事','叫我快点','叫我慢点','叫我小心','叫我注意',
    '叫我试试','叫我尝尝','叫我闻闻','叫我陪陪','叫我振作','叫我冷静','叫我别闹',
    '叫我全名','叫我大名','叫我小名','叫我昵称','叫我网名',
    '我叫了外卖','我叫了车','我叫了快递','我叫了跑腿','我叫了救护车','我叫了半天',
    '叫我名字','叫我的名字',
    // 自创同类变体：疑问/否定祈使/程度祈使/状态/副词/指代/
    // 叠字动词/有没事/动词+我你/指代名/半明确形日常句。
    '叫我为啥','叫我咋办','叫我什么事','叫我啥意思','叫我怎么办','叫我有没有','叫我好不好',
    '叫我没事','叫我有空','叫我没空','叫我别哭','叫我别走','叫我早点','叫我晚点','叫我轻点',
    '叫我小心点','叫我注意点','叫我冷静点','叫我放松','叫我安静','叫我淡定','叫我加油',
    '叫我开心','叫我难过','叫我知道','叫我明白','叫我马上','叫我赶紧','叫我立刻',
    '叫我谢谢','叫我晚安','叫我再见','叫我自己','叫我本人','叫我大家','叫我电话','叫我微信',
    '叫我这里','叫我上面','叫我逛逛','叫我聊聊','叫我歇歇','叫我想想','叫我等等',
    '叫我慢慢','叫我快快','叫我悄悄','叫我真名','叫我原名','叫我姓名','叫我你的名字',
    '我叫了个车','我叫过外卖','我叫的外卖','以后叫我冷静','请叫我干嘛',
    '叫我陪我','叫我帮我','叫我救我','叫我等我','叫我爱你','叫我试试看','叫我别闹了',
    '叫我快点来','叫我注意安全','叫我集合','叫我认识','叫我算了','叫我好了','叫我一个',
    '叫我毕业','叫我居然','叫我非常','叫我必须','叫我何必','叫我气死',
  ]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  // 强名字形态仍静默落卡+回执：姓氏+名/叠字/称谓/小阿+X。
  for(const [phrase,value] of [
    ['叫我惟惟','惟惟'],['叫我乐乐','乐乐'],['叫我大哥','大哥'],['叫我王老师','王老师'],
    ['叫我顾惟','顾惟'],['叫我小明','小明'],['叫我阿强','阿强'],
    ['叫我甜甜','甜甜'],['叫我香香','香香'],['叫我强哥','强哥'],
  ]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
  // 普通双字名词昵称与散步/奶茶无法区分，裸形不再静默落：
  // clarify 明示询问（没改+明确形说法），明确形随后落卡。
  for(const [phrase,value] of [
    ['叫我清风','清风'],['叫我明月','明月'],['叫我子涵','子涵'],['叫我山月','山月'],
    ['叫我星河','星河'],['叫我子轩','子轩'],['叫我欣怡','欣怡'],['叫我雨桐','雨桐'],
    ['叫我浩然','浩然'],['叫我铁柱','铁柱'],
  ]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase)
    assert.deepEqual(r.card,original,phrase+' 先不改')
    assert.match(r.applied.receipt,new RegExp('先没改.*称呼我为'+value),phrase+' 回执写清没改+明确形')
    assert.equal(C.applyIdentityCorrection(original,'称呼我为'+value).card.fields.callName,value,phrase+' 明确形落卡')
  }
  // 日常谓词作真昵称的逃生口：明确形/引号/组合句落卡；
  // 疑问词与指代名任何形态都不落；禁用日常谓词只进禁用名单。
  assert.equal(C.applyIdentityCorrection(original,'称呼我为冷静').card.fields.callName,'冷静')
  assert.equal(C.applyIdentityCorrection(original,'叫我「冷静」').card.fields.callName,'冷静')
  const combo=C.applyIdentityCorrection(original,'不要叫我先生，叫我冷静')
  assert.equal(combo.card.fields.callName,'冷静');assert.deepEqual(combo.card.bannedCallNames,['先生'])
  for(const phrase of ['称呼我为干嘛','称呼我为全名','叫我「名字」','不要叫我干嘛','不要叫我名字']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  const ban=C.applyIdentityCorrection(original,'不要叫我冷静')
  assert.equal(ban.card.fields.callName,'小顾');assert.deepEqual(ban.card.bannedCallNames,['冷静'])
  // 拿不准的裸双字明示询问，不静默改名。
  for(const phrase of ['叫我扫地','叫我清风月','叫我小明同学','叫我李子','叫我金子','叫我黄色','叫我结婚','叫我知夏']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase);assert.deepEqual(r.card,original,phrase)
  }
})

test('身份卡 P1-1 残留第二轮：活动/服务名词、semi 提醒、动词+他、嵌入疑问整类收口',()=>{
  const original=C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card
  // ①活动/通讯/服务名词双字裸形不再静默落，clarify 明示询问；
  // 冷门状态名词同理，不再逐词扩表。
  for(const phrase of ['叫我散步','叫我视频','叫我语音','叫我查岗','叫我警察','叫我奶茶',
    '我叫警察','我叫朋友','叫我游泳','叫我司机','叫我单身','叫我摆烂','以后叫我清风','请叫我清风']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase)
    assert.deepEqual(r.card,original,phrase+' 先不改')
    assert.match(r.applied.receipt,/先没改/,phrase)
  }
  // 清风 clarify→明确形/引号/组合句随后落卡（可见询问非静默丢弃）。
  assert.equal(C.applyIdentityCorrection(original,'称呼我为清风').card.fields.callName,'清风')
  assert.equal(C.applyIdentityCorrection(original,'叫我「清风」').card.fields.callName,'清风')
  const comboQing=C.applyIdentityCorrection(original,'不要叫我先生，叫我清风')
  assert.equal(comboQing.card.fields.callName,'清风');assert.deepEqual(comboQing.card.bannedCallNames,['先生'])
  // ②semi 提醒句整句日常优先 daily 不弹窗；semi 强名字照落。
  for(const phrase of ['以后叫我多喝水','以后叫我早点睡','以后叫我少熬夜','以后叫我别熬夜',
    '以后叫我记得喝水','以后叫我提醒我喝水','叫我多喝水','叫我早睡','叫我多运动','叫我去散步','叫我陪我聊天']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  assert.equal(C.applyIdentityCorrection(original,'以后叫我顾惟').card.fields.callName,'顾惟')
  assert.equal(C.applyIdentityCorrection(original,'请叫我顾惟').card.fields.callName,'顾惟')
  // ③动词+他/她、嵌入疑问整类 daily 不弹窗；我叫人不动。
  for(const phrase of ['叫我帮他','叫我等她','叫我爱他','叫我给他钱','以后叫我帮他',
    '叫我有什么事','叫我几点了','叫我有没有空','叫我什么东西','叫我哪儿','我叫人',
    '叫我帮帮我','叫我看看书','叫我走了','叫我清风了']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  // 强名字+了明示询问不静默落；P1-2 强形态不退化。
  const le=C.applyIdentityCorrection(original,'叫我顾惟了')
  assert.equal(le.applied.kind,'clarify');assert.deepEqual(le.card,original)
  for(const [phrase,value] of [['叫我顾惟','顾惟'],['叫我惟惟','惟惟'],['叫我大哥','大哥']]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
  const combo=C.applyIdentityCorrection(original,'不要叫我先生，叫我顾惟')
  assert.equal(combo.card.fields.callName,'顾惟');assert.deepEqual(combo.card.bannedCallNames,['先生'])
})

test('身份卡 P1-1 残留第三轮：动词性姓氏动宾祈使整类 clarify，我叫+称谓 daily',()=>{
  const original=C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card
  // ①姓氏字作动词的动宾祈使（关/戴/涂/安/许/赖/胡）与
  // 姓氏表扫描出的同类（管/祝/盛/费/温/张/陈/罗/谢/杜/
  // 任/成/贺/施/申/齐/舒/屈/向/雷/武/曲/凌/甄/纪/康/
  // 余/熊/左/严/莫）裸形/semi 整类 clarify，不静默改名；
  // 与叫我开门同口径。真名同姓（胡歌/张伟）裸形同降，
  // 明确形落卡（见下）。
  for(const phrase of ['叫我关门','叫我关灯','叫我关窗','叫我关机','叫我戴口罩','叫我戴帽子',
    '叫我涂口红','叫我安排','叫我许愿','叫我赖床','叫我胡闹','以后叫我关灯','请叫我安排',
    '叫我管事','叫我祝福','叫我盛饭','叫我费心','叫我温水','叫我张贴','叫我陈列','叫我罗列',
    '叫我谢幕','叫我杜绝','叫我任命','叫我成家','叫我贺喜','叫我施舍','叫我申诉','叫我齐心',
    '叫我舒展','叫我屈服','叫我向东','叫我雷人','叫我武装','叫我曲解','叫我凌驾','叫我甄别',
    '叫我纪念','叫我康复','叫我余下','叫我熊人','叫我左拐','叫我严管','叫我莫怪',
    '我叫关门','叫我胡歌','叫我许晴','叫我安娜','叫我关晓彤','叫我张伟','叫我陈伟',
    '叫我安','叫我胡','叫我管管','叫我安安']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase)
    assert.deepEqual(r.card,original,phrase+' 先不改')
    assert.match(r.applied.receipt,/先没改/,phrase)
  }
  // 明确形/引号/组合句逃生口仍落+回执+可逆；禁用照常进名单。
  assert.equal(C.applyIdentityCorrection(original,'称呼我为关门').card.fields.callName,'关门')
  assert.equal(C.applyIdentityCorrection(original,'叫我「关门」').card.fields.callName,'关门')
  assert.equal(C.applyIdentityCorrection(original,'我的名字是关门').card.fields.name,'关门')
  assert.equal(C.applyIdentityCorrection(original,'称呼我为胡歌').card.fields.callName,'胡歌')
  const combo=C.applyIdentityCorrection(original,'不要叫我先生，叫我关门')
  assert.equal(combo.card.fields.callName,'关门');assert.deepEqual(combo.card.bannedCallNames,['先生'])
  assert.match(combo.applied.receipt,/先生.*关门/)
  assert.equal(C.revertIdentityField(combo.card,'callName').card.fields.callName,'小顾')
  const ban=C.applyIdentityCorrection(original,'不要叫我关门')
  assert.equal(ban.card.fields.callName,'小顾');assert.deepEqual(ban.card.bannedCallNames,['关门'])
  // 非动词姓与称呼义占主导的形态保落不退化：顾惟/王小明/
  // 欧阳娜娜/李雷/晏未晞/言朔、称谓后缀（关老师）、亲属
  // 后缀（胡哥）、阿+X、复姓（申屠/左丘）。
  for(const [phrase,value] of [['叫我顾惟','顾惟'],['叫我王小明','王小明'],['叫我欧阳娜娜','欧阳娜娜'],
    ['叫我李雷','李雷'],['叫我晏未晞','晏未晞'],['叫我言朔','言朔'],['叫我关老师','关老师'],
    ['叫我胡哥','胡哥'],['叫我阿胡','阿胡'],['叫我申屠明','申屠明'],['叫我左丘明','左丘明']]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
  // ②裸「我叫+称谓」落 name 整类 daily 不弹窗（我在喊人）；
  // 称呼字段照落（叫我大哥/妈妈/老师），明确形/引号/组合
  // 句逃生口仍落 name。
  for(const phrase of ['我叫妈妈','我叫爸爸','我叫老师','我叫阿姨','我叫同学','我叫宝贝','我叫大哥',
    '我叫大妈','我叫表哥','我叫王老师','我叫强哥','我叫先生','我叫姐姐','我叫老婆','我叫主人']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  for(const [phrase,value] of [['叫我大哥','大哥'],['叫我妈妈','妈妈'],['叫我老师','老师']]){
    assert.equal(C.applyIdentityCorrection(original,phrase).card.fields.callName,value,phrase)
  }
  assert.equal(C.applyIdentityCorrection(original,'我的名字是妈妈').card.fields.name,'妈妈')
  assert.equal(C.applyIdentityCorrection(original,'我叫「妈妈」').card.fields.name,'妈妈')
  const comboName=C.applyIdentityCorrection(original,'我叫妈妈，用她称呼我')
  assert.equal(comboName.card.fields.name,'妈妈');assert.equal(comboName.card.fields.pronoun,'她')
  // 前几轮不退化抽查：第三人称/疑问/动词+他/semi 提醒
  // daily，清风 clarify→明确形落，活动名词 clarify。
  for(const phrase of ['我叫他哥哥','叫我帮他','叫我有什么事','叫我几点了','以后叫我多喝水']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  assert.equal(C.applyIdentityCorrection(original,'叫我清风').applied.kind,'clarify')
  assert.equal(C.applyIdentityCorrection(original,'称呼我为清风').card.fields.callName,'清风')
  assert.equal(C.applyIdentityCorrection(original,'叫我散步').applied.kind,'clarify')
})

test('身份卡复扫第四轮：小+X 程度祈使 daily，我叫+姓+职业/亲属称谓不覆盖 name',()=>{
  const original=C.setIdentityField(C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card,'name','顾惟').card
  // ①程度祈使整类（小/大/轻/重/快/慢+维度+点/些/点儿、
  // X点声）：裸形/semi daily 不落不弹窗，不再借道小+X 强形态。
  for(const phrase of ['叫我小声点','叫我小声点儿','叫我小点声','叫我小声些','叫我小力点','叫我小劲点','叫我小口点',
    '以后叫我小声点','请叫我小点声','叫我大声点','叫我轻声点','叫我大点声','叫我轻点声','叫我大声些',
    '叫我小步点','叫我大步点','叫我轻手点','叫我重手点','叫我快步点','叫我慢步点儿','叫我小声一点',
    '叫我小声一些','叫我声音小点','叫我声大点','叫我再小声点','我叫小声点','叫我快点','叫我慢点','叫我轻点']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  // 小+名保落+回执；维度外小/阿+X+点拿不准 clarify 先不改。
  for(const [phrase,value] of [['叫我小明','小明'],['叫我小顾','小顾'],['叫我小惟','小惟']]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
  for(const phrase of ['叫我小明点','叫我小红点']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase);assert.deepEqual(r.card,original,phrase+' 先不改')
  }
  // 程度形作真昵称的逃生口：明确形/引号/组合句落，禁用进名单。
  assert.equal(C.applyIdentityCorrection(original,'称呼我为小声点').card.fields.callName,'小声点')
  assert.equal(C.applyIdentityCorrection(original,'叫我「小声点」').card.fields.callName,'小声点')
  const comboDegree=C.applyIdentityCorrection(original,'不要叫我先生，叫我小声点')
  assert.equal(comboDegree.card.fields.callName,'小声点');assert.deepEqual(comboDegree.card.bannedCallNames,['先生'])
  const banDegree=C.applyIdentityCorrection(original,'不要叫我小声点')
  assert.equal(banDegree.card.fields.callName,'小顾');assert.deepEqual(banDegree.card.bannedCallNames,['小声点'])
  // ②我叫+姓+职业头衔/职业名词/亲属称谓整类 daily 不覆盖
  // name 不弹窗（我在喊人）；复姓/小大老阿前缀、裸头衔、
  // 老王小王式姓称呼同类。
  for(const phrase of ['我叫王校长','我叫王老板','我叫王经理','我叫王主任','我叫王师傅','我叫王大夫','我叫王律师',
    '我叫王总','我叫李总','我叫王司机','我叫王阿姨','我叫王叔叔','我叫王爷爷','我叫王大哥','我叫王大妈',
    '我叫王医生','我叫王博士','我叫王院长','我叫王队长','我叫王班长','我叫王组长','我叫王科长','我叫王局长',
    '我叫王部长','我叫王主席','我叫李董','我叫王厨师','我叫王保姆','我叫王奶奶','我叫王爸爸','我叫王妈妈',
    '我叫王大姐','我叫王大叔','我叫王大爷','我叫王警察','我叫王董事长','我叫王主持人','我叫王程序员',
    '我叫欧阳校长','我叫小校长','我叫大老板','我叫小王校长','我叫校长','我叫老板','我叫老王','我叫小王']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  // 叫我+称谓落 callName 不变（含 semi）；真名保落 name。
  for(const [phrase,value] of [['叫我王校长','王校长'],['叫我王医生','王医生'],['叫我校长','校长'],
    ['叫我老王','老王'],['以后叫我王校长','王校长'],['叫我大哥','大哥']]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase);assert.equal(r.card.fields.name,'顾惟',phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
  assert.equal(C.applyIdentityCorrection(original,'我叫王小明').card.fields.name,'王小明')
  assert.equal(C.applyIdentityCorrection(original,'我叫顾惟').card.fields.name,'顾惟')
  // 明确形/引号/组合句逃生口仍落 name；禁用照常进名单；
  // 裸职业名词（警察/司机）与召唤服务同形，clarify 不退化。
  assert.equal(C.applyIdentityCorrection(original,'我的名字是王校长').card.fields.name,'王校长')
  assert.equal(C.applyIdentityCorrection(original,'我叫「王校长」').card.fields.name,'王校长')
  const comboName=C.applyIdentityCorrection(original,'我叫王校长，用她称呼我')
  assert.equal(comboName.card.fields.name,'王校长');assert.equal(comboName.card.fields.pronoun,'她')
  const banTitle=C.applyIdentityCorrection(original,'不要叫我王校长')
  assert.equal(banTitle.card.fields.callName,'小顾');assert.deepEqual(banTitle.card.bannedCallNames,['王校长'])
  for(const phrase of ['我叫警察','叫我警察','叫我司机']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase);assert.deepEqual(r.card,original,phrase+' 先不改')
  }
  // 前四轮不退化抽查：第三人称/疑问/semi 提醒 daily，活动
  // 名词与动词姓 clarify，清风 clarify→明确形落，强形态保落。
  for(const phrase of ['我叫他哥哥','叫我帮他','叫我有什么事','叫我几点了','以后叫我多喝水']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  for(const phrase of ['叫我散步','叫我关门','叫我清风']){
    assert.equal(C.applyIdentityCorrection(original,phrase).applied.kind,'clarify',phrase)
  }
  assert.equal(C.applyIdentityCorrection(original,'称呼我为清风').card.fields.callName,'清风')
  for(const [phrase,value] of [['叫我顾惟','顾惟'],['叫我惟惟','惟惟'],['叫我王小明','王小明'],
    ['叫我欧阳娜娜','欧阳娜娜'],['叫我言朔','言朔']]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
})

test('身份卡复扫第五轮：单字亲属与孙子/儿媳类裸我叫不覆盖 name',()=>{
  const original=C.setIdentityField(C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card,'name','顾惟').card
  // 单字亲属整类裸「我叫X」是喊人，daily 不落不弹窗（此前
  // 只有哥/姐被拦，其余借道单字名强形态静默覆盖 name）。
  for(const s of '爸妈爹娘爷奶叔姨伯姑舅嫂婶婆弟妹儿娃囡哥姐'){
    const r=C.applyIdentityCorrection(original,'我叫'+s)
    assert.equal(r.applied,null,'我叫'+s);assert.deepEqual(r.card,original,'我叫'+s)
  }
  // 孙姓借道（孙子/孙女）与姓+单字亲属/子女辈亲属后缀
  // （王爸/王妈/王儿媳）同类 daily；裸子女辈称谓同理。
  for(const phrase of ['我叫孙子','我叫孙女','我叫王爸','我叫王妈','我叫王儿媳','我叫儿媳',
    '我叫儿子','我叫女儿','我叫侄子','我叫女婿','我叫媳妇','我叫王孙子','我叫王女儿',
    '我叫欧阳儿媳','我叫小孙子']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  // 叫我+亲属称谓落 callName 不变（含 semi 请/以后）。
  for(const [phrase,value] of [['叫我爸','爸'],['请叫我爸','爸'],['以后叫我爸','爸'],
    ['叫我孙子','孙子'],['叫我儿媳','儿媳'],['叫我王爸','王爸'],['叫我大哥','大哥']]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase);assert.equal(r.card.fields.name,'顾惟',phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
  // 明确形/引号/组合句逃生口仍落 name；禁用照常进名单。
  assert.equal(C.applyIdentityCorrection(original,'我的名字是爸').card.fields.name,'爸')
  assert.equal(C.applyIdentityCorrection(original,'我的名字是孙子').card.fields.name,'孙子')
  assert.equal(C.applyIdentityCorrection(original,'我叫「爸」').card.fields.name,'爸')
  assert.equal(C.applyIdentityCorrection(original,'我叫「孙子」').card.fields.name,'孙子')
  const comboName=C.applyIdentityCorrection(original,'我叫爸，用她称呼我')
  assert.equal(comboName.card.fields.name,'爸');assert.equal(comboName.card.fields.pronoun,'她')
  const banKin=C.applyIdentityCorrection(original,'不要叫我爸')
  assert.equal(banKin.card.fields.callName,'小顾');assert.deepEqual(banKin.card.bannedCallNames,['爸'])
  const banSun=C.applyIdentityCorrection(original,'不要叫我孙子')
  assert.equal(banSun.card.fields.callName,'小顾');assert.deepEqual(banSun.card.bannedCallNames,['孙子'])
  // 前五轮不退化：强形态保落 name、清风/关门 clarify→明确
  // 形落、程度祈使 daily、姓+职业称谓 daily、第三人称 daily。
  for(const [phrase,value] of [['我叫顾惟','顾惟'],['我叫惟惟','惟惟'],['我叫王小明','王小明'],
    ['我叫欧阳娜娜','欧阳娜娜'],['我叫言朔','言朔'],['我叫小明','小明']]){
    assert.equal(C.applyIdentityCorrection(original,phrase).card.fields.name,value,phrase)
  }
  assert.equal(C.applyIdentityCorrection(original,'叫我清风').applied.kind,'clarify')
  assert.equal(C.applyIdentityCorrection(original,'称呼我为清风').card.fields.callName,'清风')
  assert.equal(C.applyIdentityCorrection(original,'叫我关门').applied.kind,'clarify')
  assert.equal(C.applyIdentityCorrection(original,'我的名字是关门').card.fields.name,'关门')
  for(const phrase of ['叫我小声点','我叫王校长','我叫他哥哥','以后叫我多喝水']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
})

test('身份卡复扫第六轮：小点儿/小些儿+维度倒装程度祈使 daily 不借道小+X',()=>{
  const original=C.setIdentityField(C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card,'name','顾惟').card
  // 程度标记+维度倒装整类（小点儿声/小些儿劲/小一点儿力，
  // 含 semi 以后/请/就、裸我叫、再/更、多/少/大/轻头、声音/
  // 力气/脾气复合维度）：daily 不落不弹窗，与小声点儿同口径。
  for(const phrase of ['叫我小点儿声','以后叫我小点儿声','请叫我小点儿声','就叫我小点儿声',
    '叫我小点儿劲','叫我小点儿力','叫我小点儿心','叫我小些儿声','我叫小点儿声',
    '叫我小点儿口','叫我小点儿步','叫我小点儿手','叫我小些儿劲','叫我小点劲','叫我小些劲',
    '叫我小一点儿声','叫我小一些儿声','叫我小一点声','叫我小一些声','叫我再小点儿声',
    '叫我更小些儿声','叫我大点儿声','叫我大点儿劲','叫我轻点儿手','叫我多点儿劲','叫我少点儿声',
    '叫我小点儿声音','叫我小点儿力气','叫我小点儿脾气','叫我小点声音','叫我小声点儿',
    '叫我小声些儿','叫我小些儿','叫我小心点儿','叫我声音小点儿','叫我小点儿声吧']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  // 维度未列举的小/阿+程度标记+X 不借道强形态静默落，
  // clarify 明示询问先不改（小明点式后缀同口径不退化）。
  for(const phrase of ['叫我阿点儿声','叫我小点儿明','叫我小点明','叫我小些明','叫我小明点','叫我小红点']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied.kind,'clarify',phrase);assert.deepEqual(r.card,original,phrase+' 先不改')
  }
  // 小+名保落+回执；程度形作真昵称逃生口：明确形/引号/组合
  // 句落、禁用进名单、明确形落 name。
  for(const [phrase,value] of [['叫我小明','小明'],['叫我小顾','小顾'],['叫我小惟','小惟'],['以后叫我小明','小明']]){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.card.fields.callName,value,phrase)
    assert.match(r.applied.receipt,new RegExp(value),phrase+' 回执可见')
  }
  assert.equal(C.applyIdentityCorrection(original,'我叫小明').card.fields.name,'小明')
  assert.equal(C.applyIdentityCorrection(original,'称呼我为小点儿声').card.fields.callName,'小点儿声')
  assert.equal(C.applyIdentityCorrection(original,'叫我「小点儿声」').card.fields.callName,'小点儿声')
  const comboDegree=C.applyIdentityCorrection(original,'不要叫我先生，叫我小点儿声')
  assert.equal(comboDegree.card.fields.callName,'小点儿声');assert.deepEqual(comboDegree.card.bannedCallNames,['先生'])
  const banDegree=C.applyIdentityCorrection(original,'不要叫我小点儿声')
  assert.equal(banDegree.card.fields.callName,'小顾');assert.deepEqual(banDegree.card.bannedCallNames,['小点儿声'])
  assert.equal(C.applyIdentityCorrection(original,'我的名字是小点儿声').card.fields.name,'小点儿声')
  assert.equal(C.applyIdentityCorrection(original,'我叫「小点儿声」').card.fields.name,'小点儿声')
  // 前六轮不退化抽查：强形态保落、程度正装/称谓/第三人称
  // daily、清风/关门 clarify→明确形落。
  for(const [phrase,value] of [['叫我顾惟','顾惟'],['叫我王小明','王小明'],['叫我大哥','大哥']]){
    assert.equal(C.applyIdentityCorrection(original,phrase).card.fields.callName,value,phrase)
  }
  for(const phrase of ['叫我小声点','我叫王校长','我叫爸','我叫孙子','我叫他哥哥','以后叫我多喝水']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original,phrase)
  }
  assert.equal(C.applyIdentityCorrection(original,'叫我清风').applied.kind,'clarify')
  assert.equal(C.applyIdentityCorrection(original,'称呼我为清风').card.fields.callName,'清风')
  assert.equal(C.applyIdentityCorrection(original,'叫我关门').applied.kind,'clarify')
})

test('两个同文不同事件都保留，同 ID 改正文只保留新版本，旧来源 ID 收口',()=>{
  let a=append({},'event-1','给车充电',1000)
  a=append(a,'event-2','给车充电',700000)
  assert.equal(a.records.length,2)
  const rapid=append(a,'event-3','给车充电',700001)
  assert.equal(rapid.records.length,3, '明确 ID 优先于短时同文去重')
  const self=C.mergeCoreStates(a,a)
  assert.deepEqual(self.records.map(r=>r.id),['event-1','event-2'])
  const edit=structuredClone(a);edit.records[0].text='给车充电完成';edit.records[0].updatedAtMs=2000
  assert.deepEqual(C.mergeCoreStates(a,edit).records.map(r=>[r.id,r.text]),[['event-1','给车充电完成'],['event-2','给车充电']])
  const legacyA=append({},'x','旧条目',1000,{legacyId:'legacy-a'})
  const legacyB=append({},'y','修订的旧条目',2000,{legacyId:'legacy-a',level:'L3'})
  const merged=C.mergeCoreStates(legacyA,legacyB)
  assert.equal(merged.records.length,1);assert.equal(merged.records[0].text,'修订的旧条目');assert.equal(merged.records[0].level,'L3')
})

test('软删除和恢复的修改时间单调，旧快照不能翻回；销毁同 ID 改文副本亦不复活',()=>{
  const before=append({},'x','普通事项原文',1000)
  const trash=C.cleanupRecord(before,'x',{at:2000}).state
  assert.equal(C.mergeCoreStates(before,trash).records[0].state,'trashed')
  const restored=C.restoreRecord(trash,'x',{at:2000}).state
  assert.ok(restored.records[0].updatedAtMs>trash.records[0].updatedAtMs)
  for(const [a,b] of [[trash,restored],[restored,trash]])assert.equal(C.mergeCoreStates(a,b).records[0].state,'current')
  const dead=C.cleanupRecord(before,'x',{destroy:true,at:3000}).state
  const altered=append({},'x','完全不同的句子',4000)
  assert.equal(C.mergeCoreStates(dead,altered).records.length,0)
  assert.equal(C.appendRecord(dead,{id:'x',text:'完全不同的句子'}).rejected,'destroyed')
})

test('旧数据明确 ID 同文不同日期分别迁入，重复读同一来源仍幂等',()=>{
  const entries=[{id:'old-1',text:'给车充电',createdAt:'2026-12-01'},{id:'old-2',text:'给车充电',createdAt:'2026-12-10'}]
  const harvest=C.parseLatentHarvest([{records:entries}])
  assert.equal(harvest.length,2,'Latent 提取层不按正文扔掉独立记录')
  const first=C.migrateLegacyToCore({entries}).state
  assert.equal(first.records.length,2)
  const second=C.migrateLegacyToCore({entries,existing:first}).state
  assert.equal(second.records.length,2)
  assert.deepEqual(second.records.map(r=>r.legacyId),['old-1','old-2'])
})

test('旧 v1 records 经升级、core 回读验证才清记录，迁入全部同文不同 ID',async()=>{
  const factory=new IDBFactory()
  const old=await new Promise((resolve,reject)=>{
    const req=factory.open(MEMORY_DATABASE,1)
    req.onupgradeneeded=()=>{
      const st=req.result.createObjectStore('records',{keyPath:['workspaceId','userId','assistantId','personaVersion','id']})
      req.result.createObjectStore('metadata')
      for(const [id,createdAt] of [['old-1','2026-12-01'],['old-2','2026-12-10']]){
        st.put({workspaceId:'local',userId:'local',assistantId:person,personaVersion:'1',id,person,content:'给车充电',createdAt,lifecycle:'active'})
      }
    }
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
  })
  old.close()
  const db=await openMemoryDatabase(factory),st=storage()
  const all=name=>new Promise((resolve,reject)=>{let r=db.transaction(name).objectStore(name).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
  assert.equal((await all('records')).length,2);assert.equal((await all('items')).length,2)
  await migrateLegacyMemoryOnce([person],{storage:st,db})
  assert.equal(readCoreState(person,st).records.length,2)
  assert.equal((await all('records')).length,0);assert.equal((await all('items')).length,0)
  db.close()
})

test('旧向量已启用保持启用、显式关闭优先，回读失败保旧键',async()=>{
  const oldKey='ai-home.memoryModels.'+person
  const old=JSON.stringify({embed:{model:'BAAI/bge-m3'}})
  const st=storage({[oldKey]:old})
  assert.equal(readVectorConfig(person,st).enabled,true)
  await migrateLegacyMemoryOnce([person],{storage:st})
  assert.equal(st.getItem(oldKey),null);assert.equal(readVectorConfig(person,st).enabled,true)
  const closed=storage({[oldKey]:old});writeVectorConfig(person,{enabled:false},closed)
  await migrateLegacyMemoryOnce([person],{storage:closed})
  assert.equal(readVectorConfig(person,closed).enabled,false)
  const failed=storage({[oldKey]:old}),write=failed.setItem
  failed.setItem=(k,v)=>{if(k!==vectorConfigKey(person))write(k,v)}
  await migrateLegacyMemoryOnce([person],{storage:failed})
  assert.equal(failed.getItem(oldKey),old)
})

test('旧快照迁入独立 core 与身份卡，失败留完整原文；真实本地 GET/PUT 不再复制',async()=>{
  globalThis.indexedDB=new IDBFactory()
  __resetIdbStateForTests()
  const old=append({},'snapshot-only','只有快照存的原文',1000)
  const snapshot={version:3,memoryCore:{[person]:old},identityCard:{fields:{callName:'小顾'}},themePrefs:{theme:'paper'}}
  globalThis.localStorage=storage({[STATE_KEY]:JSON.stringify(snapshot)})
  const st=globalThis.localStorage
  saveCoreState(person,append({},'core-only','独立原文',2000),st)
  const before=await localHandle('/api/state')
  assert.equal(before.status,200)
  const got=await before.json()
  assert.equal(got.state.memoryCore,undefined);assert.equal(got.state.identityCard,undefined)
  assert.equal(JSON.parse(st.getItem(STATE_KEY)).memoryCore,undefined)
  assert.equal(readCoreState(person,st).records.length,2);assert.equal(readIdentityCard(st).fields.callName,'小顾')
  const put=await localHandle('/api/state',{method:'PUT',body:JSON.stringify({state:snapshot})})
  assert.equal(put.status,200);assert.equal(readCoreState(person,st).records.length,2)
  assert.equal(JSON.parse(st.getItem(STATE_KEY)).memoryCore,undefined)
  const invalid={memoryCore:{[person]:{records:[null]}}}
  assert.throws(()=>convergeLocalMemorySnapshot(invalid,st),/未识别/)
  const failed=storage({[STATE_KEY]:JSON.stringify(snapshot)})
  const write=failed.setItem;failed.setItem=(k,v)=>{if(k!==coreKey(person))write(k,v)}
  assert.throws(()=>convergeLocalMemorySnapshot(snapshot,failed),/回读/)
  assert.deepEqual(JSON.parse(failed.getItem(STATE_KEY)),snapshot)
})
