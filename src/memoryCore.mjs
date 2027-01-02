import {asksExplicitRecall,asksTopicQuestion} from './explicitRecall.mjs'
// 记忆重做核心（clean-room）：四层 = 身份卡(常驻) / 记录库(按需) / 未解决清单 / 会话线索。
// 判断权在助手：他自己判断、自己记、自己划。后台只兜底。纯函数，状态由调用方持久化。
const str=v=>String(v??'').trim()
const nowIso=t=>new Date(t??Date.now()).toISOString()
let seq=0
export const newMemoryId=(p='mem')=>`${p}_${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2,7)}`

// ---------- 身份卡：用户级唯一源，可逆不锁死 ----------
export const IDENTITY_FIELDS=['name','callName','pronoun','identity','relationship','preferences','notes','principles']
export function blankIdentityCard(){return {fields:Object.fromEntries(IDENTITY_FIELDS.map(f=>[f,''])),bannedCallNames:[],history:[],proposals:[],migrationConflicts:[]}}
export function normalizeIdentityCard(rawInput){
  const c=blankIdentityCard()
  let raw=parseMaybeJson(rawInput)
  // 损坏抢救面：顶层数组（禁用名数组/[卡]）也认，不整份丢禁用称呼
  if(Array.isArray(raw)){
    const banned=raw.filter(x=>typeof x==='string')
    const cards=raw.filter(x=>x&&typeof x==='object'&&!Array.isArray(x))
    raw=cards.length?{...Object.assign({},...cards),bannedCallNames:[...banned,...cards.flatMap(x=>canonicalStringList(x.bannedCallNames))]}:{bannedCallNames:banned}
  }
  if(!raw||typeof raw!=='object')return c
  const fieldsRaw=parseMaybeJson(raw.fields)
  const fields=fieldsRaw&&typeof fieldsRaw==='object'&&!Array.isArray(fieldsRaw)?fieldsRaw:{}
  for(const f of IDENTITY_FIELDS)c.fields[f]=str(fields[f]??raw[f]).slice(0,f==='preferences'||f==='notes'||f==='principles'?800:120)
  // banned 字符串化（'["先生"]'/单名/顿号串）抢救，不当异形丢弃
  c.bannedCallNames=canonicalStringList(raw.bannedCallNames).slice(0,20)
  if(c.bannedCallNames.includes(c.fields.callName))c.fields.callName=''
  const arr=v=>{const p=parseMaybeJson(v);return Array.isArray(p)?p:[]}
  c.history=arr(raw.history).filter(h=>h&&IDENTITY_FIELDS.includes(h.field)).slice(-100)
  c.proposals=arr(raw.proposals).filter(p=>p&&p.id&&IDENTITY_FIELDS.includes(p.field)).slice(-20)
  c.migrationConflicts=arr(raw.migrationConflicts).filter(x=>x&&IDENTITY_FIELDS.includes(x.field)).slice(-20)
  return c
}
// 从旧 per-assistant userSettings 迁移：非空优先、冲突保留首个并报告
export function migrateIdentityFromUserSettings(perAssistant,roomName=''){
  const card=blankIdentityCard();const conflicts=[]
  const map={name:'userName',callName:'callName',pronoun:'pronoun',identity:'identity',relationship:'relationship',preferences:'preferences',notes:'notes'}
  for(const [field,old] of Object.entries(map)){
    const vals=[...new Set(Object.values(perAssistant||{}).map(s=>str(s?.[old])).filter(Boolean))]
    if(vals.length){card.fields[field]=vals[0];if(vals.length>1)conflicts.push({field,kept:vals[0],others:vals.slice(1)})}
  }
  if(!card.fields.name&&str(roomName)&&str(roomName)!=='用户')card.fields.name=str(roomName)
  card.migrationConflicts=conflicts
  return {card,conflicts}
}
// 改任一字段：留版本可回滚，永不锁死
export function setIdentityField(card,field,value,{by='user',reason='',at}={}){
  if(!IDENTITY_FIELDS.includes(field))throw new Error('未知身份字段')
  const c=normalizeIdentityCard(card);const v=str(value).slice(0,800);const old=c.fields[field]
  if(old===v)return {card:c,changed:false}
  c.fields[field]=v
  c.history.push({field,from:old,to:v,by,reason:str(reason),at:nowIso(at)})
  if(field==='callName'&&v)c.bannedCallNames=c.bannedCallNames.filter(b=>b!==v)
  return {card:c,changed:true,from:old,to:v}
}
export function banCallName(card,name,{by='user',at}={}){
  const c=normalizeIdentityCard(card);const n=str(name);if(!n)return{card:c,changed:false}
  if(!c.bannedCallNames.includes(n))c.bannedCallNames.push(n)
  let changed=true
  if(c.fields.callName===n){const r=setIdentityField(c,'callName','',{by,reason:'禁用称呼',at});return{card:r.card,changed}}
  return{card:c,changed}
}
export function revertIdentityField(card,field){
  const c=normalizeIdentityCard(card)
  const last=[...c.history].reverse().find(h=>h.field===field)
  if(!last)return{card:c,changed:false}
  return setIdentityField(c,field,last.from,{by:'user',reason:'回滚'})
}
// 助手只能提议，用户确认才落卡。禁用称呼不许提议；同字段同值
// 已有 pending 提议时复用，不重复堆。提议本身不改 fields，
// 确认前仍按旧值称呼（可逆、不自选锁定）。
export function proposeIdentity(card,field,value,{by,at}={}){
  const c=normalizeIdentityCard(card);const v=str(value).slice(0,120);if(!v||!IDENTITY_FIELDS.includes(field))throw new Error('提议无效')
  if(field==='callName'&&c.bannedCallNames.includes(v))return{card:c,proposal:null,rejected:'banned'}
  if(c.fields[field]===v)return{card:c,proposal:null,rejected:'same'}
  const pending=c.proposals.find(p=>p.status==='pending'&&p.field===field&&p.value===v)
  if(pending)return{card:c,proposal:pending,deduped:true}
  const proposal={id:newMemoryId('prop'),field,value:v,by:str(by),at:nowIso(at),status:'pending'}
  c.proposals.push(proposal);c.proposals=c.proposals.slice(-20);return{card:c,proposal}
}
export function decideProposal(card,id,accept){
  const c=normalizeIdentityCard(card);const p=c.proposals.find(x=>x.id===id)
  if(!p||p.status!=='pending')return{card:c,changed:false}
  p.status=accept?'accepted':'rejected'
  if(!accept)return{card:c,changed:true}
  const r=setIdentityField(c,p.field,p.value,{by:'user',reason:'确认助手提议'});r.card.proposals=c.proposals;return{card:r.card,changed:true}
}
export function identityContext(card){
  const c=normalizeIdentityCard(card);const f=c.fields;const lines=[]
  if(f.callName)lines.push(`称呼用户为「${f.callName}」。`)
  if(c.bannedCallNames.length)lines.push(`不要称呼用户为：${c.bannedCallNames.map(b=>`「${b}」`).join('、')}。`)
  if(f.name)lines.push(`用户的名字是「${f.name}」。`)
  if(f.pronoun)lines.push(`用户确认的代词是「${f.pronoun}」，提及用户时用这个代词或名字。`)
  else lines.push('用户代词未确认：提及用户用人名或「用户」，不要用他/她猜。')
  if(f.identity)lines.push(`用户身份：${f.identity}。`)
  if(f.relationship)lines.push(`你与用户的关系：${f.relationship}。`)
  if(f.preferences)lines.push(`用户偏好与忌讳：${f.preferences}。`)
  if(f.principles)lines.push(`相处原则：${f.principles}。`)
  if(f.notes)lines.push(`其他：${f.notes}。`)
  lines.push('称呼与名字可变：用户纠正时立即改并回执，不要坚持旧称呼。')
  return '【身份卡（唯一源，始终遵守）】\n'+lines.join('\n')
}
// 身份纠正双向保守解析（整句锚定，绝不从闹钟/转述/引文里截）：
// 核心原则（词表枚举不收敛后定版）：静默落卡只给强名字形态——
// 明确形（称呼我为X/我的名字是X/引号）、组合句（不要叫我A，
// 叫我B／名字+代词）、姓氏+名（含复姓）、叠字名、亲属/职业
// 称谓（大哥/王老师）、小/阿+X、英文。裸形/半明确形（请/以后
// 叫我X）的普通双字名词与散步/奶茶/视频无法区分（清风/明月/
// 子涵同理），不再静默落，改 clarify 明示询问（回执写清没改+
// 明确形说法），明确形随后落卡——可见询问不是静默丢弃。
// - 日常句不动也不弹窗：第三人称（我叫他哥哥/叫我帮他）、
//   动作/提醒短语（叫我起床/以后叫我多喝水）、疑问整类含嵌入
//   疑问（叫我有什么事/几点了）、指代名、X了、叠字动词+宾、
//   裸「我叫+称谓」（我叫妈妈=我在喊人，称呼字段不受限）。
// - 动词性姓氏（关/戴/涂/安/许/赖/胡等，见 VERB_SURNAMES）
//   裸形/半明确形与动宾祈使同形（叫我关门），整类 clarify，
//   明确形/引号/组合句仍落；非动词姓（顾惟/王小明）保落。
// - 落卡带可见回执+版本可回滚；误改比多问一句伤。
const THIRD_PERSON_START=/^(?:他|她|它|他们|她们|它们|人家|别人|对方|那位|这位|那个|这个|那些|这些|你|你们|我|我们|咱们)/u
const KIN_OF_OTHER=/^我(?:的)?(?:爸|妈|哥|姐|弟|妹|爷|奶|叔|姨|伯|姑|舅|朋友|同事|同学|老师|老板|对象|男朋友|女朋友|老公|老婆|儿子|女儿|孩子)/u
// 常见日常动作短语：只用来避免给闹钟/日常句弹窗；没列到的动词
// 短语走含糊询问，不会静默落卡，所以不需要无限列举。
const ACTION_PHRASES=new Set('起床 吃饭 睡觉 喝水 洗澡 洗脸 刷牙 上学 上班 下班 回家 出门 开会 回电话 打电话 接电话 买菜 做饭 穿衣 休息 工作 学习 写作业 看书 玩游戏 提醒我 叫醒我 出去 进来 过来 过去 回来 回去 起来 下去 上来 一声 一下 集合 出发 开饭 洗手 漱口 穿鞋 脱鞋 上厕所 站住 停下 坐下 躺下 蹲下 低头 抬头 转身 回头 伸手 张嘴 闭眼 睁眼 张开 干活 干饭'.split(' '))
// 含糊名词：可能是昵称也可能是日常名词（李子/金子/颜色），
// 裸形明示询问，不静默落卡也不静默吞掉。
const DAILY_WORDS=new Set('陈旧 王八 马桶 李子 金子 石子 黄色 白色 黑色 红色 蓝色 绿色 紫色 粉色 灰色 金色 银色 刘海'.split(' '))
// 日常谓词/副词/指代整类（裸形与半明确形不动不弹窗）：
// 疑问祈使、状态情绪、认知、时间方位、问候回应、日常物件。
// 这类词作真昵称时用明确形/引号/组合句落卡（逃生口），
// 所以只拦裸形与半明确形，不拦 explicit/quoted/组合/禁用。
const DAILY_PREDICATES=new Set(('小心 注意 当心 留神 提防 警惕 '
  +'冷静 振作 放松 安静 镇定 淡定 坚强 勇敢 努力 坚持 加油 清醒 醒醒 挺住 撑住 稳住 忍住 不慌 别慌 '
  +'高兴 开心 快乐 难过 伤心 生气 愤怒 害怕 恐惧 担心 忧虑 紧张 兴奋 激动 疲惫 困倦 难受 舒服 不舒服 头疼 头痛 发烧 感冒 咳嗽 生病 健康 平安 幸福 满足 失望 绝望 后悔 遗憾 害羞 尴尬 无聊 寂寞 孤单 想念 思念 喜欢 讨厌 '
  +'知道 明白 清楚 记得 忘了 以为 觉得 认为 希望 想要 需要 应该 可以 能够 愿意 认识 '
  +'马上 立刻 立即 赶紧 赶快 快点 慢点 早点 晚点 轻点 重点 大点 小点 多点 少点 好点 稳点 准点 先走 先别 慢慢 快快 轻轻 悄悄 偷偷 渐渐 常常 时时 天天 年年 总是 经常 偶尔 已经 正在 刚刚 刚才 后来 以前 以后 现在 今天 明天 昨天 前天 后天 今晚 明早 昨晚 早上 晚上 中午 下午 凌晨 半夜 时候 时间 东西 问题 事情 地方 '
  +'谢谢 不用 不客气 对不起 没关系 没事 好的 可以 不可以 没问题 有问题 晚安 早安 午安 再见 拜拜 回见 明天见 您好 大家好 早上好 晚上好 辛苦了 恭喜 生日快乐 新年快乐 '
  +'自己 本人 大家 某人 某位 各位 诸位 彼此 电话 手机 微信 地址 号码 账号 密码 快递 外卖 救护车 跑腿 车 出租车 火车 地铁 公交 飞机 '
  +'这里 那里 这边 那边 上面 下面 里面 外面 前面 后面 左面 右面 左边 右边 上边 下边 里边 外边 前边 后边 旁边 对面 中间 '
  +'居然 竟然 忽然 突然 终于 总算 难怪 其实 甚至 尤其 特别 非常 比较 更加 只好 必须 '
  +'毕业 成功 失败 胜利 冠军 富有 贫穷 手术 '
  +'人 饭 水 茶 酒 书 钱 事 话 '
  +'算了 好了 行了 够了 得了 罢了 晚了 早了 迟了 对了 有了 没了 累了 困了 饿了 渴了 病了 懂了 好好').split(' '))
// 动词/功能字：裸形双字名两字都不该是这类字（起床/扫地/难过
// 这类动词短语进含糊询问或日常，不落卡）。
// 动词字表按常见动词性语素扩：叠字动词（试试/陪陪）与
// 动宾短语（结婚/毕业）因此不再冒充双字昵称；含这类字的
// 真昵称走含糊询问+明确形，不静默落卡。
const VERB_CHARS=new Set('起吃喝睡洗上回开买做看听写唱跳跑游扫打接送拿放走来去站坐躺笑哭说讲读画玩找帮喊醒穿脱关锁推拉搬抬提抱亲摸滚停等叫让给把被过出入进到上下前后左右试尝闻陪逛聊歇猜谢拜干懂知记忘认集发蹲跪趴弯伸闭睁转哄劝骂踢咬扶背带救结毕旅购售租借贷赚赔赢输赛练考教医治护摘采捡拾扔丢抛砸撞碰嚼咽吐咳喘洒泼浇淋恨怕惧忧困饿渴累疼病离加请休怀住抽熬失付退收签换投举报夸续复消败胜动'.split(''))
const FUNCTION_CHARS=new Set('的了是就也都还很不没在和与或而但如果因为所以这那哪谁什么怎么一二三四五六七八九十个们吗呢吧啊呀哦嗯可要会能想去来嘛啥咋么啦哇哎唉哼着地得才刚正再又已曾将'.split(''))
// 姓氏表只留常见姓：山/明/月/星/云/风/海/天是名词昵称首字
// 不是强名字形态（明月/山月/星河裸形 clarify）；查/司/游/单/
// 包/位等冷门姓与查岗/司机/游泳/单身/包子同形，裸形 clarify、
// 明确形落卡，不为冷门姓静默放行整类日常名词。
const SURNAMES=new Set('王李张刘陈杨黄赵周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武莫贺赖龚文庞樊兰殷施陶洪翟安颜倪严牛温芦季俞章鲁葛伍韦申尤毕聂丛焦向柳邢路岳齐梅庄辛管祝左涂谷祁时舒耿牟卜詹关苗凌费纪靳盛童欧甄项曲成阳裴席卫屈鲍覃霍翁隋甘景薄柏宁柯阮桂闵晏言'.split(''))
const COMPOUND_SURNAMES=['欧阳','司马','上官','诸葛','东方','皇甫','尉迟','公孙','轩辕','令狐','宇文','长孙','慕容','司徒','司空','端木','巫马','南宫','夏侯','澹台','公冶','宗政','濮阳','淳于','太叔','申屠','仲孙','钟离','鲜于','闾丘','亓官','司寇','颛孙','乐正','壤驷','公良','拓拔','夹谷','宰父','谷梁','段干','百里','东郭','南门','呼延','归海','羊舌','微生','梁丘','左丘','东门','西门','第五']
// 动词性姓氏（姓氏表逐字扫后整类）：首字在现代日常汉语里
// 常用作动词、能带头组成动宾/动补祈使短语的姓（关门/戴帽子/
// 涂口红/安排/许愿/赖床/胡闹/管事/祝福/盛饭/费心/温水/
// 张贴/陈列/谢幕/杜绝/任命/成家…）。这类姓裸形/半明确形
// 与日常祈使整句同形（叫我关门 vs 叫我开门），不再算强名字
// 形态，降 clarify 明示询问；明确形/引号/组合句仍落（真叫
// 关门/胡歌的人走明确形）。判定边界：只收日常动词带头义，
// 名词/形容词/副词同形姓（高铁/夏天/周末/辛苦/焦虑）与
// 文言束缚语素（言说/卫国/陶冶/顾家，顾惟/言朔保落）不进
// 这批；苏醒/毕业已由动词字/日常谓词规则拦下，不重复收。
// 称谓后缀（关老师）、亲属后缀（胡哥）、小/阿+X、复姓
// （申屠/左丘）称呼义占主导，不受此限，照常强形态。
const VERB_SURNAMES=new Set('张陈胡罗谢许杜戴任雷贺赖施安温申向齐管祝涂舒关费盛成屈曲凌甄纪康余熊武左严莫'.split(''))
// 裸称谓（可直接喊人的敬称/亲属/职业头衔）：作称呼强形态、
// 裸「我叫X」落 name 时 daily。司机/警察/学生这类职业名词
// 裸形与召唤服务同形，不进此表（裸形 clarify），只认姓+职业
// 后缀形（王司机/王警察，见 TITLE_SUFFIX）。单字亲属整类
// （爸/妈/爹/娘/爷/奶/叔/姨/伯/姑/舅/嫂/婶/婆/弟/妹/儿/
// 娃/囡/哥/姐）与子女辈亲属（孙子/孙女/儿媳/儿子/女儿/侄子/
// 女婿/媳妇…）同理：裸「我叫爸/孙子」是喊人不是自报名字，
// 不得借道单字名/孙姓强形态静默覆盖 name；叫我爸落 callName、
// 明确形/引号/组合句落 name、禁用照常，均不受此限。
const TITLE_WORDS=/^(?:先生|小姐|女士|老师|姐姐|哥哥|妹妹|弟弟|宝贝|宝宝|老公|老婆|主人|亲爱的|同学|大人|长官|殿下|大哥|大姐|小妹|小弟|老哥|老姐|阿姨|叔叔|伯伯|姑姑|舅舅|爷爷|奶奶|爸爸|妈妈|哥|姐|爸|妈|爹|娘|爷|奶|叔|姨|伯|姑|舅|嫂|婶|婆|弟|妹|儿|娃|囡|孙子|孙女|儿媳|儿媳妇|孙媳|孙媳妇|儿子|女儿|侄子|侄女|侄儿|外甥|外甥女|外孙|外孙女|重孙|重孙女|女婿|媳妇|校长|老板|经理|主任|师傅|师父|大夫|医生|护士|律师|博士|教授|院长|队长|班长|组长|科长|局长|部长|主席|所长|处长|厅长|省长|市长|县长|镇长|村长|厂长|站长|馆长|社长|会长|团长|营长|连长|排长|首长|将军|元帅|司令|政委|领导|干部|前辈|师兄|师姐|师弟|师妹|学长|学姐|陛下|阁下|姑娘|公子|少爷|太太|夫人|老爷|嫂子|婶子|婆婆|公公|外公|外婆|姥爷|姥姥|表哥|表姐|堂哥|堂姐|二哥|二姐|三哥|三姐|大嫂|二嫂|三嫂|大婶|二婶|二叔|三叔|二姨|三姨|二舅|三舅|二姑|三姑|二伯|三伯|二爷|三爷|二奶|三奶|副校长|副经理|副主任|副部长|副主席|副院长|副队长|副局长|副所长|副处长|副厅长|副省长|副市长|副县长|副镇长|副村长|副厂长|副站长|副馆长|副社长|副会长|副团长)$/u
// 称谓后缀整类（姓/复姓/小大老阿+后缀是本人称呼）：职业头衔
// （校长/老板/经理/主任/师傅/大夫/律师/博士/院长/…长/总/董/
// 工）、职业名词（司机/厨师/保姆/警察/学生/…员/…师/…官/…者/
// …人）、亲属（阿姨/叔叔/爷爷/大哥/大妈/单字爸妈弟妹儿娃囡…/
// 子女辈孙子孙女儿媳儿子女儿侄子女婿媳妇…）、敬称
// （先生/老师/同学/姑娘/太太…）。只堵裸「我叫+称谓」落 name
// （我在喊人），叫我+称谓落 callName 不受影响（强形态）。
const TITLE_SUFFIX=/^(?:老公|老婆|主人|亲爱的|小妹|小弟|老哥|老姐|先生|小姐|女士|老师|同学|大人|长官|殿下|哥哥|姐姐|弟弟|妹妹|宝贝|宝宝|姑娘|公子|少爷|太太|夫人|老爷|陛下|阁下|前辈|师兄|师姐|师弟|师妹|师父|师母|学长|学姐|学弟|学妹|校友|老乡|朋友|同事|邻居|客人|顾客|客户|会员|学员|队员|团员|党员|干部|领导|将军|元帅|司令|参谋|政委|首长|校长|老板|经理|主任|师傅|大夫|医生|护士|律师|博士|教授|院长|队长|班长|组长|科长|局长|部长|主席|所长|处长|厅长|省长|市长|县长|镇长|村长|厂长|站长|馆长|社长|会长|团长|营长|连长|排长|家长|兄长|理事长|董事长|秘书长|参谋长|审判长|总经理|总监|总理|总统|总管|总工|总编|副总|老总|总|董|工|司机|厨师|保姆|警察|民警|交警|特警|武警|学生|秘书|助理|会计|编辑|记者|作家|画家|歌手|演员|导演|教练|裁判|法官|警官|军官|保安|保洁|顾问|专家|大师|主持人|经纪人|制作人|发言人|负责人|工程师|设计师|建筑师|理发师|美容师|摄影师|化妆师|技师|讲师|导师|牧师|军师|法师|会计师|程序员|管理员|服务员|营业员|售货员|收银员|快递员|保育员|辅导员|指导员|教导员|研究员|技术员|操作员|驾驶员|乘务员|列车员|检票员|售票员|清洁员|消防员|警卫员|通讯员|宣传员|检察官|指挥官|外交官|审判官|执行官|研究生|实习生|博士生|硕士生|本科生|高中生|初中生|小学生|大学生|留学生|毕业生|企业家|科学家|艺术家|音乐家|文学家|政治家|书法家|舞蹈家|歌唱家|收藏家|美食家|作者|读者|患者|志愿者|工作者|劳动者|选手|棋手|射手|水手|舵手|鼓手|木匠|铁匠|石匠|鞋匠|花匠|瓦工|电工|钳工|焊工|清洁工|环卫工|士兵|战士|军人|农民|渔民|牧民|村民|市民|居民|工人|商人|艺人|诗人|主播|网红|博主|店主|摊主|房东|租客|乘客|旅客|游客|观众|听众|粉丝|网友|队友|室友|舍友|战友|工友|副校长|副经理|副主任|副部长|副主席|副院长|副队长|副局长|副所长|副处长|副厅长|副省长|副市长|副县长|副镇长|副村长|副厂长|副站长|副馆长|副社长|副会长|副团长|副董事长|副总经理|校医|军医|法医|兽医|牙医|中医|西医|翻译|导游|领队|空姐|空少|地勤|建筑工|装修工|木工|油漆工|店长|副店长|大嫂|二嫂|三嫂|大婶|二婶|二叔|三叔|二姨|三姨|二舅|三舅|二姑|三姑|二伯|三伯|二爷|三爷|二奶|三奶|阿姨|叔叔|爷爷|奶奶|爸爸|妈妈|伯伯|姑姑|舅舅|大哥|大姐|大叔|大爷|大妈|大伯|大姑|大舅|二哥|二姐|三哥|三姐|表哥|表姐|表弟|表妹|堂哥|堂姐|堂弟|堂妹|嫂子|婶子|婆婆|公公|丈人|岳父|岳母|外公|外婆|姥爷|姥姥|孙子|孙女|儿媳|儿媳妇|孙媳|孙媳妇|儿子|女儿|侄子|侄女|侄儿|外甥|外甥女|外孙|外孙女|重孙|重孙女|女婿|媳妇|爷|奶|叔|姨|伯|姑|舅|嫂|婶|婆|公|哥|姐|爸|妈|爹|娘|弟|妹|儿|娃|囡)$/u
// 后缀类兜底：姓+…员/…官/…师/…者（王程序员/王检察官/
// 王工程师/王志愿者同类未列举的）、姓+双字人（王主持人同类）。
const TITLE_SUFFIX_CLASS=/^(?:[\p{Script=Han}]{1,2}(?:员|官|师|者)|[\p{Script=Han}]{2}人)$/u
const clarifyAction=(field,value,reason='')=>({kind:'clarify',field,value,reason,
  receipt:reason==='conflict'
    ?`一句里有两个不同的${field==='pronoun'?'代词':field==='name'?'名字':'称呼'}，先没改，请只说一个。`
    :reason==='third-person'
    ?`「${value}」像是第三人称，先没把${field==='name'?'名字':'称呼'}改成它。如果这真是你想要的，请在身份卡里改。`
    :field==='pronoun'
    ?`没确定你要把代词改成「${value}」，先没改。如果是，请说「用${value}称呼我」。`
    :`没确定你是不是要把${field==='name'?'名字':'称呼'}改成「${value}」，先没改。如果是，请说「${field==='name'?'我的名字是':'称呼我为'}${value}」。`})
// 强名字形态（裸形/半明确形静默落卡的唯一口径）：姓氏+名
// （含复姓）、叠字名、亲属/职业称谓、小/阿+X、单字名、英文。
// 普通双字名词（清风/散步/奶茶）不在内，裸形 clarify。
const GENERIC_SINGLE=new Set('人饭水茶酒书钱事话车'.split(''))
function strongNameForm(name){
  if(/^[A-Za-z][A-Za-z0-9._-]{0,19}$/u.test(name))return true
  if(!/^[\p{Script=Han}]+$/u.test(name)||DAILY_WORDS.has(name))return false
  // 称谓整类（裸称谓/姓+职业头衔/姓+亲属/小大老阿+称谓/
  // 老王小王式姓称呼）作称呼是强形态；全名+称谓（小明同学）
  // 更像第三人，不在内。落 name 时由 titleForm 在 classify
  // 里先行 daily（我在喊人），此处只管 callName/强形态判定。
  if(titleForm(name))return true
  // 全名+称谓（小明同学/王小明老师）更像第三人：称谓后缀
  // 前缀不是姓/小大老阿时不算强形态，clarify，不借道小+X。
  for(let i=1;i<name.length;i++)if(TITLE_SUFFIX.test(name.slice(i)))return false
  const chars=[...name]
  // 小/阿+X：X 含动词/功能字（小睡/阿去）不算。
  if(/^(?:小|阿)[\p{Script=Han}]{1,4}$/u.test(name)
    &&!chars.slice(1).some(c=>VERB_CHARS.has(c)||FUNCTION_CHARS.has(c)))return true
  // 叠字：动词性姓氏叠字是动词重叠祈使同形（管管/安安），
  // 不算叠字名强形态，裸形 clarify、明确形落。
  if(chars.length===2&&chars[0]===chars[1])
    return !VERB_CHARS.has(chars[0])&&!FUNCTION_CHARS.has(chars[0])&&!VERB_SURNAMES.has(chars[0])
  const compound=COMPOUND_SURNAMES.find(s=>name.startsWith(s))
  if(compound&&chars.length-compound.length>=1&&chars.length-compound.length<=2)
    return !chars.slice(compound.length).some(c=>VERB_CHARS.has(c)||FUNCTION_CHARS.has(c))
  // 姓氏+名：动词性姓氏整类排除（关门/胡歌裸形同口径
  // clarify），非动词姓（顾惟/王小明/李雷）照常强形态。
  if(SURNAMES.has(chars[0])&&chars.length>=2&&chars.length<=3)
    return !VERB_SURNAMES.has(chars[0])
      &&!chars.slice(1).some(c=>VERB_CHARS.has(c)||FUNCTION_CHARS.has(c))
  if(chars.length===1)
    return !VERB_CHARS.has(name)&&!FUNCTION_CHARS.has(name)&&!GENERIC_SINGLE.has(name)&&!VERB_SURNAMES.has(name)
  return false
}
// 称谓形态整类（亲属/职业/敬称）：作称呼是强形态（叫我大哥
// 落 callName），但裸「我叫X」落 name 时日常义是「我在喊人」
// （我叫妈妈/老师/大哥），整类不放行、daily 不弹窗；真名
// 叫大哥走明确形（我的名字是大哥）/引号/组合句逃生口。
function titleForm(name){
  if(TITLE_WORDS.test(name))return true
  if(/^(?:大|小|老|阿)(?:哥|姐|弟|妹|叔|姨|伯|姑|舅|爷|奶|爸|妈)(?:哥|姐|弟|妹)?$/u.test(name))return true
  // X哥/X姐亲属称谓（强哥/表姐）；动词/功能字起头不算。
  const kinSuffix=name.match(/^([\p{Script=Han}])(?:哥|姐)$/u)
  if(kinSuffix&&!VERB_CHARS.has(kinSuffix[1])&&!FUNCTION_CHARS.has(kinSuffix[1]))return true
  // 前缀+称谓后缀：单姓（王校长/王总/王阿姨）、复姓（欧阳
  // 校长）、小大老阿（小校长/大老板）、小大老阿+姓（小王校长）。
  // 全名+称谓（小明同学/王小明老师）前缀不是姓，不算。
  const rests=[]
  const compound=COMPOUND_SURNAMES.find(s=>name.startsWith(s))
  if(compound)rests.push(name.slice(compound.length))
  const chars=[...name]
  if(chars.length>1&&SURNAMES.has(chars[0]))rests.push(chars.slice(1).join(''))
  if(chars.length>1&&/^(?:小|大|老|阿)$/u.test(chars[0])){
    const rest=chars.slice(1).join('');rests.push(rest)
    const restCompound=COMPOUND_SURNAMES.find(s=>rest.startsWith(s))
    if(restCompound)rests.push(rest.slice(restCompound.length))
    else if(rest.length>1&&SURNAMES.has([...rest][0]))rests.push([...rest].slice(1).join(''))
    // 老王/小王/大王/阿胡式姓称呼（小明/阿强非姓，不在内）。
    if(chars.length===2&&SURNAMES.has(chars[1]))return true
  }
  return rests.some(r=>TITLE_SUFFIX.test(r)||TITLE_SUFFIX_CLASS.test(r))
}
// 值分类：ok 落卡 / daily 日常句不动 / ambiguous 含糊询问 /
// invalid 不是纠正形。explicit=明确形或组合句上下文（意图强），
// semi=半明确形（请/以后叫我X），与裸形同口径甚至更严：
// 只认强名字形态，提醒短语整句日常优先。疑问整类（含嵌入
// 疑问）与指代名在任何形态下都不落卡也不弹窗；第三人称、
// 动词+他/她、动作短语裸形/半明确形同理。日常谓词类（冷静/
// 别闹/快点/试试）只拦裸形与半明确形，明确形/引号/组合句是
// 真昵称的逃生口，禁用形只进禁用名单。
function classifyCallValue(raw,{explicit=false,field=''}={}){
  const v=str(raw).replace(/(?:吧|啦|啊|呀|哦|哇|就好|就行)+$/u,'')
  const quoted=v.match(/^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|'([^']+)')$/u)
  const name=quoted?quoted.slice(1).find(Boolean):v
  if(!name||name.length>20||/[\r\n，。！？,!?；;「」“”"'\s]/u.test(name))return{status:'invalid',value:name||''}
  // 疑问整类：疑问词起头、嵌入疑问（有什么事/几点了/有没有）、
  // 疑问语气尾、X不X/X没X 反复问。任何形态都不落不弹窗
  // （哪吒这类含哪的名不在嵌入疑问短语形内，裸形 clarify）。
  if(/^(?:干嘛|干啥|干什么|为啥|为什么|为何|何必|何苦|何况|何尝|怎么|怎样|咋样|咋办|咋了|什么|啥|如何|难道|莫非|是否|能否|可否)/u.test(name)
    ||/(?:什么|啥|有没有)/u.test(name)
    ||/哪(?:里|儿|个|些|边|位|天|年|月|日|时|种|样)/u.test(name)
    ||/几(?:点|个|位|天|年|月|日|时|岁|次|钱)/u.test(name)
    ||/怎么(?:了|办|样|回事)/u.test(name)
    ||/^谁(?:的|来|去|在|是|说|叫)?$/u.test(name)
    ||/^(?:几|多少)(?:个|位|天|年|月|日|时|点|钱|岁)?$/u.test(name)
    ||/(?:吗|嘛|呢|么|啥)$/u.test(name)
    ||/^(.{1,3})(?:不|没)\1$/u.test(name))return{status:'daily',value:name}
  // 指代名整类：说的是名字本身，不是名字。
  if(/^(?:我|你|他|她|它)?的?(?:全名|大名|小名|昵称|网名|名字|称呼|代词|真名|原名|本名|学名|艺名|笔名|花名|乳名|英文名|中文名|姓名|称谓|名)$/u.test(name))
    return{status:'daily',value:name}
  if(THIRD_PERSON_START.test(name)||KIN_OF_OTHER.test(name))
    return{status:explicit||quoted?'ambiguous':'daily',value:name,reason:'third-person'}
  // 动词+他/她/它整类（叫我帮他/等她/给他钱）：裸形/半明确形
  // 是日常句，不弹窗；明确形/引号/组合里才明示询问。
  if(/[他她它]/u.test(name))
    return{status:explicit===true||quoted?'ambiguous':'daily',value:name}
  if(ACTION_PHRASES.has(name)||/(?:一声|一下|听听|看看|说说|的时候|一下子)/u.test(name)||/(?:过来|过去|回来|回去|起来|下去|上来|出去|进来)$/u.test(name))
    return{status:'daily',value:name}
  if(!quoted&&explicit!==true&&/(?:起床|吃饭|睡觉|回电话|打电话|接电话)$/u.test(name)&&name.length>2)return{status:'daily',value:name}
  // 日常谓词整类（裸形/半明确形）：祈使、状态、副词、指代、
  // 叠字动词、否定祈使、程度祈使、有/没+事、动词+我、提醒
  // 短语（多喝水/早点睡/少熬夜/记得X/提醒我X）、去/来+动作、
  // 叠字动词+宾（帮帮我/看看书）、X了。提醒句整句日常优先，
  // 不弹窗；强名字+了（顾惟了）才明示询问。
  if(!quoted&&explicit!==true){
    const redup=name.match(/^(.)\1看?$/u)
    const redupObj=name.match(/^(.)\1(?:我|你|他|她|它|一下|一会儿?|看|[\p{Script=Han}])$/u)
    if(DAILY_PREDICATES.has(name)
      ||/^(?:别.{1,2}|不要.{1,3}|不许.{1,3}|禁止.{1,3})$/u.test(name)
      ||/^(?:快|慢|早|晚|轻|重|大|小|多|少|好|稳|准|狠|松|紧|远|近|高|低)(?:点儿|些儿|一点儿|一些儿|点|些|一点|一些)$/u.test(name)
      ||/^(?:小心|注意|当心|冷静|放松|安静|镇定|淡定|努力|坚持|加油|开心|高兴|振作|勇敢|坚强)(?:点儿|些儿|一点儿|一些儿|点|些|一点|一些)$/u.test(name)
      // 程度祈使整类（小声点/小点声/大声些/轻手点/快步点儿，
      // 与快点/慢点/轻点同类）：小前缀曾借道小+X 强形态静默
      // 改称呼，裸形/semi 一律 daily 不弹窗；明确形/引号/组合
      // 句是真昵称逃生口。程度标记整类（点/些/点儿/些儿/一点/
      // 一些/一点儿/一些儿）正倒装同口径：维度+标记（小声点儿）
      // 与标记+维度（小点儿声/小些儿劲/小一点儿力）都 daily，
      // 不再只认小点声一形。维度字外的 小/阿+标记+X 或
      // 小/阿+X+标记拿不准，在下方降 clarify，不静默落
      // （小明/小顾/小惟保落）。
      ||/^(?:再|更)?(?:小|大|轻|重|快|慢)(?:声|力|劲|口|步|手|脚|心|胆|嘴|气|音|量|快|慢|轻|重|大|小|多|少|高|低|远|近|松|紧|稳|准|狠|早|晚)(?:点儿|些儿|一点儿|一些儿|点|些|一点|一些)$/u.test(name)
      ||/^(?:再|更)?(?:小|大|轻|重|快|慢|多|少)(?:点儿|些儿|一点儿|一些儿|点|些|一点|一些)(?:声音|力气|脾气|动静|嗓门|声|力|劲|口|步|手|脚|心|胆|嘴|气|音|量)$/u.test(name)
      ||/^(?:声|声音)(?:小|大|轻|重)(?:点儿|些儿|一点儿|一些儿|点|些|一点|一些)$/u.test(name)
      ||/^(?:有|没|没有)(?:事|空|问题|时间|办法|关系|钱|病|毒|缘|福|事儿|空儿)$/u.test(name)
      ||/^(?:陪|帮|救|等|找|喊|带|送|接|抱|亲|摸|拉|推|扶|背|哄|劝|爱|想|念|恨|怕|夸)(?:我|你|一会|一会儿)$/u.test(name)
      ||/^(?:陪|帮|等|找|带|送|接|抱|亲|摸|拉|推|扶|背|哄|劝)我.{1,4}$/u.test(name)
      ||/^.{1,2}死$/u.test(name)
      ||/^(?:快点|慢点|早点|晚点|赶紧|赶快|立刻|马上|小心|注意|当心|记得|别忘了?|提醒我|叫醒我).{1,5}$/u.test(name)
      ||/^(?:早|晚)(?:睡|起)$/u.test(name)
      ||(/^(?:多|少)[\p{Script=Han}]{2,4}$/u.test(name)&&[...name].some(c=>VERB_CHARS.has(c)))
      ||/^(?:去|来)[\p{Script=Han}]{1,4}$/u.test(name)
      ||/^[一二三四五六七八九十两几](?:个|位|天|年|月|日|时|点|次|遍|下|会儿|会)$/u.test(name)
      ||(redup&&(VERB_CHARS.has(redup[1])||FUNCTION_CHARS.has(redup[1])))
      ||(redupObj&&(VERB_CHARS.has(redupObj[1])||FUNCTION_CHARS.has(redupObj[1]))))
      return{status:'daily',value:name}
    if(/了$/u.test(name)&&name.length>=2)
      return strongNameForm(name.slice(0,-1))
        ?{status:'ambiguous',value:name}:{status:'daily',value:name}
  }
  // 小/阿+X+程度标记（小明点/小红点）与小/阿+程度标记+X
  // （小点儿明/小点明/阿点儿声，维度未列举的倒装形）拿不准：
  // 程度标记紧贴小/阿即破强形态，不借道静默落，clarify 明示
  // 询问；已知程度维度形已在上方 daily，明确形/引号/组合句
  // 逃生口不变。
  if(!quoted&&explicit!==true&&(/^(?:小|阿)[\p{Script=Han}]{1,2}(?:点儿|些儿|一点儿|一些儿|点|些|一点|一些)$/u.test(name)
    ||/^(?:小|阿)(?:点儿|些儿|点|些)[\p{Script=Han}]+$/u.test(name)))
    return{status:'ambiguous',value:name}
  const questionSuffix=name.match(/^(.+?)(?:好吗|行吗|可以吗)$/u)
  if(questionSuffix&&!quoted)return{status:'ambiguous',value:questionSuffix[1]}
  // 裸「我叫+称谓」落 name 整类 daily（我在喊人），不弹窗；
  // 称呼字段（叫我大哥）与明确形/引号/组合句不受此限。
  if(field==='name'&&!quoted&&explicit!==true&&titleForm(name))
    return{status:'daily',value:name}
  if(quoted||explicit===true)return name.length<=12?{status:'ok',value:name}:{status:'ambiguous',value:name}
  // 裸形/半明确形同口径：只认强名字形态静默落卡；普通双字
  // 名词昵称（清风/子涵）与活动/服务名词（散步/奶茶/警察）
  // 无法区分，一律 clarify 明示询问，明确形随后落卡。
  if(strongNameForm(name))return{status:'ok',value:name}
  if(name.length===1&&(VERB_CHARS.has(name)||FUNCTION_CHARS.has(name)))
    return{status:'daily',value:name}
  return{status:'ambiguous',value:name}
}
const valueAction=(field,raw,opts={})=>{
  const c=classifyCallValue(raw,{...opts,field})
  if(c.status==='ok')return field==='banCallName'?{kind:'banCallName',value:c.value}:{kind:'set',field,value:c.value}
  // 禁用第三人称称呼是安全方向（只进禁用名单，永不落成称呼本身）。
  if(field==='banCallName'&&c.reason==='third-person')return{kind:'banCallName',value:c.value}
  if(c.status==='ambiguous')return clarifyAction(field==='banCallName'?'callName':field,c.value,c.reason||'')
  return null
}
// 单子句解析。combo=true 表示已在组合句里（上下文是纠正），
// 裸「用她」「不要用他」只在组合里成立，单独说不算纠正。
function parseCorrectionClause(text,{combo=false}={}){
  const t=str(text).replace(/[。！!~～]+$/u,'');if(!t)return null
  let m=t.match(/^(?:请)?(?:以后|今后|从现在起)?(?:不要|别|不许|禁止)(?:再)?(称呼我为|叫我)(.+?)(?:了|啦)?$/u)
  if(m)return valueAction('banCallName',m[2],{explicit:true})
  m=t.match(/^(?:请|以后|今后|从现在起|就)+(称呼我为|叫我)(.+)$/u)
  if(m)return valueAction('callName',m[2],{explicit:m[1]==='称呼我为'?true:'semi'})
  m=t.match(/^(称呼我为|叫我)(.+)$/u)
  if(m)return valueAction('callName',m[2],{explicit:m[1]==='称呼我为'||combo})
  m=t.match(/^(?:我的称呼(?:是|叫)|称呼是)(.+)$/u)
  if(m)return valueAction('callName',m[1],{explicit:true})
  m=t.match(/^(?:请)?(?:不要|别|不许|禁止)(?:再)?用(他|她|它|ta)(?:来)?(?:称呼|形容|指)我(?:了|啦)?$/iu)
  if(m)return{kind:'banPronoun',value:m[1].toLowerCase()}
  m=t.match(/^(?:请)?(?:(?:称呼|形容|指)我(?:时)?用(她|他|它|ta)|用(她|他|它|ta)(?:来)?(?:称呼|形容|指)我|(?:我的)?代词(?:是|用)(她|他|它|ta))(?:吧|就好)?$/iu)
  if(m)return{kind:'set',field:'pronoun',value:(m[1]||m[2]||m[3]).toLowerCase()}
  if(combo){
    m=t.match(/^(?:请)?(?:不要|别)(?:再)?用(他|她|它|ta)(?:了|啦)?$/iu)
    if(m)return{kind:'banPronoun',value:m[1].toLowerCase()}
    m=t.match(/^(?:请)?用(她|他|它|ta)(?:吧|就好)?$/iu)
    if(m)return{kind:'set',field:'pronoun',value:m[1].toLowerCase()}
  }
  m=t.match(/^(?:我的名字(?:是|叫)|我名字(?:是|叫))(.+)$/u)
  if(m)return valueAction('name',m[1],{explicit:true})
  // 我叫了/我叫过/我叫的X 是叫了东西/人，不是自报名字。
  if(/^我叫(?:了|过|的)/u.test(t))return null
  m=t.match(/^我叫(.+)$/u)
  if(m)return valueAction('name',m[1],{explicit:combo})
  return null
}
const correctionShaped=t=>/^(?:请|以后|今后|从现在起)?(?:不要|别|不许|禁止)?(?:再)?(?:叫我|称呼我|我叫|我的名字|我名字|我的称呼|用[他她它]|不要用[他她它]|别用[他她它])/u.test(str(t))
function combineActions(actions){
  const deduped=[]
  for(const a of actions){
    if(!a)continue
    if(deduped.some(x=>x.kind===a.kind&&x.field===a.field&&x.value===a.value))continue
    deduped.push(a)
  }
  if(!deduped.length)return null
  // 冲突（同字段两个值、禁与设同值、禁代词与设同一代词）不猜，询问。
  const sets=deduped.filter(a=>a.kind==='set')
  for(const a of sets){
    if(sets.some(b=>b!==a&&b.field===a.field&&b.value!==a.value))return clarifyAction(a.field,a.value,'conflict')
    if(a.field==='callName'&&deduped.some(b=>b.kind==='banCallName'&&b.value===a.value))return clarifyAction('callName',a.value,'conflict')
    if(a.field==='pronoun'&&deduped.some(b=>b.kind==='banPronoun'&&b.value===a.value))return clarifyAction('pronoun',a.value,'conflict')
  }
  return deduped.length===1?deduped[0]:{kind:'combo',actions:deduped}
}
export function parseIdentityCorrection(text){
  const t=str(text).replace(/[。！!~～]+$/u,'');if(!t)return null
  if(/[？?]/u.test(t))return null
  // 无逗号组合：不要叫我A叫我B / 不要用他称呼我用她 / 叫我B用她
  let m=t.match(/^((?:不要|别)(?:再)?叫我.+?)(叫我.+)$/u)
    ||t.match(/^((?:不要|别)(?:再)?用[他她它](?:来)?(?:称呼|形容|指)?我?)(用[他她它ta].*)$/iu)
    ||t.match(/^(叫我.+?)(用[她他它ta](?:称呼我)?)$/iu)
  if(m&&!/[，,；;、]/u.test(t)){
    const a=parseCorrectionClause(m[1],{combo:true}),b=parseCorrectionClause(m[2],{combo:true})
    if(a&&b)return combineActions([a,b])
    if(a||b)return combineActions([a,b].filter(Boolean))
  }
  const clauses=t.split(/[，,；;、。]/u).map(s=>s.trim()).filter(Boolean)
  if(clauses.length>1){
    const parsed=clauses.map(c=>parseCorrectionClause(c,{combo:true}))
    if(parsed.every(Boolean))return combineActions(parsed)
    // 有子句是纠正、其余也是纠正形但没解析成（第三人称/动作）：
    // 落已确认的那半，另一半明示询问；其余是普通句则整句不动
    // （转述「他说不要叫我先生，叫我小顺」不误触发）。
    if(parsed.some(Boolean)&&clauses.every((c,i)=>parsed[i]||correctionShaped(c))){
      const rest=clauses.filter((c,i)=>!parsed[i])
        .map(c=>{const v=c.replace(/^.*?(?:叫我|我叫)/u,'')
          const cls=classifyCallValue(v,{explicit:true})
          if(cls.status==='daily'||cls.status==='invalid')return null
          return clarifyAction('callName',cls.value,cls.reason||'')})
        .filter(Boolean)
      return combineActions([...parsed.filter(Boolean),...rest])
    }
    return null
  }
  return parseCorrectionClause(t)
}
export function applyIdentityCorrection(card,text,{at}={}){
  const p=parseIdentityCorrection(text)
  if(!p)return{card:normalizeIdentityCard(card),applied:null}
  const actions=p.kind==='combo'?p.actions:[p]
  let current=normalizeIdentityCard(card);const receipts=[]
  for(const a of actions){
    if(a.kind==='clarify'){receipts.push(a.receipt);continue}
    if(a.kind==='banCallName'){
      current=banCallName(current,a.value,{at}).card
      receipts.push(`已禁用称呼「${a.value}」，之后不再这样叫。`);continue
    }
    if(a.kind==='banPronoun'){
      if(current.fields.pronoun===a.value)
        current=setIdentityField(current,'pronoun','',{reason:'用户纠正代词',at}).card
      receipts.push(`已记下不用「${a.value}」称呼你。`);continue
    }
    current=setIdentityField(current,a.field,a.value,{reason:'用户纠正',at}).card
    receipts.push(`已更新${a.field==='callName'?'称呼':a.field==='pronoun'?'代词':'名字'}为「${a.value}」。`)
  }
  return{card:current,applied:{...p,receipt:receipts.join('')}}
}
// 纠正重复 → 追源：扫注入源找仍含旧值/禁用称呼的现行文本
export function scanCorrectionSources({card,records=[],extraTexts=[]}={}){
  const c=normalizeIdentityCard(card);const hits=[]
  const banned=[...c.bannedCallNames]
  for(const r of records){if(r.state!=='current')continue;for(const b of banned)if(r.text?.includes(b))hits.push({source:'record',id:r.id,term:b,text:r.text})}
  for(const x of extraTexts)for(const b of banned)if(str(x.text).includes(b))hits.push({source:x.source||'extra',id:x.id||'',term:b,text:str(x.text)})
  return hits
}

// ---------- 记录库 ----------
// 等级判定深扫：L3 标记常嵌在 currentState/source/history/state 里，
// 只看顶层会把私密降级成 L1 进群聊。正文类字段不扫（文本里提到
// 「私密」不等于等级），只认等级字段与 tags。旧库/服务器行还常把
// 嵌套对象 JSON 字符串化（current_state/history/source 是字符串、
// tags 是 '["L3_intimate"]' 或逗号串），不 parseMaybeJson 深扫
// 同样降级——字符串值只要像 JSON 就解析后继续扫。
export const LEVEL_RANK={L1:1,L2:2,L3:3}
const LEVEL_FIELDS=['level','privacyLevel','privacy_level','privacy','sensitivity','category','scope','visibility','access','confidentiality','classification','tier','security','audience','protection','sharing','permission','permissions','owner','restriction','level3','shareWith','sharedWith','visibleTo','viewers','viewer','allowedUsers','ownerOnly','visibilityLevel','accessLevel','visibleUsers','sharedUsers','accessUsers','permittedUsers','authorizedUsers','readers','ownerId','selfOnly','meOnly','privateOnly','viewerList','shareList','allowedList','visibleList','isOwnerOnly','onlyOwner']
// 正文类字段全表：Latent/旧库正文不只叫 text/content，memory/note/body/
// detail/description/value/name/quote/excerpt/snippet 等正文字段不认，
// 带 L3 标记的条目就会整条丢（或整段当 L1 原文落库泄漏）。
// 顺序即优先级：真正文在前，summary/name 这类弱正文在后，
// {name:'标题',description:'正文'} 取 description 不取 name。
const BODY_FIELDS=['text','content','memory','note','body','fact','statement',
  'detail','details','description','desc','excerpt','snippet','quote','annotation','remark','comment',
  'value','name','summary',
  'memory_text','note_text','body_text','content_text','text_content',
  'detail_text','description_text','excerpt_text','snippet_text','quote_text',
  'memoryText','noteText','bodyText','contentText',
  'detailText','descriptionText','excerptText','snippetText','quoteText',
  'textContent','memoryContent','noteContent','recordText','entryText','messageText',
  'summaryText','detailContent','infoText','fullText','rawText','originalText','factText',
  'statementText','mainText','userText','contentBody','bodyContent','textBody','memoryBody',
  'noteBody','eventText','storyText','diaryText','journalText','logText','insightText',
  'preferenceText','traitText','headlineText','captionText','answerText','promptText',
  'observationText','memoText']
// 正文选取单源：空/空白正文字段跳过取下一正文字段，harvest 与
// 迁移/core 归一化同口径，空 text 不堵真正文。
const WEAK_BODY_FIELDS=['summary','name','value','desc','detail','title']
const SEMANTIC_BODY_FIELDS=['message','entry','memo','observation','info','record','log','journal','diary','insight','preference','trait','headline','caption','answer','prompt','event','story','annotation','remark','comment']
const isBodyFieldName=name=>!/^unknown_?field$/i.test(name)&&(BODY_FIELDS.includes(name)||SEMANTIC_BODY_FIELDS.includes(name)
  ||/(?:Text|Content|Body|Detail|Summary|Note|Value|Message|Record|Info|Data|Field|String)$/.test(name)
  ||/_(?:text|content|body|detail|summary|note|value|message|data|info)$/.test(name)
  ||/^(?:记忆内容|正文内容|记录内容|记忆|内容|正文|记录|摘要|详情|描述|备注|笔记|备忘|日记|故事|事件|感受|想法|心情|梦境|对话)$/.test(name))
const strongBodyText=e=>{
  if(!e||typeof e!=='object')return ''
  const strong=BODY_FIELDS.filter(f=>!WEAK_BODY_FIELDS.includes(f))
    .map(f=>e[f]).find(v=>typeof v==='string'&&v.trim())
  if(strong)return str(strong)
  const semantic=SEMANTIC_BODY_FIELDS.map(f=>e[f]).find(v=>typeof v==='string'&&v.trim())
  if(semantic)return str(semantic)
  const composite=Object.entries(e).find(([k,v])=>typeof v==='string'&&v.trim()
    &&isBodyFieldName(k)&&!WEAK_BODY_FIELDS.includes(k))
  return composite?str(composite[1]):''
}
const firstBodyText=e=>strongBodyText(e)
  ||str(WEAK_BODY_FIELDS.map(f=>e?.[f]).find(v=>typeof v==='string'&&v.trim()))
// [私密] 是显式等级标记不是正文提及：行首标记（可带 bullet/
// 编号列表前缀）升 L3 并剥标记落库（等级字段承载），快照/
// harvest/摘要/画像/行对象/normalize 同口径。标记不在第一行
// （多行正文第二行、summary/currentState 字段）同样算，绝不
// 因只看整条开头降 L1 泄漏。能拆行的面拆行（普通行不整批
// 染 L3），不能拆的整条升 L3。
const LIST_PREFIX_SRC='(?:[-•*·]\\s+|\\d{1,3}\\s*[.、)]\\s*|[（(]\\d{1,3}[）)]\\s*|[①-⑳]\\s*)'
// 判据是原则式不是字形白名单：[私密] 出现在行首近距离内、
// 且前方只有结构性前缀（标点/符号/空白、括号/冒号标签、编号
// token，无正文句）即显式标记——bullet 粘连、+ 列表、> 引用、# 标题、
// 任务框变体（[-]/[/]/[!]/[✓]/☐/☑）、字母/中文/多级编号、
// 表格/脚注/强调/引号包裹同理，任一组合都升 L3 不降 L1。
// 正文里提及 [私密]（前方有正文词，如「他提到[私密]这个词」）
// 不是标记，不升不剥。只放宽私密前缀，普通列表口径
// LIST_PREFIX 不动（见下）。
// 判据是原则式且确定性扫描（不用组合正则回溯）：标记出现在
// 行首近距离内、且前方能被结构 token 扫描器完整消费（标点/
// 符号、括号/强调/冒号/破折标签、编号、日期时间、话题等，
// 无正文句）即显式标记。普通行结束私密段共用同一扫描器，
// 只保留比较/小数/数字括号续行守卫；标签/日期/话题是语义
// 上下文，结束私密段但原文保留，纯结构符号才剥。正文里
// 提及标记（前方有正文句）不是标记，不升不剥不丢。
const CN_ORDINAL_SRC=String.raw`[一二三四五六七八九十百千万亿零〇两甲乙丙丁戊己庚辛壬癸廿卅壹贰叁肆伍陆柒捌玖拾佰仟萬億]`
const TEMPORAL_RE=new RegExp(String.raw`^(?:(?:昨天|今天|明天|前天|后天|今晚|昨晚|明晚|那天|这天|某天|当天|前一晚)(?:上午|下午|晚上|早上|中午|凌晨|傍晚|夜里|深夜|晚|早)?|(?:最近一段时间|这两天|那几天|那段时间|近几天|近来|前阵子|这阵子|过段时间|不久前|不久后|(?:几|数)(?:天|周|个月|月|年)(?:前|后)|一个多(?:月|年|周)(?:前|后)?|(?:上|下|这)个(?:周末|月底|月初)|(?:这|那|近|前|过)(?:阵子|会儿|时候|些天|些日子)|没多久前|前不久|不久(?:之前|之后)|(?:\p{N}+|${CN_ORDINAL_SRC}+)个多(?:星期|月|年)(?:前|后)?|(?:一|两|几|数)个(?:星期|月)(?:前|后)|(?:这|本)个?(?:月末|月初|月底)|月中|年中|季末|季初|(?:这|那|近|前)(?:段时间|些时候|段日子|几年|一年|些年)|那些年|这些年|(?:岁|年|月)(?:末|终)|昨夜|前夜|今晨|明晨|深更半夜|半夜|大清早|一大早|午间|晚间|夜间|周末时分|隔天|头天晚上|当晚|过了一会儿|隔日|转天|回头|事后想想|后来|当时|那时|此时|事后|事前|之后|之前|随后|紧接着|有一天|有一回|那次|上回|下回|头一回|早些时候|晚些时候|好久以前|很久以前|上旬|中旬|下旬|前半夜|后半夜|大半夜|(?:好些|好几|十来|大半个?)(?:天|月|周|年)前|(?:最近|这|前些|前)(?:几天|段时间|些天)|最近|刚才|刚刚|上次|这次|次日|翌日|前几天|过几天|(?:清晨|午后|傍晚|凌晨|深夜|夜深|黄昏|午夜|正午|黎明|入夜|上午|下午|晚上|早上|中午|夜里)(?:时分|时)?)|(?:前|后)(?:\p{N}+|${CN_ORDINAL_SRC}+)(?:天|周|星期|个月|月|年)|(?:上|下)(?:\p{N}+|${CN_ORDINAL_SRC}+)?(?:年|月)|(?:上|这|本)(?:周末|月底|月初)|(?:上|下|本)(?:周|星期)(?:[一二三四五六日天])?(?:上午|下午|晚上|早上|中午|凌晨|傍晚|夜里|深夜|晚|早)?|周末|礼拜[一二三四五六日天]|(?:\p{N}+|${CN_ORDINAL_SRC}+|半个?)(?:天|周|星期|个月|月|年)(?:之|以)?(?:前|后)|(?:月底|月初|月末|年底|年初|年末)(?:时分|时)?(?:之)?(?:前|后)?|(?:明年|去年|今年)(?:初|底|末)?(?:\p{N}{1,2}月(?:\p{N}{1,2}[日号])?)?|(?:上|下|本)个月(?:\p{N}{1,2}[日号]|底|初|末)?|(?:上午|下午|晚上|早上|中午|凌晨|傍晚|夜里|深夜)(?:(?:\p{N}+|${CN_ORDINAL_SRC}+)[点时](?:半|(?:\p{N}+|${CN_ORDINAL_SRC}+)分)?)?|(?:\p{N}+|${CN_ORDINAL_SRC}+)[点时](?:半|(?:\p{N}+|${CN_ORDINAL_SRC}+)分)?|\p{N}{1,2}:\p{N}{2}(?:\s*(?:am|pm|AM|PM)|分)?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)\s+\p{N}{1,2}(?:st|nd|rd|th)?(?:,\s*\p{N}{4})?|\p{N}{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)(?:\s+\p{N}{4})?|\p{N}{4}[-/.]\p{N}{1,2}[-/.]\p{N}{1,2}|\p{N}{1,2}/\p{N}{1,2}|(?:\p{N}{4}年)?\p{N}{1,2}月(?:\p{N}{1,2}[日号])?(?:上午|下午|晚上|早上|中午|凌晨|傍晚|夜里|深夜|晚|早)?|\p{N}{4}年|\p{N}{1,2}号|${CN_ORDINAL_SRC}+月${CN_ORDINAL_SRC}+[日号](?:上午|下午|晚上|早上|中午|凌晨|傍晚|夜里|深夜|晚|早)?|(?:农历)?(?:正月|腊月|冬月|${CN_ORDINAL_SRC}+月)(?:初[一二三四五六七八九十]|廿[一二三四五六七八九]?|卅|${CN_ORDINAL_SRC}+[日号]?)?|(?:周|星期)[一二三四五六日天](?:上午|下午|晚上|早上|中午|凌晨|傍晚|夜里|深夜|晚|早)?|初[一二三四五六七八九十]|廿[一二三四五六七八九]?|卅)(?:里|时|呢|啊|呀|吧)?`,'u')
const NUMBER_RE=new RegExp(String.raw`^(?:第\s*(?:\p{N}+(?:\.\p{N}+)?|${CN_ORDINAL_SRC}+)\s*(?:[\p{Script=Han}]{1,3})?\s*[.、．):：]?|(?:卷|篇|章|节|部|集|回|附录)\s*(?:\p{N}+|${CN_ORDINAL_SRC}+|[A-Za-zＡ-Ｚａ-ｚ])|(?:上|中|下)(?:篇|卷|部|集)|条目\s*(?:\p{N}+|${CN_ORDINAL_SRC}+)|(?:(?:序|终)曲|插曲|番外(?:章|话|篇)|(?:片|卷|章|篇|节)(?:头|尾|首|末)|尾记|插话|闲话|新章|(?:话|幕|场)(?:一|二|三|四|五|六|七|八|九|十)|(?:序章|终章|大结局|外传|前传|后传)(?:一|二|三|四|五|六|七|八|九|十)|序章|番外篇|番外(?:\p{N}+|${CN_ORDINAL_SRC}+)?|前言|后记|尾声篇|尾声|外传|序言|引言|结语|附录|楔子|引子|终章|结尾|开篇|正文|大结局|序幕|间章|终幕|最终章|(?:序|终|首|末|尾|前|后|完结|特别|最终)(?:篇|章|话|卷|回|传|幕)|章节|篇章|卷首|卷末|章末|开场|收场|尾声篇|序文|跋文|间幕|幕间|序|跋|(?:序|终)曲|插曲|番外(?:章|话)|(?:片|卷|章|篇|节)(?:头|尾|首|末)|尾记|(?:序章|终章|大结局|外传|前传|后传)(?:一|二|三|四|五|六|七|八|九|十))|(?:其[一二三四五六七八九十]|首先|其次|再次|最后)\s*[、.．:：]?|(?:[Nn][Oo]|[Ii]tem|[Pp]art|[Cc]hapter|[Ss]ection|[Pp]age|[Vv]olume|[Ee]pisode|[Vv]ol|[Ee]p|[Cc]h|[Ss]eason|[Bb]ook|[Aa]ct|[Ss]cene)\s*\.?\s*\p{N}+|(?:[Cc]hapter|[Pp]art|[Bb]ook|[Ss]eason|[Ee]pisode|[Aa]ct|[Ss]cene|[Vv]olume)\s+(?:One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Eleven|Twelve)|[A-Za-z]\p{N}{1,2}[A-Za-z]\p{N}{1,2}(?=\s|[:：]|$)|[A-Za-zＡ-Ｚａ-ｚ]{1,3}\p{N}+(?=\s|[:：])|§\s*\p{N}+(?:\.\p{N}+)?|[A-Za-zＡ-Ｚａ-ｚ]\s*[-.]\s*\p{N}+|\p{N}+\s*-\s*\p{N}+|\p{N}+(?:[.．]\p{N}+)+(?:[.、．)]|(?=\s))|\p{N}+(?:[.．](?!\p{N})|[、)])|\p{No}+|[A-Za-zＡ-Ｚａ-ｚ]{1,4}\s*[.、．)]|${CN_ORDINAL_SRC}+\s*[、.．)])`,'u')
const BARE_NUMBER_RE=/^\p{N}+/u
const CODE_TOKEN_RE=/^(?=[A-Za-z0-9._-]*\d)[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/
const BRACKET_PAIRS={'[':']','［':'］','【':'】','{':'}','（':'）','(':')','「':'」','『':'』','《':'》','〈':'〉','〔':'〕','〖':'〗','«':'»','‹':'›','“':'”','‘':'’','<':'>'}
const isMarkerContent=content=>{
const c=String(content??'').replace(/\s+/g,'').toLowerCase()
return /^(?:私密|亲密|成人向|保密|绝密|敏感|私人|不公开|限制级|private|intimate|confidential|高度私密|亲密边界|私密边界|亲密偏好|私密偏好|仅自己可见|仅本人可见|仅自己|仅本人|l3(?:_intimate)?)(?:记录|偏好|事项|内容)?[!！:：\-—]?(?:私密)?$/.test(c)
}
// 标记 token：任意成对括号包住等级词（[私密]/【L3】/〔私密〕/
// <私密>/"私密"/[l3]/[高度私密]/【仅自己可见】…）统一认。
const findPrivateMarker=s=>{
const limit=Math.min(s.length,241)
for(let i=0;i<limit;i++){
const close=BRACKET_PAIRS[s[i]]
if(close){
const j=s.indexOf(close,i+1)
if(j>i&&j-i<=32&&isMarkerContent(s.slice(i+1,j)))return{index:i,end:j+1}
}
if(s[i]==='"'||s[i]==="'"){
// JSON 值位置的引号等级（"level":"L3" / ["L3"]）不是标记
const before=s.slice(0,i).trimEnd()
if(!/[:[,{]$/.test(before)
&&!/(?:privacyLevel|privacy_level|memoryLevel|security_level|level|privacy|visibility|category|sensitivity|tier|classification|access|confidentiality|security|audience|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList|scope|security|audience|private|secret|confidential|sensitive|intimate|isPrivate|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList)["'“”‘’]?\s*[:：=]\s*$/i.test(before)){
const j=s.indexOf(s[i],i+1)
if(j>i&&j-i<=32&&isMarkerContent(s.slice(i+1,j)))return{index:i,end:j+1}
}
}
for(const delim of['**','__','~~','==','``','*','_','~','`']){
if(s.startsWith(delim,i)){
const j=s.indexOf(delim,i+delim.length)
if(j>i&&j-i<=40&&isMarkerContent(s.slice(i+delim.length,j)))return{index:i,end:j+delim.length}
}
}
const bare=s.slice(i,i+48).match(/^(?:记下这条|请记住这条|注意这条|这一条|本则|此则|该则|这篇|下面一条|接下来一条|一条|有一条|记一条|这是一条|以下这条是|下面这条是|下一条|接下来这条|此条|本条|这条|以下记录为|接下来是|如下是|此为|这条是|该条为|以下皆为|下面这条|以下是|以下为|下面是|这是|本条为|以下内容为|以下|下面)?(?:高度|极度|非常|绝对|严格|特别|十分|极其|相当|格外|尤其|尤为|无比|万分|超级|顶级|极|甚为|分外|颇为|较为|更为|何其|多么|如此|真的|确实|实在|很|挺|超|蛮|好|最|更)?地?(?:(?:私密|亲密|成人向|亲密边界|仅自己可见|仅本人可见)|[Ll]3(?:_intimate)?)[\p{L}\p{N}]{0,4}(?:\s*[（(【\[][^）)】\]]{1,12}[）)】\]])?(?:\s*[:：\-—|/、；=＝→。…~#，！？·～＃※★●]|\s*\.\.\.|\s+(?=[\p{L}\p{N}])|(?<=[）)】\]])(?=[\p{L}\p{N}]))/u)
// 字段提及 level: L3 是等级 不是标记（等级：L3 私密事仍升；
// 大小写/全角冒号同口径）
if(bare&&!/[\"'“”‘’]?(?:privacyLevel|privacy_level|memoryLevel|security_level|level|privacy|visibility|category|sensitivity|tier|classification|access|confidentiality|security|audience|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList|scope|security|audience|private|secret|confidential|sensitive|intimate|isPrivate|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList)[\"'“”‘’]?\s*[:：=]\s*$/i.test(s.slice(0,i))
&&(i===0||/[\s\-•*·+>【[（(「『《〈#:：；，。、/|.)）】\]①-⑳⑴-⒇⒈-⒛\p{N}条目一二三四五六七八九十]/u.test(s[i-1])))return{index:i,end:i+bare[0].length}
}
return null
}
// 普通结束侧标签收紧（与私密前缀侧故意不对称）：对话续行
// 「他说：/晏未晞说：」不是普通标签行，切了就是泄漏。
// 只认标签词/结构复合标签/短编号标签。
const ordinaryLabelOk=(phrase,mode)=>{
if(mode!=='ordinary')return true
const p=String(phrase??'').trim()
// 话语续行不切：他说：/晏未晞说：/他说工作：/接着：/于是：
if(p==='问题'||/问题$/.test(p)&&p.length<=6)return true
if(/^(?:味道|频道|提问习惯|说话方式|回答方式)$/.test(p))return true
if(/(?:说|问|道|喊|告诉|提到)/.test(p)&&!/^(?:备注|记录|说明|摘要|总结|说话|问答)/.test(p))return false
if(/^(?:接着|于是|其实|比如|例如|然后|所以|但是|不过|另外|总之|换言之|也就是说|话说|对了|还有|再说|其次|首先|最后)$/.test(p))return false
if(/^(?:他|她|它|我|你|您|咱|谁)$/.test(p))return false
// 说话人形标签不切：朋友：/家人：/工作人员：/家庭医生：/生活助理：
if(/(?:朋友|家人|人员|医生|助理|顾问|老师|妈妈|爸爸|姐姐|哥哥|弟弟|妹妹|同事|同学|邻居|客户|领导|老板|秘书|护士|律师)$/.test(p))return false
// 元标签+画像/生活类别标签（中英文）是普通类别行，结束私密段
if(/(?:备注|重要|记录|说明|摘要|总结|便条|线索|未解决|记忆|画像|日期|时间|地点|人物|事件|状态|等级|分类|标签|标题|内容|正文|偏好|习惯|计划|健康|睡眠|家庭|联系|喜好|状况|质量|成员|饮食|日常|工作|生活|个人|天气|心情|目标|宠物|住址|生日|爱好|学习|运动|旅行|财务|关系|职业|性格|忌口|过敏|兴趣|特长|口味|作息|起居|收入|住所|籍贯|学历|身高|体重|血型|星座|生肖|民族|婚姻|子女|父母|社交|娱乐|游戏|音乐|电影|阅读|穿搭|健身|通勤|支出|存款|保险|体检|用药|病史|教育|专业|学校|公司|职位|薪资|房租|车辆|手机|邮箱|结论|要点|关键|核心|主题|背景|原因|进展|下一步|待办|提醒|注意|补充|更新|变化|现状|近况|动态|情况|昵称|称呼|性别|年龄|身份|角色|情感|恋爱|地址|电话|微信|账号|概述|简介|详情|细节|解释|分析|判断|评价|感受|想法|意见|建议|决定|选择|结果|过程|经过|经历|回忆|印象|特点|特征|优点|缺点|需求|愿望|梦想|来源|方法|价格|数量|程度|范围|问题|答案|方案|位置|方向|姓名|小名|大名|网名|英文名|常用名|配偶|兄弟姐妹|座机|QQ号|抖音号|微博|价值观|目的|结果|影响|风险|优势|劣势|长处|短处|强项|弱项|厌恶|雷区|底线|原则|规律|频率|出生地|毕业院校|证件|银行卡|自我介绍|座右铭|口头禅|纪念日|未来规划|消费水平|沟通方式|表达方式|思维方式|温馨提示|小提示|附注|脚注|旁注|批注|注释|前情|伴侣|恋人|对象|父亲|母亲|儿子|女儿|丈夫|妻子|老公|老婆|护照号|车牌号|门牌号|房间号|工号|学号|居住地|现居地|母校|学位|职称|职务|岗位|月薪|年薪|负债|贷款|房贷|味道|频道|提问习惯|说话方式|回答方式|note|important|record|summary|date|time|title|status|level|favorite|preference|health|family|routine|daily|work|lifestyle|contact|hobbies|hobby|interests|interest|habit|sleep|diet|mood|goal|plan|name|age|job|city|address|phone|email|birthday|occupation|education|income|hometown|likes|dislikes|personality|relationship|gender|sex|height|weight|school|company|salary|location|birthplace|nationality|religion|children|parents|siblings|friends|pets|car|house|apartment|bank|insurance|account|password|website|blog|wechat|qq|bloodtype|zodiac|constellation|employer|spouse|partner|corevalues|lifephilosophy|motto|catchphrase|anniversary|communicationstyle|thinkingstyle|appearance|mobile|mbti|values|beliefs|politicalviews)/i.test(p))return true
// 1 字编号/标签放行；2 字只认类别词（上表）——2 字人名
// （言朔：/妈妈：）与连接词不放行，防说话人续行泄漏
// 1 字只认编号/字母/注答问，不认汉字亲属人名（妈：/姐：/晏：）
if(/^(?:[A-Za-z0-9]|注|答|问|附|[一二三四五六七八九十甲乙丙丁戊己庚辛壬癸])$/u.test(p))return true
if(/[/\u3010\u3011《》[\]（）()，、+#]/.test(p)&&p.length<=24)return true
return false
}
const scanLabelPhrase=(s,pos,mode)=>{
const rest=s.slice(pos,pos+56)
// 冒号标签：Important note: / 备注（重要）：/ 备注/重要：
const colon=rest.search(/[:：]/)
if(colon>0&&colon<=48){
const phrase=rest.slice(0,colon)
if(/^[\p{L}\p{N}][\p{L}\p{N} _\-/·&'’（）()「」\u3010\u3011《》[\]，、+#]{0,47}$/u.test(phrase)
&&!/^\p{N}{1,2}$/u.test(phrase.trim())&&ordinaryLabelOk(phrase,mode))
return{end:pos+colon+1,kind:'label',strip:false}
}
// 标签段：备注。/ 记录、/ 记录/ （私密前缀宽认，普通侧走
// ordinaryLabelOk 收紧，对话句他来了。普通事不切）
const segment=rest.match(/^([\p{L}\p{N}][\p{L}\p{N} _\-/·&'’（）()「」\u3010\u3011《》[\]，、+#]{0,23}?)[。/、|]/u)
if(segment&&ordinaryLabelOk(segment[1],mode))
return{end:pos+segment[0].length,kind:'label',strip:false}
// 破折/表格标签：备注 - / 备注— / 备注| / Important note -
const dash=rest.match(/^([\p{L}\p{N}][\p{L}\p{N} _/·&'’（）()「」\u3010\u3011《》[\]，、+#]{0,31}?)\s*[-—–|]\s*/u)
if(dash&&dash[1].trim()&&!/^\p{N}+$/u.test(dash[1].trim())&&ordinaryLabelOk(dash[1],mode))
return{end:pos+dash[0].length,kind:'label',strip:false}
return null
}
const scanStructuralToken=(s,pos,mode)=>{
const rest=s.slice(pos,pos+128)
let m
// HTML 标签
if((m=rest.match(/^<[^>\n]{1,80}>/)))return{end:pos+m[0].length,kind:'html',strip:true}
// 强调/引号标签：**备注** / *备注* / __备注__ / "备注"（后须有正文）
for(const delim of['**','__','~~','==','``','*','_','~','`','"',"'"]){
if(rest.startsWith(delim)){
const close=rest.indexOf(delim,delim.length)
if(close>delim.length&&close<=48&&(mode==='private'||rest.slice(close+delim.length).trim()))
return{end:pos+close+delim.length,kind:'label',strip:false}
if(close>delim.length&&close<=80&&mode==='ordinary'&&!rest.slice(close+delim.length).trim())
return{end:pos+delim.length,kind:'emphasis',strip:delim!=='"'&&delim!=="'" }
}
}
// 成对括号标签（含任务框/脚注/括号编号的剥离口径）
const closeBracket=BRACKET_PAIRS[s[pos]]
if(closeBracket){
const j=s.slice(pos+1,pos+84).indexOf(closeBracket);const jj=j<0?-1:pos+1+j
if(jj>pos&&jj-pos<=82){
const content=s.slice(pos+1,jj)
const after=s[jj+1]||''
const isTask=/^\s*[^\s\d\p{Script=Han}]?\s*$/u.test(content)&&s[pos]==='['
const isFootnote=/^\^[^\s]+$/.test(content)
const isParenNumber=/^(?:\p{N}+|[A-Za-zＡ-Ｚａ-ｚ]{1,4}|[一二三四五六七八九十百千万亿零〇两甲乙丙丁戊己庚辛壬癸廿卅壹贰叁肆伍陆柒捌玖拾佰仟萬億]+)$/u.test(content.trim())
&&(s[pos]==='（'||s[pos]==='(')
const isDigitLabel=/^\d+$/.test(content.trim())
// - [5]续行：数字括号粘连续行不是普通结构行
if(mode==='ordinary'&&isDigitLabel&&after&&!/\s/.test(after)&&/^续/.test(s.slice(jj+1)))return null
if(mode==='ordinary'&&jj===s.length-1)return{end:pos+1,kind:'wrapper',strip:false}
return{end:jj+1,kind:isTask||isFootnote?'task':'label',
strip:isTask||isFootnote||isParenNumber}
}
}
// 话题/提及：#记录 / @晏未晞（#普通粘连走标题）
if((m=rest.match(/^[#@][\p{L}\p{N}_-]+(?=\s)/u)))return{end:pos+m[0].length,kind:'topic',strip:false}
// 标题：# 普通 / #普通 / ##普通
if((m=rest.match(/^#{1,6}(?=\s|[^\s#])/)))return{end:pos+m[0].length,kind:'heading',strip:true}
// 引用：> 普通 / >普通（>5 比较行不认）
if(s[pos]==='>'&&!/^\d/.test(s[pos+1]||''))return{end:pos+1,kind:'quote',strip:true}
// 箭头
if((m=rest.match(/^(?:->|=>|→|⇒|➜|➤)/)))return{end:pos+m[0].length,kind:'bullet',strip:true}
// 键帽 emoji：1️⃣
if((m=rest.match(/^[0-9#*]️⃣/u)))return{end:pos+m[0].length,kind:'bullet',strip:true}
// bullet/符号/emoji 序列（--/** /++ 分隔强调、-5/+5 比较不认）
const ch=s[pos]
if('-•*·+–—»▪●○◦‣|'.includes(ch)||/^\p{So}/u.test(ch)){
if((ch==='-'||ch==='*'||ch==='+')&&s[pos+1]===ch)return null
if((ch==='-'||ch==='+')&&/^\d/.test(s[pos+1]||''))return null
let end=pos+ch.length
// emoji 变体/ZWJ 序列整段消费：✔️ / 👨‍👩‍👧
while(end<s.length){
if(s[end]==='️'){end++;continue}
if(s[end]==='‍'&&/^\p{So}/u.test(s[end+1]||'')){end+=1+(s[end+1].length);continue}
break
}
return{end,kind:'bullet',strip:true}
}
// 话语引出只私密侧认（普通侧不切防对话续行泄漏，保持不对称）
if(mode!=='ordinary'&&(m=rest.match(/^(?:话说|且说|却说|再说|对了|另外|还有|补充一句|顺便一提)/)))
return{end:pos+m[0].length,kind:'temporal',strip:false}
// 日期时间
if((m=rest.match(TEMPORAL_RE)))return{end:pos+m[0].length,kind:'temporal',strip:false}
// 编号/章节
if((m=rest.match(NUMBER_RE)))return{end:pos+m[0].length,kind:'number',strip:true}
// 裸数字（私密前缀认；普通行粘连正文不认，见 ordinary 守卫）
if((m=rest.match(BARE_NUMBER_RE)))return{end:pos+m[0].length,kind:'bareNumber',strip:true}
// 代码 token（私密前缀认：v2 / abc123）
if(mode==='private'&&(m=rest.match(CODE_TOKEN_RE)))return{end:pos+m[0].length,kind:'code',strip:true}
// 冒号/破折标签短语
const label=scanLabelPhrase(s,pos,mode)
if(label)return label
// 强调开符号：__普通 / ~~普通 / `普通
if((m=rest.match(/^(?:__+|~~+|`+)/)))return{end:pos+m[0].length,kind:'emphasis',strip:true}
// 包裹开括号：未闭合的「【（《〈〔〖«‹{"'([ 等
if(BRACKET_PAIRS[ch]||ch==='"'||ch==="'")return{end:pos+1,kind:'wrapper',strip:false}
// 通用符号串（…… 省略号续行不认）
if((m=rest.match(/^[\p{P}\p{S}\p{M}\p{Cf}]+/u))){
if(/^(?:--|\*\*|\+\+|……|\.\.\.)/.test(m[0]))return null
return{end:pos+m[0].length,kind:'symbol',strip:true}
}
return null
}
const scanStructuralPrefix=(s,mode)=>{
let pos=0;const tokens=[]
while(pos<s.length&&tokens.length<16){
let tokenPos=pos
while(tokenPos<s.length&&/\s/.test(s[tokenPos]))tokenPos++
if(tokenPos>=s.length)break
const token=scanStructuralToken(s,tokenPos,mode,tokens[tokens.length-1])
if(!token||token.end<=tokenPos)break
token.start=tokenPos;tokens.push(token);pos=token.end
}
return{end:pos,tokens}
}
const PRIVATE_MARKER_HINT=/私密|亲密|成人向|保密|绝密|敏感|私人|不公开|限制级|l3|仅自己可见|仅本人可见|仅自己|仅本人|只给自己看|private|intimate|confidential/i
const privateMarkerAt=t=>{
const s=str(t);if(!PRIVATE_MARKER_HINT.test(s))return null
const marker=findPrivateMarker(s)
if(!marker)return null
// 引号包住的 L3 在行尾多是 JSON 值碎片（"level": "L3"），
// 无正文不算标记，交结构化守卫整段丢弃+警告。
if((s[marker.index]==='"'||s[marker.index]==="'")&&!/[\p{L}\p{N}]/u.test(s.slice(marker.end)))return null
if((s[marker.index]==='"'||s[marker.index]==="'")&&/^\s*[:：=]/.test(s.slice(marker.end)))return null
const prefix=s.slice(0,marker.index)
if(/(?:privacyLevel|privacy_level|memoryLevel|security_level|level|privacy|visibility|category|sensitivity|tier|classification|access|confidentiality|scope|security|audience|private|secret|confidential|sensitive|intimate|isPrivate|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList)["'“”‘’]?\s*[:：=]\s*$/i.test(prefix))return null
if(prefix.trim()){
const scanned=scanStructuralPrefix(prefix,'private')
if(!scanned.tokens.length||prefix.slice(scanned.end).trim())return null
}
return{...marker,text:s}
}
const EXPLICIT_MARKER_LABEL=/(私密|亲密|成人向|仅自己可见|仅本人可见|仅自己|仅本人|只给自己看|保密|绝密|敏感|私人|不公开|限制级|private|intimate|confidential)[\p{L}\p{N}]{0,4}\s*[:：]/giu
const hasExplicitMarkerAnywhere=t=>{
  const s=str(t);if(!PRIVATE_MARKER_HINT.test(s))return false
  // 括号标记任意位置（含尾随）：[私密]/【L3】/（私密）/#私密
  for(let i=0;i<s.length;i++){
    if('\"\'“”‘’'.includes(s[i]))continue
    const close=BRACKET_PAIRS[s[i]]
    if(close){const j=s.indexOf(close,i+1)
      if(j>i&&j-i<=32&&isMarkerContent(s.slice(i+1,j))){
        const before=s.slice(Math.max(0,i-6),i).trimEnd(),after=s.slice(j+1,j+9).trimStart()
        if(/(?:说|提到|讨论|问|写着|叫做)$/.test(before)
          &&/^(?:是|这个词|什么意思|很好|的)/.test(after))continue
        return true}}
  }
  if(/#(?:私密|亲密|L3)/i.test(s))return true
  EXPLICIT_MARKER_LABEL.lastIndex=0
  let m
  while((m=EXPLICIT_MARKER_LABEL.exec(s))){
    const before=s.slice(Math.max(0,m.index-3),m.index)
    if(/(?:不|不是|非|没有|没)$/.test(before))continue
    if(m[0].startsWith('亲密关系'))continue
    // 字段提及 level: L3 / visibility: private 不是标签标记
    if(/^(?:private|intimate|confidential)$/i.test(m[1])
      &&/^\s*(?:L3|true|false|yes|no)\b/i.test(s.slice(m.index+m[0].length)))continue
    if(/^(?:private|intimate|confidential)$/i.test(m[1])
      &&/(?:level|visibility|privacy|scope|audience|category|classification)\s*[:：=]\s*$/i
        .test(s.slice(0,m.index)))continue
    return true
  }
  return false
}
const hasPrivateMarker=t=>!!privateMarkerAt(t)||hasExplicitMarkerAnywhere(t)
const stripPrivateMarker=t=>{
const found=privateMarkerAt(t)
if(found)return found.text.slice(found.end).replace(/^\s*[:：]?\s*/,'')
// 显式标记任意位置：剥括号/标签标记本身，正文保留整行 L3
let out=str(t)
out=out.replace(/[[【（(「『《〈〔〖«‹“‘][^\]】）)」』》〉〕〗»›”’]{1,32}[\]】）)」』》〉〕〗»›”’]/g,
  m=>isMarkerContent(m.slice(1,-1))?'':m)
EXPLICIT_MARKER_LABEL.lastIndex=0
out=out.replace(EXPLICIT_MARKER_LABEL,'').replace(/#(?:私密|亲密|L3)/gi,'')
return out.replace(/^\s*[-•·]\s*/,'').trim()
}
const hasPrivateLineMarker=t=>{
const s=str(t);return PRIVATE_MARKER_HINT.test(s)&&s.split('\n').some(line=>hasPrivateMarker(line))
}
// 文本内嵌对象等级（标准/单引号/无引号键形）：{level:'L3',...}
// 整条判 L3，不因只认行首标记而按 L1 泄漏。字段提及
// level: L3 普通事无花括号，不在此列。
const hasEmbeddedObjectLevel=t=>{
const s=str(t);if(!s.includes('{'))return false // 全部形态都要求 {，无 { 必不命中
const u=s.replace(/\\"/g,'"').replace(/\\'/g,"'")
return /\{[^{}]*?(?:privacyLevel|privacy_level|memoryLevel|security_level|level|privacy|visibility|category|sensitivity|tier|classification|access|confidentiality|security|audience|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList)["']?\s*[:：=]\s*["']?(?:L3|l3_intimate|private|intimate|confidential|only_me|hidden|secret|self|owner-only|仅自己|只有我|不公开|保密|top_secret|highly_sensitive|strictly_confidential|very_private|off|none|nobody|no_one|myself|private_only|owner_only|只有自己可见|不对外公开|私密|3\b)/i.test(u)
||/\{[^{}]*?scope["']?\s*[:：=]\s*["']?(?:L3|l3_intimate|intimate|only_me|私密)/i.test(u)
||/\{[^{}]*?(?:private|isPrivate|is_private|sensitive|isSensitive|confidential|isConfidential|intimate|isIntimate|restricted|secret|hidden|is_secret|isSecret|isHidden|is_hidden|isRestricted|level3|isIntimate|ownerOnly|isOwnerOnly|selfOnly|onlyOwner|meOnly|privateOnly|owner_only|is_owner_only|self_only|only_owner|me_only|private_only|is_restricted|isL3|l3|l3_intimate)["']?\s*[:：=]\s*(?:true|yes|on|1|y|t|是|["'](?:true|yes|on|y|t|是)["'])/i.test(u)
||/\{[^{}]*?(?:visible|isVisible|public|shared|is_visible|is_public|is_shared|isPublic|isShared)["']?\s*[:：=]\s*(?:false|no|off|0|n|f|否|["'](?:false|no|off|n|f|否)["'])/i.test(u)
||/\{[^{}]*?(?:shareWith|sharedWith|viewers|viewer|allowedUsers|visibleTo|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|viewerList|shareList|allowedList|visibleList|scope|audience)["']?\s*[:：=]\s*(?:\[\s*\]|["'](?:me|self|owner-only|nobody|no_one|myself|private_only|owner_only|owner)["']|\[\s*["'](?:only_me|onlyMe|me|self|owner|myself|owner-only|我自己|本人)["']\s*\])/i.test(u)
||/\{[^{}]*?["']?(?:priv|secret|audience|access|permission|restriction|view|can_see|who_can)[A-Za-z_]*["']?\s*[:：=]\s*["']?(?!(?:false|no|off|0|public|open|everyone|all)["']?[,}])(?:[A-Za-z0-9_\-\u4e00-\u9fff]+|\[\s*\])/i.test(u)
||/\{[^{}]*?["']?(?:visib|public|shar)[A-Za-z_]*["']?\s*[:：=]\s*["']?(?!(?:true|yes|on|1|public|open|everyone|all)["']?[,}])[A-Za-z0-9_\-\u4e00-\u9fff\[\]]+/i.test(u)
}
// 整条升 L3 时剥掉每行行首标记（保留结构前缀与行结构；
// 纯符号粘连前缀连符号一并剥，不留 -私密摘要/#私密摘要 残形）
const stripPrivateMarkersInText=t=>{
const s=str(t);if(!PRIVATE_MARKER_HINT.test(s))return s
return s.split('\n').map(line=>{
const found=privateMarkerAt(line);if(!found)return line
// 裸标记未知短标签（私密乙事：x）是正文前缀不剥，防已落库
// L3 记录每经 normalize 被吃掉前缀；已知标签词才剥
const markerText=line.slice(found.index,found.end)
const bareLabel=markerText.match(/^(?:以下是|以下为|下面是|这是|本条为|以下内容为|以下|下面)?(?:高度|极度|非常|绝对|严格|特别|十分|极其|相当|格外|尤其|最|更)?(?:私密|[Ll]3(?:_intimate)?)([\p{L}\p{N}]{0,4})/u)
if(bareLabel&&bareLabel[1]
&&!/^(?:记录|事项|内容|偏好|边界|信息|详情|笔记|备忘|档案|日记|话题|对话)$/.test(bareLabel[1]))return line
const prefix=found.text.slice(0,found.index)
const body=found.text.slice(found.end).replace(/^\s*[:：]?\s*/,'')
const keep=/^\s*[\p{P}\p{S}\p{M}\p{Cf}]+$/u.test(prefix)&&!/\s$/.test(prefix)
?prefix.replace(/[\p{P}\p{S}\p{M}\p{Cf}]+$/u,''):prefix
return keep+body
}).join('\n')
}
const stripTrailingHtmlTags=t=>str(t).replace(/(?:\s*<\/[^>\n]{1,80}>)+$/,'')
// 普通结构行判定：扫描器消费行首结构 token 后仍有正文，
// 且不踩比较/小数/数字括号续行守卫。返回剥离后文本
// （语义标签/日期/话题保留原文）或 null。
const ordinaryStructuralText=line=>{
const s=String(line??'')
// 纯引号/括号整行是私密段续行（“续行细节”），不切成普通行
const trimmedLine=s.trim()
const unbulleted=trimmedLine.replace(/^[-•·+>]\s*/,'')
const wholeClose=BRACKET_PAIRS[unbulleted[0]]
if(wholeClose&&unbulleted.length>2&&unbulleted.endsWith(wholeClose)
&&unbulleted.indexOf(wholeClose,1)===unbulleted.length-1)return null
if(/^(["'])[\s\S]+\1$/.test(unbulleted))return null
for(const delim of['**','__','~~','==','*','_','~','`'])
if(trimmedLine.startsWith(delim)&&trimmedLine.endsWith(delim)
&&trimmedLine.length>delim.length*2
&&!trimmedLine.slice(delim.length,-delim.length).includes(delim))return null
else if(unbulleted.startsWith(delim)&&unbulleted.endsWith(delim)
&&unbulleted.length>delim.length*2
&&!unbulleted.slice(delim.length,-delim.length).includes(delim))return null
if(/^结果[:：]/.test(trimmedLine))return /续行/.test(trimmedLine)?null:s
const scanned=scanStructuralPrefix(s,'ordinary')
if(!scanned.tokens.length)return null
const rest=s.slice(scanned.end)
if(!rest.trim())return null
if(/^\s*[-+>]\d/.test(rest))return null
if(/^%/.test(rest)||/^\s*\d+%/.test(s))return null
// 强调/引号/括号包裹的非标签内容后跟正文/逗号是续行不切：
// **续行细节**，… / 「续行细节」后续 / [续行]后续；
// 内容是类别标签（**备注** 普通事）或后跟冒号才算结构标签
const first=scanned.tokens[0]
const firstText=s.slice(first.start,first.end)
const wrappedContent=firstText.replace(/^(?:\*\*|__|~~|==|``|\*|_|~|`|["'“”‘’「『【〔〖《〈（(\[])/,'')
.replace(/(?:\*\*|__|~~|==|``|\*|_|~|`|["'“”‘’」』】〕〗》〉）)\]])$/,'')
if(first.kind==='label'&&wrappedContent!==firstText
&&!/^(?:备注|重要|注意|提醒|摘要|总结|结论|要点|背景|现状|进展|待办|补充|更新|重要事项|注意事项|补充说明|背景信息|温馨提示|小提示|附注|脚注|旁注|批注|注释|前情)[:：]?$/.test(wrappedContent)
&&!(/[:：]$/.test(wrappedContent)&&ordinaryLabelOk(wrappedContent.replace(/[:：]$/,''),'ordinary'))
&&!/^[0-9A-Za-z一二三四五六七八九十]+$/.test(wrappedContent)&&!/^[:：]/.test(rest)
&&!/^["'“”‘’]/.test(wrappedContent))return null
if(/^\s*\[\d+\](?=[^\s])/.test(rest))return null
const last=scanned.tokens[scanned.tokens.length-1]
if((last.kind==='temporal'||last.kind==='topic')&&!/^\s/.test(rest)&&!/^[:：]/.test(rest))return null
if(last.kind==='bareNumber'&&!/^\s/.test(rest)&&!/^[:：]/.test(rest))return null
let stripEnd=0
for(const token of scanned.tokens){
if(!token.strip)break
stripEnd=token.end
while(stripEnd<s.length&&/\s/.test(s[stripEnd]))stripEnd++
}
return stripTrailingHtmlTags(s.slice(stripEnd).trim())
}
const LIST_LINE=new RegExp('^\\s*'+LIST_PREFIX_SRC)
// 拆行：私密行起新段，后续无结构前缀的行是该段续行（继承
// 等级）；普通结构行起新 L1 段。无私密行返回 null，调用方
// 保持原整段形态不拆碎普通多行文本。
const splitPrivateLines=t=>{
const text=str(t);if(!hasPrivateLineMarker(text))return null
const segments=[];let current=null
for(const line of text.split('\n')){
if(!line.trim())continue
if(hasPrivateMarker(line)){
current={text:stripTrailingHtmlTags(stripPrivateMarker(line)),level:'L3'};segments.push(current)
}else{
const ordinary=ordinaryStructuralText(line)
if(ordinary!==null){
current={text:ordinary,level:'L1'};segments.push(current)
}else if(current)current.text=current.text?current.text+'\n'+line.trim():line.trim()
else{current={text:line.trim(),level:'L1'};segments.push(current)}
}
}
return segments.filter(s=>s.text)
}
// canonical norm：墓碑 norm 与被 scrub 文本同一归一——NFKC、小写、
// 标点/符号/空格全剥。旧 norm 带句号/空格/大写时 includes 永远不中，
// scrub 失效而警告还报已抢救，是假报。
export const canonicalNorm=t=>String(t??'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s\p{C}]+/gu,'')
// 键名归一 camelCase→snake_case：isTruncated/hasNextPage/nextPageToken
// 等驼峰反证与蛇形同权，不因命名风格漏扫。
export const normalizeKeyName=k=>String(k??'')
  .replace(/([a-z0-9])([A-Z])/g,'$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1_$2')
  .toLowerCase().replace(/[\s-]+/g,'_')
const L3_NAMES=new Set(['l3','l3_intimate','intimate_boundary','亲密边界','私密边界','亲密偏好','私密偏好','高度私密','成人向','intimate','private','私密','亲密','confidential','sensitive','secret','restricted','only_me','hidden','self','owner-only','仅自己','只有我','不公开','保密','top_secret','highly_sensitive','strictly_confidential','very_private','off','none','nobody','no_one','myself','private_only','owner_only','只有自己可见','不对外公开','仅自己可见','仅本人可见'])
const L2_NAMES=new Set(['l2','l2_personal','personal','个人','私人'])
export const parseMaybeJson=(v,depth=0)=>{
  if(typeof v!=='string'||depth>3)return v
  const t=v.trim()
  if(!t.startsWith('{')&&!t.startsWith('[')&&!t.startsWith('"'))return v
  try{
    const parsed=JSON.parse(t)
    // 双重编码（JSON 串里再包 JSON 串）继续解一层
    return typeof parsed==='string'?parseMaybeJson(parsed,depth+1):parsed
  }catch{return v}
}
// 字符串清单抢救：数组/嵌套数组/JSON 字符串化/对象映射键/分隔串
// 统一成数组。禁用称呼与 rejected 共用，损坏形态不整份丢——
// banned=[['先生']] 这类嵌套数组旧实现整份丢弃，禁用称呼复活。
export function canonicalStringList(value,depth=0){
  if(depth>6)return []
  const parsed=parseMaybeJson(value)
  if(Array.isArray(parsed))
    return [...new Set(parsed.flatMap(x=>canonicalStringList(x,depth+1)))]
  if(parsed&&typeof parsed==='object'){
    // [{name:'先生'}]/{value:...} 取名字段；{先生:true} 取映射键
    const named=['name','value','text','label','callName','fingerprint']
      .map(k=>parsed[k]).find(v=>typeof v==='string'&&v.trim())
    if(named)return [named.trim()]
    return [...new Set(Object.entries(parsed).filter(([,v])=>v!==false&&v!==null&&v!==undefined&&v!==0&&v!=='').map(([k])=>k.trim()).filter(Boolean))]
  }
  if(typeof parsed==='string'){
    const t=parsed.trim();if(!t)return []
    // 分隔串才拆（中文分号/顿号/逗号）；单个名字含空格不拆碎
    if(/[、，,；;]/.test(t))return [...new Set(t.split(/[、，,；;]+/).map(x=>x.trim()).filter(Boolean))]
    return [t]
  }
  return []
}
// 墓碑抢救统一口径：数组/嵌套数组/字符串化/对象映射/单串/norm-only
// 全认。对象映射键可能是 legacyId 也可能是 fingerprint，两边都登记
// scrub（误登记另一边只多拦同名 id，不漏销毁标记）。norm 一律
// canonicalNorm 归一（标点/空格/大小写不让 scrub 失效）；
// fingerprints/norms 复数全保，合并同 legacyId 不只留第一指纹/最长
// norm——单数 fingerprint/norm 保留作兼容（首个/最长），复数>1 才落。
const canonicalFingerprint=v=>{
  const t=str(v);if(!t)return ''
  return /^fp[0-9a-z]+_\d+$/i.test(t)?t.toLowerCase():t
}
export const tombstoneFingerprints=t=>[...new Set(
  [t?.fingerprint,...(Array.isArray(t?.fingerprints)?t.fingerprints:[])].map(canonicalFingerprint).filter(Boolean))]
export const tombstoneNorms=t=>[...new Set(
  [t?.norm,...(Array.isArray(t?.norms)?t.norms:[])].map(canonicalNorm).filter(Boolean))]
const shapeTombstone=(base,{legacyId='',fingerprints=[],norms=[],prints=[]}={})=>{
  const fps=[...new Set(fingerprints.map(canonicalFingerprint).filter(Boolean))]
  const ns=[...new Set(norms.map(canonicalNorm).filter(Boolean))].sort((a,b)=>b.length-a.length)
  const pr=[...new Set(prints.map(x=>str(x).toLowerCase()).filter(Boolean))]
  if(!legacyId&&!fps.length&&!ns.length&&!pr.length)return null
  const out={...base}
  delete out.fingerprints;delete out.norms;delete out.legacyIds;delete out.legacy_ids;delete out.normalized
  if(legacyId)out.legacyId=legacyId;else delete out.legacyId
  if(fps.length)out.fingerprint=fps[0];else delete out.fingerprint
  if(fps.length>1)out.fingerprints=fps
  if(ns.length)out.norm=ns[0];else delete out.norm
  if(ns.length>1)out.norms=ns
  if(pr.length)out.prints=pr;else delete out.prints
  return out
}
// norm/id 清单不按逗号拆：norm 原文含逗号拆开会造出过宽的短 norm 误 scrub
const rawStringList=(value,depth=0)=>{
  if(depth>6)return []
  const parsed=parseMaybeJson(value)
  if(Array.isArray(parsed))return parsed.flatMap(x=>rawStringList(x,depth+1))
  if(typeof parsed==='string'&&parsed.trim())return [parsed.trim()]
  return []
}
export function canonicalTombstones(value){
  const parsed=parseMaybeJson(value)
  const one=(row,key)=>{
    const decoded=parseMaybeJson(row)
    if(decoded!==row&&(decoded&&typeof decoded==='object'))row=decoded
    if(typeof row==='string'){
      const t=row.trim();if(!t)return key?[shapeTombstone({},{legacyId:key,fingerprints:[key]})].filter(Boolean):[]
      // 映射值是字符串：键是 id、值是 norm 原文，两边都登记
      return [shapeTombstone({},key?{legacyId:key,fingerprints:[key],norms:[t]}:{legacyId:t,fingerprints:[t]})].filter(Boolean)
    }
    if(Array.isArray(row)){
      const prints=row.filter(x=>typeof x==='string')
      // 映射值是 prints 数组（全字符串且键存在）；否则嵌套数组逐条拆
      if(key&&prints.length===row.length&&prints.length)
        return [shapeTombstone({},{legacyId:key,fingerprints:[key],prints})].filter(Boolean)
      return row.flatMap(x=>one(x,key))
    }
    if(row===true||row===1)return key?[shapeTombstone({},{legacyId:key,fingerprints:[key]})].filter(Boolean):[]
    if(!row||typeof row!=='object')return key&&row?[shapeTombstone({},{legacyId:key,fingerprints:[key]})].filter(Boolean):[]
    const prints=canonicalStringList(row.prints)
    const legacyIds=[...new Set([...rawStringList(row.legacyIds??row.legacy_ids),
      str(row.legacyId||row.legacy_id||row.id||row.memoryId||row.memory_id||key||'')].filter(Boolean))]
    const fingerprints=[...rawStringList(row.fingerprints),
      str(row.fingerprint||row.fp||(key&&key.startsWith('fp')?key:''))].filter(Boolean)
    const norms=[...rawStringList(row.norms),str(row.normalized||''),str(row.norm||'')].filter(Boolean)
    if(!legacyIds.length)legacyIds.push('')
    return legacyIds.map(legacyId=>shapeTombstone(row,{legacyId,fingerprints,norms,prints})).filter(Boolean)
  }
  if(Array.isArray(parsed))return parsed.flatMap(x=>one(x))
  if(parsed&&typeof parsed==='object'){
    // 单条墓碑对象 vs 对象映射：带墓碑字段的是单条，否则按映射拆
    if(parsed.fingerprint||parsed.fingerprints||parsed.legacyId||parsed.legacyIds||parsed.norm||parsed.norms||parsed.prints||parsed.id||parsed.memoryId)return one(parsed)
    return Object.entries(parsed).flatMap(([k,v])=>one(v,k))
  }
  if(typeof parsed==='string'&&parsed.trim())
    return parsed.split(/[、，,；;\s]+/).filter(Boolean).flatMap(x=>one(x))
  return []
}
const truthyFlag=v=>v===true||v===1||(typeof v==='string'&&['true','yes','on','1','y','t','是'].includes(v.trim().toLowerCase()))
const falsyFlag=v=>v===false||v===0||(typeof v==='string'&&['false','no','off','0','n','f','否'].includes(v.trim().toLowerCase()))
export function levelOfLegacy(e={},depth=0,ctx=null){
  if(depth>8)return 'L1'
  let best='L1'
  // consider 选项：allowPrivate=false 时裸 'private'/'personal' 不算
  // 等级（scope/context/source/policy 的 private 是普通一对一存储
  // 范围，旧记录全带它，全升 L3 就是失忆回归）；exactOnly 时只认
  // 整串恰为等级名，不认正文式子串（含「私密」二字不等于等级）。
  const consider=(v,{allowPrivate=true,exactOnly=false}={})=>{
    if(typeof v==='number'||(v&&typeof v==='object'))return // 数值只在等级字段认（tag '3' 不是等级）；容器由调用方拆
    const raw=str(v).toLowerCase();if(!raw)return
    const l3Exact=L3_NAMES.has(raw)&&(allowPrivate||raw!=='private')
    const l3Loose=!exactOnly&&(raw.includes('l3_intimate')||/(^|[^a-z0-9])l3([^a-z0-9]|$)/.test(raw)
      ||raw.includes('私密')||raw.includes('亲密边界')
      ||(allowPrivate&&(raw.endsWith(':private')||raw.endsWith('=private')))
      ||/(level|tier|privacy)[^a-z0-9]?3\b/.test(raw))
    const l3Token=exactOnly&&(raw==='l3_intimate'||raw==='亲密边界'||raw==='私密边界')
    if(l3Exact||l3Loose||l3Token)best='L3'
    else if(best!=='L3'){
      const l2Exact=L2_NAMES.has(raw)&&(allowPrivate||raw!=='personal')
      const l2Loose=!exactOnly&&(raw.includes('l2_personal')||/(^|[^a-z0-9])l2([^a-z0-9]|$)/.test(raw))
      if(l2Exact||l2Loose||(exactOnly&&raw==='l2_personal'))best='L2'
    }
  }
  const raise=l=>{if(LEVEL_RANK[l]>LEVEL_RANK[best])best=l}
  // 等级字段数值形态：level:3 / privacyLevel:'3' / tier:2。
  // scope 单独特殊：scope:'private' 是旧存储范围不算 L3，
  // scope:'L3'/'私密'/'intimate' 等明确标记仍算；visibility/
  // category/privacy 等字段的 private 保留 L3。数组/对象/字符串化
  // 容器按同一字段口径拆：scope:['private'] 仍是存储范围不升 L3，
  // visibility/category:['private'] 仍是 L3；scope 容器里嵌的
  // visibility/category:'private' 按嵌套字段自身口径算 L3。
  const considerLevelField=(field,v)=>{
    const parsed=parseMaybeJson(v)
    if(parsed&&typeof parsed==='object')v=parsed
    if(Array.isArray(v)){for(const el of v)considerLevelField(field,el);return}
    if(v&&typeof v==='object'){
      raise(levelOfLegacy(v,depth+1,{allowPrivate:field!=='scope',exactOnly:false}));return
    }
    const opts=field==='scope'?{allowPrivate:false}:{}
    const n=typeof v==='number'?v:(typeof v==='string'&&/^\s*[123]\s*$/.test(v)?Number(v):null)
    if(n===3)best='L3'
    else if(n===2&&best!=='L3')best='L2'
    else if(typeof v==='string'&&/[,，、；;|/]/.test(v))
      for(const token of v.split(/[,，、；;|/]+/))consider(token,opts)
    else consider(v,opts)
  }
  const scanTags=v=>{
    const parsed=parseMaybeJson(v)
    if(Array.isArray(parsed)){for(const t of parsed){
      if(Array.isArray(t))scanTags(t)
      else if(t&&typeof t==='object')raise(levelOfLegacy(t,depth+1));else consider(t)}return}
    if(parsed&&typeof parsed==='object'){
      // tags 对象映射 {私密:true} / {name:'L3'} 都认
      for(const [k,val] of Object.entries(parsed)){if(val!==false&&val!==null&&val!==0)consider(k);if(val&&typeof val==='object')raise(levelOfLegacy(val,depth+1));else if(typeof val==='string'&&val.length<=32)consider(val)}
      return
    }
    for(const t of str(v).split(/[,，、；;\s/|]+/))consider(t)
  }
  if(typeof e==='string'){
    if(hasPrivateLineMarker(e)||hasEmbeddedObjectLevel(e)||yamlRecordRows(e))return 'L3'
    const parsed=parseMaybeJson(e)
    if(parsed&&typeof parsed==='object')return levelOfLegacy(parsed,depth+1,ctx)
    // 泛容器（scope 数组/未知数组）里的裸串按容器口径：private
    // 不升 L3、正文式含「私密」不升；顶层直调保持旧口径。
    consider(e,ctx?{allowPrivate:ctx.allowPrivate===true,exactOnly:ctx.exactOnly===true}:{})
    return best
  }
  if(!e||typeof e!=='object')return 'L1'
  if(Array.isArray(e)){for(const v of e)raise(levelOfLegacy(v,depth+1,ctx));return best}
  // 行级标记全字段认：正文多行第二行、编号列表、summary/
  // currentState 里的 [私密] 行都升 L3——只看正文开头会把
  // 私密摘要/当下状态按 L1 泄漏。能拆行的调用方先拆行，
  // 到这里整条判定即整条升 L3。
  for(const v of Object.values(e))
    if(typeof v==='string'&&(hasPrivateLineMarker(v)||hasEmbeddedObjectLevel(v)||yamlRecordRows(v))){best='L3';break}
  for(const f of LEVEL_FIELDS)considerLevelField(f,e[f])
  // 等级类变体字段（memoryLevel/security_level/accessLevel 等）同权；
  // scope 类变体（storageScope/memory_scope）同样 private 不算，
  // 数组/对象形态也按 scope 口径拆，不被深扫泛容器重新升 L3。
  const isLevelVariant=nk=>/(^|_)(level|privacy|sensitivity|confidentiality|classification|visibility|category|tier)(_|$)/.test(nk)
    ||nk.endsWith('_level')||nk.endsWith('_privacy')
  const isScopeVariant=nk=>/(^|_)scope(_|$)/.test(nk)||nk.endsWith('_scope')
  for(const [k,v] of Object.entries(e)){
    if(LEVEL_FIELDS.includes(k))continue
    const nk=normalizeKeyName(k)
    if(isLevelVariant(nk))considerLevelField(nk.includes('scope')?'scope':nk,v)
    else if(isScopeVariant(nk))considerLevelField('scope',v)
  }
  // 布尔私密标记：private/is_private/sensitive 等为真即 L3
  const byNormKey={}
  for(const [k,v] of Object.entries(e))byNormKey[normalizeKeyName(k)]=v
  for(const f of ['private','is_private','sensitive','is_sensitive','confidential','is_confidential','intimate','is_intimate','restricted','is_restricted','secret','hidden','is_secret','is_hidden','level3','owner_only','is_owner_only','self_only','only_owner','me_only','private_only','is_l3','l3','l3_intimate'])
    if(truthyFlag(byNormKey[f]))best='L3'
  for(const f of ['visible','is_visible','public','is_public','shared','is_shared'])
    if(falsyFlag(byNormKey[f]))best='L3'
  for(const f of ['share_with','shared_with','visible_to','viewers','viewer','allowed_users','visible_users','shared_users','access_users','permitted_users','authorized_users','readers','viewer_list','share_list','allowed_list','visible_list','scope','audience']){
    const v=byNormKey[f]
    const audienceVal=x=>['only_me','onlyme','me','self','owner','owner_only','owner-only','private_only','nobody','no_one','myself'].includes(normalizeKeyName(x))
      ||['仅自己','只有我','只有自己可见','不对外公开','不公开','我自己','本人'].includes(String(x).trim())
    if(Array.isArray(v)&&(v.length===0||v.every(audienceVal)))best='L3'
    if(typeof v==='string'&&audienceVal(v))best='L3'
  }
  for(const f of LEVEL_FIELDS){
    const v=byNormKey[normalizeKeyName(f)]
    if(typeof v==='string'&&/(?:_secret|_sensitive|_private|_confidential)$/i.test(v.trim()))best='L3'
  }
  // 限制形字段：键名沾 private/visible/public/shared/audience/scope/
  // access/可见/共享/保密 词根且值非明确公开，宁多护整对象 L3
  for(const [k,v] of Object.entries(e)){
    const nk=normalizeKeyName(k)
    if(nk==='scope')continue
    if(!/(priv|secret|visib|public|shar|audience|access|permission|restriction|view|can_see|who_can|可见|共享|保密|权限)/.test(nk))continue
    if(v===undefined||v===null||v==='')continue
    const pub=(v===true&&(/(visib|public|shar)/.test(nk)))
      ||(v===false&&!/(visib|public|shar)/.test(nk))
      ||(typeof v==='string'&&/^(?:public|open|everyone|all|公开|所有人|全部可见)$/i.test(v.trim()))
      ||(Array.isArray(v)&&v.length>0&&!v.every(x=>['only_me','me','self','owner','myself'].includes(normalizeKeyName(x))))
    if(!pub)best='L3'
  }
  for(const f of [])
    if(truthyFlag(e[f]))best='L3'
  if(e.tags!==undefined)scanTags(e.tags)
  if(e.labels!==undefined)scanTags(e.labels)
  for(const [k,v] of Object.entries(e)){
    // 等级/scope/tags 字段已按各自口径处理（含数组/对象拆解），
    // 深扫不再泛容器重扫——scope:['private'] 就是被这里升的 L3。
    const nk=normalizeKeyName(k)
    if(LEVEL_FIELDS.includes(k)||isLevelVariant(nk)||isScopeVariant(nk)||k==='tags'||k==='labels')continue
    // 正文不扫；但 visibility/category 容器里的 name/value/detail
    // 是值载体不是正文（{visibility:{value:'private'}}），要认。
    if([...BODY_FIELDS,'title','coreQuote'].includes(k)
      &&!(ctx?.allowPrivate===true&&['name','value','detail','description'].includes(k)))continue
    if(v&&typeof v==='object')
      raise(levelOfLegacy(v,depth+1,{allowPrivate:false,exactOnly:true}))
    else if(typeof v==='string'){
      const parsed=parseMaybeJson(v)
      if(parsed&&typeof parsed==='object')
        raise(levelOfLegacy(parsed,depth+1,{allowPrivate:false,exactOnly:true}))
      // 泛字段短串只认整串恰为明确等级名（L3/L3_intimate/私密/
      // confidential 等）；source/context/policy/state='private'
      // 是普通范围词不升 L3，正文式短串含「私密」也不升。
      // 等级类字段已在上面全量认，不靠这里；visibility/category
      // 容器内（ctx.allowPrivate）裸 private 按该字段口径算 L3。
      else if(v.trim().length<=32)
        consider(v,{allowPrivate:ctx?.allowPrivate===true,exactOnly:true})
    }
  }
  return best
}
const CORE_ROW_KEYS=new Set(['id','text','currentState','summary','level','anchor','anchorDetachedAtMs','anchorSetAtMs','by','state','hits','createdAt','createdAtMs','updatedAtMs','chain','legacyId','supersededBy','trashedAt','preTrashState','status','at','reply','applied','repliedAt','closedAt'])
const levelOfRow=r=>{
  const explicit=['L1','L2','L3'].includes(r?.level)?r.level:'L1'
  // core 自有行快路：只有已知字段时只查正文标记，不全字段深扫
  if(r&&Object.keys(r).every(k=>CORE_ROW_KEYS.has(k))){
    const marked=[r.text,r.summary,r.currentState,r.reply,
      ...(Array.isArray(r.chain)?r.chain.map(c=>c?.text):[])]
      .some(v=>typeof v==='string'&&(hasPrivateLineMarker(v)||hasEmbeddedObjectLevel(v)||yamlRecordRows(v)))
    return marked?'L3':explicit
  }
  const deep=levelOfLegacy(r)
  return LEVEL_RANK[deep]>LEVEL_RANK[explicit]?deep:explicit
}
export function blankMemoryState(){return {records:[],unresolved:[],threads:[],notes:[],tombstones:[],surfaced:{},rejected:[],migratedAt:null,migrationReport:null}}
// 行级归一化缓存：readCoreState 的 raw 串缓存让同一批行对象跨回合
// 复用，每次检索/浮现/会话上下文都整库重扫私密标记是纯重复劳动
// （6000 条单段约 200ms，咪咪 2026-12-26）。只缓存 core 自有行
// （已知字段+原始值，anchor/chain 除外）；异形旧行每次重算不冒
// stale。失效口径：字段增删、任一字段值变化、chain 增删或其正文
// 变化都重算；anchor 与 chain 其余字段在输出里是浅拷贝，调用方
// 改副本不污染缓存模板。返回永远是新副本，调用方改 hits/state
// 不回写缓存。
const normalizeRowCache=new WeakMap()
function cachedNormalizedRow(r,kind,compute){
  if(!r||typeof r!=='object')return compute()
  const keys=Object.keys(r)
  if(!keys.every(k=>CORE_ROW_KEYS.has(k)&&(r[k]===null||typeof r[k]!=='object'||k==='anchor'||k==='chain')))return compute()
  const chainSnap=Array.isArray(r.chain)?r.chain.map(c=>[c,c?.text]):null
  let entry=normalizeRowCache.get(r)
  const valid=entry&&entry.keys.length===keys.length
    &&entry.keys.every((k,i)=>k===keys[i]&&entry.vals[i]===r[k])
    &&((!entry.chainSnap&&!chainSnap)||(entry.chainSnap&&chainSnap
      &&entry.chainSnap.length===chainSnap.length
      &&entry.chainSnap.every((c,i)=>c[0]===chainSnap[i][0]&&c[1]===chainSnap[i][1])))
  if(!valid)entry={keys,vals:keys.map(k=>r[k]),chainSnap,kinds:{}}
  if(!(kind in entry.kinds)){entry.kinds[kind]=compute();normalizeRowCache.set(r,entry)}
  const t=entry.kinds[kind]
  return t?{...t,
    ...(Array.isArray(t.chain)?{chain:t.chain.map(c=>c&&typeof c==='object'?{...c}:c)}:{}),
    ...(t.anchor&&typeof t.anchor==='object'?{anchor:{...t.anchor}}:{})}:null
}
const isLegacyCandidate=state=>state==='candidate'||state==='pending'
export function normalizeMemoryState(rawInput,{preserveLegacyCandidates=false}={}){
  const s=blankMemoryState()
  let raw=parseMaybeJson(rawInput)
  // 损坏抢救面：顶层数组按条目形态分拣——带正文的是记录、
  // 墓碑形的是墓碑、字符串是 rejected 指纹、整包对象并入，
  // 不因顶层不是对象整份丢销毁标记。
  if(Array.isArray(raw)){
    const merged={records:[],tombstones:[],rejected:[]}
    for(const row of raw){
      if(typeof row==='string'){merged.rejected.push(row);continue}
      if(!row||typeof row!=='object')continue
      if(Array.isArray(row.records)||row.tombstones!==undefined||row.rejected!==undefined){
        if(Array.isArray(row.records))merged.records.push(...row.records)
        merged.tombstones.push(...canonicalTombstones(row.tombstones))
        merged.rejected.push(...canonicalStringList(row.rejected))
      }else if(str(row.text))merged.records.push(row)
      else merged.tombstones.push(...canonicalTombstones([row]))
    }
    raw=merged
  }
  if(!raw||typeof raw!=='object')return s
  const arr=v=>{const p=parseMaybeJson(v);return Array.isArray(p)?p:[]}
  // 存量行多行/编号/summary/currentState 带 [私密] 行：整条升
  // L3（levelOfRow 深扫）且剥标记落库，不留 L1 原文泄漏面。
  const cleanRow=r=>{
    const out={...r}
    for(const f of [...BODY_FIELDS,'title','currentState','current_state','coreQuote','reply'])
      if(typeof out[f]==='string'&&hasPrivateLineMarker(out[f]))out[f]=stripPrivateMarkersInText(out[f])
    if(Array.isArray(out.chain))out.chain=out.chain.map(c=>c&&typeof c==='object'&&typeof c.text==='string'&&hasPrivateLineMarker(c.text)?{...c,text:stripPrivateMarkersInText(c.text)}:c)
    return out
  }
  s.records=arr(raw.records).map(r=>cachedNormalizedRow(r,'record',()=>r&&r.id&&firstBodyText(r)?{state:'current',hits:0,...cleanRow(r),level:levelOfRow(r),text:stripPrivateMarkersInText(firstBodyText(r))}:null)).filter(Boolean)
  s.unresolved=arr(raw.unresolved).map(u=>cachedNormalizedRow(u,'unresolved',()=>u&&u.id&&firstBodyText(u)?{...cleanRow(u),text:stripPrivateMarkersInText(firstBodyText(u)),level:levelOfRow(u)}:null)).filter(Boolean)
  s.threads=arr(raw.threads).map(t=>cachedNormalizedRow(t,'thread',()=>t&&t.id?{...cleanRow(t),...(firstBodyText(t)?{text:stripPrivateMarkersInText(firstBodyText(t))}:{}),level:levelOfRow(t)}:null)).filter(Boolean)
  s.notes=arr(raw.notes).map(n=>cachedNormalizedRow(n,'note',()=>n&&n.id?{...cleanRow(n),...(firstBodyText(n)?{text:stripPrivateMarkersInText(firstBodyText(n))}:{}),level:levelOfRow(n)}:null)).filter(Boolean)
  // norm-only 墓碑也是墓碑（口径统一）：canonical 全形态认
  s.tombstones=canonicalTombstones(raw.tombstones)
  const surfaced=parseMaybeJson(raw.surfaced)
  s.surfaced=surfaced&&typeof surfaced==='object'&&!Array.isArray(surfaced)?{...surfaced}:{}
  s.rejected=canonicalStringList(raw.rejected)
  s.migratedAt=typeof raw.migratedAt==='string'?raw.migratedAt:null
  s.migrationReport=raw.migrationReport&&typeof raw.migrationReport==='object'?raw.migrationReport:null
  return preserveLegacyCandidates?s:retireLegacyCandidates(s)
}
// One compatibility projection, not an approval workflow. Existing explicit
// decisions dominate stale suggestions; never create a new timestamp.
function retireLegacyCandidates(s){
  if(!s.records.some(r=>isLegacyCandidate(r.state)))return s
  const ctx=tombstoneCtx(s),rejected=new Set(s.rejected)
  const blocked=text=>!!str(text)&&(rejected.has(fingerprint(text))||isDestroyed(s,text,ctx))
  const established=new Map(),corrected=new Set()
  for(const r of s.records){
    if(!isLegacyCandidate(r.state)){
      for(const id of [r.id,r.legacyId].filter(Boolean))established.set(id,r)
      for(const c of r.chain||[])if(c?.id)corrected.add(c.id)
    }
  }
  s.records=s.records.filter(r=>{
    if(!isLegacyCandidate(r.state))return true
    const ids=[r.id,r.legacyId].filter(Boolean)
    if(ids.some(id=>ctx.tombstoneLegacyIds.has(id))||blocked(r.text))return false
    const existing=ids.map(id=>established.get(id)).find(Boolean)
    if(existing){if(LEVEL_RANK[r.level]>LEVEL_RANK[existing.level])existing.level=r.level;return false}
    r.state=r.retractedAt?'retracted':r.supersededBy||ids.some(id=>corrected.has(id))?'superseded':r.trashedAt?'trashed':'current'
    if(blocked(r.summary))r.summary=r.text.slice(0,80)
    if(blocked(r.currentState))r.currentState=''
    r.chain=(r.chain||[]).filter(c=>!blocked(c.text))
    return true
  })
  return s
}
export const fingerprint=text=>{let h=5381;const t=str(text);for(let i=0;i<t.length;i++)h=((h<<5)+h+t.charCodeAt(i))>>>0;return 'fp'+h.toString(36)+'_'+t.length}
const normText=canonicalNorm // 与墓碑 norm 同一归一：小写+标点/空格全剥
// 销毁 prints（滑窗哈希，只存哈希不存原文）：改述副本共享 ≥8 字片段
// 也拦截。窗口带长度标记 s<长度>.<哈希>，旧存量无标记哈希（10 字窗
// 或 6–9 字整段）继续认。destroyPropagation 复用此处，不双份逻辑。
const printNormalize=t=>String(t||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
export function destroyedWindowHash(text){
  let a=2166136261,b=2166136261
  for(let i=0;i<text.length;i++){
    a=Math.imul(a^text.charCodeAt(i),16777619)>>>0
    b=Math.imul(b^text.charCodeAt(text.length-1-i),16777619)>>>0
  }
  return a.toString(36)+'.'+b.toString(36)
}
const printLengthsCache=new WeakMap()
function printLengths(prints){
  let cached=printLengthsCache.get(prints)
  if(cached)return cached
  const tagged=new Set();let legacy=false
  for(const p of prints){
    const m=/^s(\d+)\./.exec(p)
    if(m)tagged.add(Number(m[1]))
    else if(!p.startsWith('src.'))legacy=true
  }
  cached={tagged:[...tagged].filter(len=>len>=2&&len<=64),legacy}
  printLengthsCache.set(prints,cached)
  return cached
}
export function textMatchesDestroyedPrints(text,prints){
  if(!prints?.size)return false
  const normalized=printNormalize(text)
  if(normalized.length<2)return false
  const {tagged,legacy}=printLengths(prints)
  const hashAt=(start,len)=>{
    let a=2166136261,b=2166136261
    for(let i=0;i<len;i++){
      a=Math.imul(a^normalized.charCodeAt(start+i),16777619)>>>0
      b=Math.imul(b^normalized.charCodeAt(start+len-1-i),16777619)>>>0
    }
    return a.toString(36)+'.'+b.toString(36)
  }
  for(const len of tagged){
    if(len>normalized.length)continue
    for(let i=0;i+len<=normalized.length;i++)
      if(prints.has('s'+len+'.'+hashAt(i,len)))return true
  }
  if(legacy){
    for(let len=6;len<=10&&len<=normalized.length;len++)
      for(let i=0;i+len<=normalized.length;i++)
        if(prints.has(hashAt(i,len)))return true
  }
  return false
}
export const tombstonePrints=s=>new Set((s.tombstones||[]).flatMap(t=>Array.isArray(t.prints)?t.prints:[]))
export function destroyedPrintsForTexts(texts){
  const phrases=new Set()
  const sentences=(texts||[]).flatMap(t=>String(t||'').split(/[。！？；;\n]+/u)).map(x=>x.trim()).filter(Boolean)
  for(const sentence of sentences)if(printNormalize(sentence).length>=6)phrases.add(sentence)
  if(!phrases.size)for(const sentence of sentences)if(printNormalize(sentence).length>=2)phrases.add(sentence)
  const prints=new Set()
  for(const phrase of phrases){
    const text=printNormalize(phrase)
    if(text.length<10){prints.add('s'+text.length+'.'+destroyedWindowHash(text));continue}
    for(let i=0;i+8<=text.length;i++)prints.add('s8.'+destroyedWindowHash(text.slice(i,i+8)))
  }
  return [...prints].slice(0,8000)
}
const tombstoneCtx=s=>({
  prints:tombstonePrints(s),
  fingerprints:new Set(s.tombstones.flatMap(t=>tombstoneFingerprints(t))),
  norms:s.tombstones.flatMap(t=>tombstoneNorms(t)),
  tombstoneLegacyIds:new Set(s.tombstones.map(t=>t.legacyId).filter(Boolean)),
  legacyIndex:new Map(s.records.filter(r=>r.legacyId).map(r=>[r.legacyId,r])),
  idIndex:new Map(s.records.map(r=>[r.id,r])),
  recentText:new Map(s.records.filter(r=>r.state==='current').map(r=>[r.text,r])),
})
const isDestroyed=(s,text,ctx=null)=>{
  const c=ctx&&ctx.fingerprints?ctx:tombstoneCtx(s)
  // Common case: no destruction rules. Do not normalize/hash every
  // historical message just to test an empty set. Nonempty rules retain
  // the exact existing match semantics.
  if(c.fingerprints.size&&c.fingerprints.has(fingerprint(text)))return true
  if(c.norms.length){const nb=normText(text);if(c.norms.some(n=>nb.includes(n)))return true}
  return c.prints.size>0&&textMatchesDestroyedPrints(text,c.prints)
}
// 原话锚点归一：{conversationId,messageId} 为准，sessionId 同值
// 兼容旧面板跳回；只有会话没有消息时保留会话锚（翻原话定位到窗），
// 两者皆无返回 null，调用方如实报告无锚点、不假装有。
export function normalizeAnchor(anchor){
  const a=parseMaybeJson(anchor)
  if(!a||typeof a!=='object'||Array.isArray(a))return null
  const conversationId=str(a.conversationId||a.conversation_id||a.sessionId||a.session_id)
  const messageId=str(a.messageId||a.message_id)
  if(!conversationId&&!messageId)return null
  return {conversationId,messageId,sessionId:conversationId,
    ...(str(a.at)?{at:str(a.at)}:{}),...(str(a.quote)?{quote:str(a.quote).slice(0,300)}:{})}
}
// 真删会话只拆原话证据，不销毁已经形成的独立正式记忆。
// 保留断锚的版本戳，使旧 core 合并不能借 fallback 恢复已删原话。
const LEGACY_SOURCE_FIELDS=['source','sourceConversationId','source_conversation_id','sourceMessageIds','source_message_ids','conversationId','conversation_id','messageId','message_id','coreQuote','core_quote']
function clearRowSource(row){
  row.anchor=null
  for(const field of LEGACY_SOURCE_FIELDS)delete row[field]
}
export function detachCoreConversationSource(state,sessionId,{at=Date.now()}={}){
  const s=normalizeMemoryState(state);let changed=0
  const matches=value=>{const a=normalizeAnchor(anchorOfLegacy(value));return a?.conversationId===sessionId}
  for(const list of [s.records,s.unresolved,s.threads,s.notes])for(const row of list){
    let detached=false
    if(matches(row)){
      clearRowSource(row)
      touchRecord(row,at);row.anchorDetachedAtMs=row.updatedAtMs;delete row.anchorSetAtMs
      detached=true
    }
    if(Array.isArray(row.evidenceRefs)){
      const refs=row.evidenceRefs.filter(ref=>(ref?.sessionId||ref?.conversationId)!==sessionId)
      if(refs.length!==row.evidenceRefs.length){row.evidenceRefs=refs;detached=true}
    }
    if(Array.isArray(row.chain)){
      const chain=row.chain.map(item=>{if(!item||typeof item!=='object'||!matches(item))return item;const copy={...item};clearRowSource(copy);detached=true;return copy})
      if(detached)row.chain=chain
    }
    if(detached)changed++
  }
  return {state:s,changed}
}
// 助手判断后写回：正文+当下状态；销毁过的永不复活；10分钟内同文去重
export function appendRecord(state,opts={}){
  return appendRecordRaw(normalizeMemoryState(state),isLegacyCandidate(opts.recordState)?{...opts,recordState:'current'}:opts)
}
// 批量追加快路：整包只 normalize 一次，逐条 appendRecordRaw，
// 大导入不二次方冻结（Operit 导入走这里）
export function appendRecordsBatch(state,optsList){
  let s=normalizeMemoryState(state);let added=0
  const ctx=tombstoneCtx(s)
  for(const opts of optsList||[]){
    const r=appendRecordRaw(s,isLegacyCandidate(opts?.recordState)?{...opts,recordState:'current'}:opts,ctx);s=r.state
    if(r.record&&!r.deduped){
      added++
      ctx.idIndex.set(r.record.id,r.record)
      if(r.record.legacyId)ctx.legacyIndex.set(r.record.legacyId,r.record)
      if(r.record.state==='current')ctx.recentText.set(r.record.text,r.record)
    }
  }
  return{state:s,added}
}
// 批量迁移快路：s 已归一化时原地追加，避免每条整包 normalize 的 O(n²)
function appendRecordRaw(s,{text,currentState='',summary='',level='L1',anchor=null,by='',at,id,legacyId,recordState='current',hits=0,chain,supersededBy}={},ctx=null){
  // 正文/summary/currentState 任一带 [私密] 行整条升 L3 并剥
  // 标记，显式 level=L1 也不降级泄漏。
  if([text,currentState,summary].some(v=>hasPrivateLineMarker(v)||hasEmbeddedObjectLevel(v)||yamlRecordRows(v)))level='L3'
  const body=stripPrivateMarkersInText(str(text));if(!body)throw new Error('记忆正文不能为空')
  currentState=stripPrivateMarkersInText(str(currentState));summary=stripPrivateMarkersInText(str(summary))
  const destroyed=isDestroyed(s,body,ctx)
    ||[legacyId,id].filter(Boolean).some(key=>ctx?ctx.tombstoneLegacyIds.has(key):s.tombstones.some(t=>t.legacyId===key))
  if(destroyed)return{state:s,record:null,rejected:'destroyed'}
  const t=at??Date.now()
  const dup=ctx
    ? (id?ctx.idIndex.get(id):legacyId?ctx.legacyIndex.get(legacyId):recordState==='current'?ctx.recentText.get(body):undefined)
    : id?s.records.find(r=>r.id===id):legacyId?s.records.find(r=>r.legacyId===legacyId):s.records.find(r=>r.state==='current'&&r.text===body&&recordState==='current'&&Math.abs(t-(r.createdAtMs||0))<600000)
  if(dup&&!id&&!legacyId&&Math.abs(t-(dup.createdAtMs||0))>=600000)return appendRecordRaw(s,{text,currentState,summary,level,anchor,by,at,id,legacyId,recordState,hits,chain,supersededBy},null)
  if(dup){if(LEVEL_RANK[level]>LEVEL_RANK[dup.level||'L1'])dup.level=level;const a=normalizeAnchor(anchor);if(a&&!normalizeAnchor(dup.anchor)?.messageId){dup.anchor=a;touchRecord(dup,t);dup.anchorSetAtMs=dup.updatedAtMs}return{state:s,record:dup,deduped:true}}
  const record={id:id||newMemoryId(),text:body.slice(0,8000),currentState:str(currentState).slice(0,2000),summary:str(summary).slice(0,1000)||body.slice(0,80),level:['L1','L2','L3'].includes(level)?level:'L1',anchor:normalizeAnchor(anchor),by:str(by),state:recordState,hits:hits||0,createdAt:nowIso(t),createdAtMs:t,updatedAtMs:t,chain:Array.isArray(chain)?chain.map(c=>c&&typeof c==='object'&&typeof c.text==='string'?{...c,text:stripPrivateMarkersInText(c.text)}:c):[],...(legacyId?{legacyId}:{}),...(supersededBy?{supersededBy}:{})}
  s.records.push(record)
  s.rejected=s.rejected.filter(f=>f!==fingerprint(body))
  return{state:s,record}
}
// 变迁：新替旧留链，问现在只返 current
export function supersedeRecord(state,id,{text,currentState,reason='',at,anchor,level}={}){
  const s=normalizeMemoryState(state);const old=s.records.find(r=>r.id===id)
  if(!old||old.state!=='current')return{state:s,record:null}
  if(str(text)===old.text){
    const status=currentState===undefined?old.currentState:stripPrivateMarkersInText(str(currentState)).slice(0,2000)
    const nextLevel=level==='L3'||hasPrivateLineMarker(currentState)||hasEmbeddedObjectLevel(currentState)||yamlRecordRows(currentState)?'L3':old.level
    if(status===old.currentState&&nextLevel===old.level)return{state:s,record:old,unchanged:true}
    old.currentState=status;old.level=nextLevel;touchRecord(old,at)
    const a=normalizeAnchor(anchor)
    if(a){old.anchor=a;old.anchorSetAtMs=old.updatedAtMs}
    return{state:s,record:old}
  }
  // 新事实锚本轮原话；本轮无锚才继承旧锚，不丢翻原话入口
  const r=appendRecord(s,{text,currentState,level:level==='L3'?'L3':old.level,anchor:normalizeAnchor(anchor)||old.anchor,at})
  if(!r.record)return{state:r.state,record:null,rejected:r.rejected}
  const ns=r.state;const o=ns.records.find(x=>x.id===id);o.state='superseded';o.supersededBy=r.record.id;touchRecord(o,at)
  const rec=ns.records.find(x=>x.id===r.record.id);rec.chain=[...(old.chain||[]),{id:old.id,text:old.text,reason:str(reason),at:nowIso(at)}]
  return{state:ns,record:rec}
}
// 撤回/更正账本
export function correctRecord(state,id,{text='',reason='',at,anchor,level}={}){
  if(str(text))return supersedeRecord(state,id,{text,reason:reason||'更正',at,anchor,level})
  const s=normalizeMemoryState(state);const r=s.records.find(x=>x.id===id)
  if(!r)return{state:s,record:null}
  r.state='retracted';if(level==='L3')r.level='L3';r.retractReason=str(reason);r.retractedAt=nowIso(at);touchRecord(r,at);return{state:s,record:r}
}
// 清理：软删进回收站；destroy 永久+墓碑指纹防复活
export function cleanupRecord(state,id,{destroy=false,reason='',at}={}){
  const s=normalizeMemoryState(state);const r=s.records.find(x=>x.id===id)
  if(!r)return{state:s,removed:null}
  if(destroy){
    const prints=destroyedPrintsForTexts([r.text,r.currentState,r.summary,...(r.chain||[]).map(c=>c.text)])
    s.tombstones.push({fingerprint:fingerprint(r.text),norm:normText(r.text),prints,legacyId:r.legacyId||r.id,at:nowIso(at),reason:str(reason)})
    if(r.legacyId&&r.legacyId!==r.id)s.tombstones.push({legacyId:r.id,at:nowIso(at),reason:str(reason)})
    s.records=s.records.filter(x=>x.id!==id)
    delete s.surfaced[id]
    // prints scrub：同文/改述/便条/未解决/线索/链一并清，不留副本
    return{state:scrubDestroyed(s),removed:r,destroyed:true}}
  if(TERMINAL_STATES.has(r.state))return{state:s,removed:null} // 撤回/取代不能经回收站恢复为当前
  if(r.state==='trashed')return{state:s,removed:r}
  r.preTrashState=r.state;r.state='trashed';r.trashedAt=nowIso(at);touchRecord(r,at);return{state:s,removed:r}
}
// 单条记录的修改时间必须单调；同毫秒删除/恢复也不能被旧快照翻回。
const touchRecord=(r,at)=>{r.updatedAtMs=Math.max(timeMs(at??Date.now())||0,(Number(r.updatedAtMs)||Number(r.createdAtMs)||0)+1)}
export function archiveRecord(state,id,{at,restore=false}={}){
  const s=normalizeMemoryState(state),r=s.records.find(x=>x.id===id)
  if(!r||r.state!==(restore?'archived':'current'))return{state:s,record:null}
  r.state=restore?'current':'archived';touchRecord(r,at);return{state:s,record:r}
}
export function restoreRecord(state,id,{at}={}){
  const s=normalizeMemoryState(state);const r=s.records.find(x=>x.id===id)
  if(!r||r.state!=='trashed')return{state:s,record:null} // 只能恢复回收站，不能翻用户撤回/取代
  // Older builds allowed terminal records into trash. Respect their surviving correction evidence.
  const superseded=!!r.supersededBy||s.records.some(other=>other.id!==r.id&&other.chain?.some(c=>c.id===r.id))
  r.state=r.retractedAt||r.retractReason?'retracted':superseded?'superseded':
    ['archived','retracted','superseded'].includes(r.preTrashState)?r.preTrashState:'current'
  delete r.preTrashState;delete r.trashedAt;touchRecord(r,at);return{state:s,record:r}
}

// ---------- 未解决清单：他自己记、自己划 ----------
export function unresolvedOp(state,opts={}){return unresolvedOpRaw(normalizeMemoryState(state),opts)}
function unresolvedOpRaw(s,{action,text='',id='',by='',at,level='L1'}={}){
  if(action==='add'){const body=stripPrivateMarkersInText(str(text));if(!body)throw new Error('未解决事项不能为空')
    const dup=s.unresolved.find(u=>u.status==='open'&&u.text===body);if(dup){if(level==='L3'||hasPrivateLineMarker(text)||yamlRecordRows(text))dup.level='L3';return{state:s,item:dup,deduped:true}}
    const item={id:newMemoryId('open'),text:body,status:'open',by:str(by),level:(hasPrivateLineMarker(text)||hasEmbeddedObjectLevel(text)||yamlRecordRows(text))?'L3':levelOfLegacy({level}),createdAt:nowIso(at)};s.unresolved.push(item);return{state:s,item}}
  if(action==='close'){const u=s.unresolved.find(x=>x.id===id||x.text===str(text));if(!u)return{state:s,item:null}
    u.status='closed';u.closedAt=nowIso(at);return{state:s,item:u}}
  return{state:s,items:s.unresolved.filter(u=>u.status==='open')}
}

// ---------- 会话线索 ----------
export function threadClose(state,opts={}){return threadCloseRaw(normalizeMemoryState(state),opts)}
function threadCloseRaw(s,{text,at,level='L1'}={}){const body=stripPrivateMarkersInText(str(text));if(!body)throw new Error('线索不能为空')
  const thread={id:newMemoryId('thread'),text:body,level:(hasPrivateLineMarker(text)||hasEmbeddedObjectLevel(text)||yamlRecordRows(text))?'L3':levelOfLegacy({level}),at:nowIso(at)};s.threads.push(thread)
  return{state:s,thread}
}

// ---------- 便条：人写，助手判断回话 ----------
export function addNote(state,opts={}){return addNoteRaw(normalizeMemoryState(state),opts)}
function addNoteRaw(s,{text,at,level='L1'}={}){const body=stripPrivateMarkersInText(str(text));if(!body)throw new Error('便条不能为空')
  const note={id:newMemoryId('note'),text:body,status:'pending',level:(hasPrivateLineMarker(text)||hasEmbeddedObjectLevel(text)||yamlRecordRows(text))?'L3':levelOfLegacy({level}),at:nowIso(at)};s.notes.push(note);return{state:s,note}
}
export function replyNote(state,id,{reply,applied=false,at,level}={}){
  const s=normalizeMemoryState(state);const n=s.notes.find(x=>x.id===id)
  if(!n)return{state:s,note:null}
  n.status='replied';if(level==='L3'||hasPrivateLineMarker(reply)||hasEmbeddedObjectLevel(reply)||yamlRecordRows(reply))n.level='L3';n.reply=stripPrivateMarkersInText(str(reply));n.applied=!!applied;n.repliedAt=nowIso(at);return{state:s,note:n}
}

// ---------- 检索：一次归一化、每条正文一次分词；数字必须完整命中 ----------
const searchText=t=>str(t).normalize('NFKC').toLowerCase()
const numericTokens=t=>t.match(/[0-9]+/g)||[]
const bigrams=t=>{const s=t.replace(/\s+/g,'');const out=new Set();for(let i=0;i<s.length-1;i++)out.add(s.slice(i,i+2));return out}
const prepareQuery=q=>{const text=searchText(q),numbers=numericTokens(text);return {text,numbers,onlyNumber:/^[0-9]+$/.test(text),grams:bigrams(text)}}
const exactNumbers=(tokens,numbers)=>tokens.every(number=>numbers.has(number))
// 面板的字面筛选与模型检索共享完整数字/全角归一口径。
export function memoryTextMatches(query,text){
  const q=searchText(query),t=searchText(text)
  return !!q&&t.includes(q)&&exactNumbers(numericTokens(q),new Set(numericTokens(t)))
}
// 检索预备缓存：键就是正文+摘要+当下状态本身，改文自动换键、
// 不存在失效口径问题；满 12000 条整表清掉重建（两助手各 6000
// 量级）。存归一文本、数字集、bigram 集，浮现 8 段共用一份。
const searchPrepCache=new Map()
function recordSearchPrep(r){
  // L3 不进强引用缓存（私聊浮现查过也不留正文副本在 Map 里）
  if(r.level==='L3')return {t:searchText([r.text,r.summary,r.currentState].filter(Boolean).join(' ')),numbers:null,grams:null}
  // 长度前缀键：正文真带 NUL 也不撞键
  const a=r.text||'',b=r.summary||'',c=r.currentState||''
  const key=a.length+':'+a+b.length+':'+b+c
  let prep=searchPrepCache.get(key)
  if(!prep){
    if(searchPrepCache.size>=12000)searchPrepCache.clear()
    prep={t:searchText([r.text,r.summary,r.currentState].filter(Boolean).join(' ')),numbers:null,grams:null}
    searchPrepCache.set(key,prep)
  }
  return prep
}
function rankRecords(s,queries,{limit=8,includeHistory=false,allowL3=false,vectorScores=null,vectorFloor=0.55}={}){
  const prepared=queries.map(prepareQuery),groups=prepared.map(()=>[])
  for(const r of s.records){
    if(!(includeHistory?['current','superseded','archived'].includes(r.state):r.state==='current')||(!allowL3&&r.level==='L3'))continue
    const prep=recordSearchPrep(r),t=prep.t
    let words,numbers
    for(let i=0;i<prepared.length;i++){
      const q=prepared[i]
      if(!q.text)continue
      // 数字查不到时不让近似字串、模糊向量冒充证据；混合查询也必须满足完整数字。
      if(q.numbers.length&&!exactNumbers(q.numbers,numbers??=(prep.numbers??=new Set(numericTokens(t)))))continue
      let lex=0
      if(t.includes(q.text)||q.onlyNumber)lex=1
      else if(q.grams.size){
        words??=(prep.grams??=bigrams(t))
        let hit=0;for(const gram of q.grams)if(words.has(gram))hit++
        lex=hit/q.grams.size
      }
      const vec=vectorScores?.[r.id]
      const vecOk=typeof vec==='number'&&vec>=vectorFloor?vec:0
      const score=Math.max(lex,vecOk)*(1+Math.min(r.hits||0,10)*0.02)
      if(score>=0.18)groups[i].push({record:r,score})
    }
  }
  const count=Math.max(1,Math.min(limit,20))
  return groups.map(scored=>scored.sort((a,b)=>((b.record.state==='current')-(a.record.state==='current'))||b.score-a.score).slice(0,count)
    .map(({record:r,score})=>({id:r.id,text:r.text,currentState:r.currentState,level:r.level,anchor:r.anchor,score:+score.toFixed(3),
      ...(includeHistory&&r.chain?.length?{history:r.chain}:{})})))
}
export function searchRecords(state,opts={}){
  return rankRecords(normalizeMemoryState(state),[opts.query||''],opts)[0]
}
// 自动浮现：够格才递，留空优先；当天新事静默；一本冷却账
export function surfaceRecords(state,{query='',queries=null,at,allowL3=false,vectorScores=null,floor=0.35,silenceMinutes=120,cooldownHours=24,recordExposure=true}={}){
  const s=normalizeMemoryState(state);const t=at??Date.now()
  // 短段分别计分，保留每段原顶6的语义，但不再为每段重扫/归一化整库。
  const generic=new Set(['他','她','今天','明天','昨天','现在','看看','提醒','自由活动','随机醒来看看','没事时随机醒来看看'])
  const segments=(Array.isArray(queries)?queries:[]).map(q=>str(q).trim()).filter(q=>q.length>=2&&!generic.has(q)).slice(0,8)
  const groups=rankRecords(s,segments.length?segments:[query],{limit:6,allowL3,vectorScores})
  const best=new Map()
  for(const h of groups.flat()){const prev=best.get(h.id);if(!prev||h.score>prev.score)best.set(h.id,h)}
  const hits=[...best.values()].sort((a,b)=>b.score-a.score)
  const byId=new Map(s.records.map(r=>[r.id,r])),out=[]
  const explicitQuestion=!segments.length&&asksExplicitRecall(query)
  const topicQuestion=!segments.length&&asksTopicQuestion(query)
  for(const h of hits){
    if(h.score<floor)continue
    const r=byId.get(h.id)
    const directQuestion=explicitQuestion||topicQuestion&&h.score>=0.65
    if(!directQuestion&&r?.createdAtMs&&t-r.createdAtMs<silenceMinutes*60000)continue
    const last=s.surfaced[h.id]||0
    if(!directQuestion&&t-last<cooldownHours*3600000)continue
    out.push(h);if(out.length>=2)break
  }
  return{state:recordExposure&&out.length?markSurfacedRecords(s,out,t).state:s,surfaced:out}
}
// 回合成功之后在最新状态上记账，绝不回写请求开始时的旧快照。
export function markSurfacedRecords(state,hits,at=Date.now()){
  const s=normalizeMemoryState(state),byId=new Map(s.records.map(r=>[r.id,r]));let changed=false
  for(const h of hits||[]){
    const r=byId.get(h.id)
    if(!r||r.state!=='current'||r.text!==h.text||r.currentState!==h.currentState||r.level!==h.level||(s.surfaced[h.id]||0)>=at)continue
    s.surfaced[h.id]=at;r.hits=(r.hits||0)+1;changed=true
  }
  return {state:s,changed}
}
// 换窗召回：未回便条+未解决+上次线索+新近记录。
// 日常回合 lean 瘦身封顶（便条3/未解决5/线索1截300字/最近2），
// 新窗首轮与 memory_session_start 全量封顶（便条10/未解决20/最近5）；
// 封顶余量明示条数并指路工具，不静默丢未解决与便条可见性。
export const SESSION_CAPS={lean:{notes:3,unresolved:5,recent:2,threadChars:300},full:{notes:10,unresolved:20,recent:5,threadChars:1000}}
// Derived session clues must not reassert a withdrawn fact as current. Keep
// originals in storage; only suppress evidence-backed conflicting summaries.
function sessionClueFilter(state){
  const cueGrams=value=>bigrams(searchText(value).replace(/[0-9]+/g,'').replace(/(?:用户|顾客|当时|之前|上次|现在|我们|的|是|了|在|有)/gu,'').replace(/[^\p{L}]/gu,''))
  const stale=state.records.filter(r=>['superseded','retracted','trashed'].includes(r.state)).map(old=>({
    anchor:normalizeAnchor(old.anchor),
    facts:[old.text,...(str(old.currentState).length>=8?[old.currentState]:[])].map(value=>str(value)).filter(Boolean)
      .map(text=>({text,nums:numericTokens(searchText(text)),cues:cueGrams(text)})),
  }))
  if(!stale.length)return ()=>true
  return row=>{
    const body=str(row.text),source=normalizeAnchor(row.anchor)
    const numbers=new Set(numericTokens(searchText(body)))
    const grams=cueGrams(body)
    return !stale.some(({anchor,facts})=>{
      if(anchor?.messageId&&source?.messageId&&anchor.messageId===source.messageId&&anchor.conversationId===source.conversationId)return true
      return facts.some(({text,nums,cues})=>{
        if((text.length>=4||searchText(text)===searchText(body))&&memoryTextMatches(text,body))return true
        // Numeric overlap alone isn't evidence: require all exact digits plus
        // a shared subject bigram, not a neighboring number or unrelated usage.
        return nums.length&&exactNumbers(nums,numbers)&&Array.from(cues).some(cue=>grams.has(cue))
      })
    })
  }
}
export function sessionStart(state,{allowL3=false,limit,lean=false,excludeRecentIds=[]}={}){
  const s=normalizeMemoryState(state)
  const caps=lean?SESSION_CAPS.lean:SESSION_CAPS.full
  const clueAllowed=sessionClueFilter(s)
  const allowed=x=>(allowL3||x.level!=='L3')&&clueAllowed(x)
  const notesAll=s.notes.filter(n=>n.status==='pending'&&allowed(n))
  const unresolvedAll=s.unresolved.filter(u=>u.status==='open'&&allowed(u))
  const omitted=new Set(excludeRecentIds)
  const recentLimit=Math.max(0,Math.min(limit??caps.recent,20))
  return{
    notes:notesAll.slice(0,caps.notes),notesTotal:notesAll.length,
    unresolved:unresolvedAll.slice(0,caps.unresolved),unresolvedTotal:unresolvedAll.length,
    thread:[...s.threads].reverse().find(allowed)||null,
    recent:recentLimit?s.records.filter(r=>r.state==='current'&&(allowL3||r.level!=='L3')&&!omitted.has(r.id)).slice(-recentLimit).reverse():[]
      .map(r=>({id:r.id,text:r.text,currentState:r.currentState,level:r.level})),
  }
}
export function sessionStartContext(state,opts={}){
  const x=sessionStart(state,opts);const lines=[];const caps=opts.lean?SESSION_CAPS.lean:SESSION_CAPS.full
  if(x.notes.length)lines.push('【未回便条（先判断改不改并回话）】\n'+x.notes.map(n=>`- (${n.id}) ${n.text}`).join('\n')
    +(x.notesTotal>x.notes.length?`\n- …另有 ${x.notesTotal-x.notes.length} 条未回便条未展开，memory_session_start 看全量。`:''))
  if(x.unresolved.length)lines.push('【未解决清单（你自己记的，完了就划掉）】\n'+x.unresolved.map(u=>`- (${u.id}) ${u.text}`).join('\n')
    +(x.unresolvedTotal>x.unresolved.length?`\n- …另有 ${x.unresolvedTotal-x.unresolved.length} 条未解决未展开，memory_unresolved action=list 看全量。`:''))
  if(x.thread)lines.push('【上次聊到】\n'+str(x.thread.text).slice(0,caps.threadChars))
  if(x.recent.length)lines.push('【最近记下的】\n'+x.recent.map(r=>`- ${r.text}${r.currentState?'（当下：'+r.currentState+'）':''}`).join('\n'))
  return lines.join('\n\n')
}
// 旧中期/画像真实形状：midTerm 是 {days:{date:{detail,highlights,events}}}
// 或数组；profileTraits 是 {traits:[...]} 或数组。备份/迁移共用一处解析。
// 纯文本行（[重要]/[日期]/引号/{备注} 开头）不误杀；[私密] 升 L3。
// 宽松对象段（单引号/无引号键形，Python dict repr/旧导出）与
// 字段碎片（"level": "L3" 普通尾）：提取等级+正文，段外普通
// 正文保留，不泄漏、不整丢。
const YAML_LEVEL_KEYS=new Set(['level','memorylevel','security_level','privacylevel','privacy_level','privacy','visibility','category','sensitivity','tier','classification','access','confidentiality','scope','security','audience','protection','sharing','permission','permissions','owner','restriction','visibilitylevel','accesslevel','等级','隐私等级','隐私','私密等级','级别','密级','保密等级','隐私级别','保密级别','私密级别','安全等级','可见范围','共享范围','可见性','访问权限','保密性','敏感度','memory_level','securitylevel','access_level','visibility_level','sharinglevel','protectionlevel','confidentialitylevel','记忆等级','隐私程度','保密程度','私密程度','可见对象','共享对象','访问范围','权限级别','安全级别','敏感级别'])
const YAML_BOOL_TRUE_KEYS=new Set(['owneronly','isprivate','private','secret','hidden','ishidden','is_private','sensitive','confidential','intimate','isintimate','selfonly','meonly','privateonly','issensitive','isconfidential','isrestricted','isowneronly','onlyowner','owner_only','is_secret','is_sensitive','is_confidential','is_intimate','is_restricted','is_hidden','is_owner_only','self_only','me_only','private_only'])
const YAML_BOOL_FALSE_KEYS=new Set(['visible','isvisible','public','shared','ispublic','isshared','is_public','is_shared','is_visible'])
const YAML_BODY_KEYS=new Set(['text','content','body','note','memory','fact','detail','description','value','summary','title','message','entry','memo','observation','headline','data','response','正文','内容','记录','摘要','详情','备注','笔记','描述','事件','故事','日记','感受','记忆','想法','心情','梦境','对话'])
const YAML_META_KEYS=new Set(['id','at','createdat','updatedat','legacyid','anchor','by','createdby','updatedby','hits','state','lifecycle'])
const yamlRecordRows=text=>{
  const rawText=str(text);if(!/[:：=]/.test(rawText))return null // 升 L3 必有键值行，无冒号/等号必不命中
  const lines=rawText.split(/\n+/)
  // 真 JSON 碎片（{ / } / [ / ] 独行、引号键值带尾逗号）不是 YAML，
  // 交碎片守卫整段丢弃，不抢救成正文行
  if(lines.some(l=>/^\s*[{}[\]]\s*$/.test(l)
    ||/^\s*["'][A-Za-z_][A-Za-z0-9_]*["']\s*:\s*["'][^"']*["']\s*,\s*$/.test(l)))return null
  const levelValue=/^\[?["']?(L3|l3_intimate|private|intimate|confidential|only_me|secret|hidden|self|owner-only|私密|高度私密|亲密|仅自己可见|仅本人可见|仅本人|只有自己|不公开|保密|绝密|机密|仅自己|不共享|只有自己可见|不对外公开|nobody|myself|仅限本人|非公开|3)["']?\]?(?:\s*#.*|\s*[,;.])?\s*$/i
  const records=[];let cur=null,blockBody=false,pendingTags=false
  const newRecord=()=>{cur={level:false,bodies:[],plain:[]};records.push(cur);return cur}
  const ensure=()=>cur||newRecord()
  for(const rawLine of lines){
    const line=rawLine.trim();if(!line)continue
    const dash=/^-\s+/.test(line)
    const content=dash?line.replace(/^-\s+/,''):line
    const km=content.match(/^["']?([A-Za-z_][A-Za-z0-9_]*|[\p{Script=Han}]{1,8})["']?\s*[:：=]\s*(.*)$/u)
    if(dash&&cur&&(cur.bodies.length||cur.plain.length||cur.level))newRecord()
    if(!km){
      const r=ensure()
      if(pendingTags&&/^(?:私密|亲密|L3|l3_intimate)$/i.test(content)){r.level=true;pendingTags=false;continue}
      pendingTags=false
      if(blockBody){r.bodies.push(content);continue}
      if(r.level&&!r.bodies.length)r.bodies.push(content)
      else if(r.bodies.length||r.level)r.plain.push(content)
      else r.plain.push(content)
      continue
    }
    const key=km[1].toLowerCase(),value=km[2].trim()
    const r=ensure()
    if(YAML_LEVEL_KEYS.has(key)&&levelValue.test(value)){r.level=true;continue}
    if(YAML_BOOL_TRUE_KEYS.has(key)&&/^(?:true|1|yes|on|["'](?:true|yes|on)["'])$/i.test(value)){r.level=true;continue}
    if(YAML_BOOL_FALSE_KEYS.has(key)&&/^(?:false|0|no|off|["'](?:false|no|off)["'])$/i.test(value)){r.level=true;continue}
    if(/^(?:sharewith|share_with|shared_with|viewers|viewer_list|visibleusers|visible_users|shared_users|readers|allowedusers|allowed_users|visibleto|visible_to)$/.test(key)
      &&/^(?:\[\s*\]|\[\s*["']?(?:me|only_me|self|owner)["']?\s*\])$/i.test(value)){r.level=true;continue}
    if(YAML_META_KEYS.has(key))continue
    if(YAML_BODY_KEYS.has(key)||isBodyFieldName(km[1])){
      if(/^[|>][+-]?$/.test(value)){blockBody=true;continue}
      blockBody=false
      r.bodies.push(value.replace(/^["']|["']$/g,''));continue
    }
    blockBody=false
    if(key==='tags'||key==='labels'||key==='categories'||key==='keywords'){
      if(/私密|亲密|L3/i.test(value))r.level=true
      else pendingTags=true
      continue
    }
    if(YAML_LEVEL_KEYS.has(key)||YAML_BOOL_TRUE_KEYS.has(key)||YAML_BOOL_FALSE_KEYS.has(key)){
      r.plain.push(content);continue
    }
    // 带等级记录里未知键值当正文（等级作用整条），绝不 plain L1 落库
    r.bodies.push(value.replace(/^["']|["']$/g,''))
  }
  const rows=[]
  for(const r of records){
    for(const t of r.plain)rows.push({text:t})
    for(const t of r.bodies)rows.push(r.level?{text:t,level:'L3'}:{text:t})
  }
  return rows.some(r=>r.level==='L3')?rows:null
}
const looseEmbeddedRows=(text,plainRow)=>{
  const yaml=yamlRecordRows(text)
  if(yaml)return yaml
  const s=str(text);const rows=[];let cursor=0,found=false,invalid=false
  const pushPlain=chunk=>{
    const c=str(chunk).trim();if(!c)return
    // 段外仍是结构碎片（截断对象的 {"content":"私密坏事",）：
    // 整段不抢救，交调用方丢弃+警告，绝不把碎片按 L1 落库
    if(/[{[]\s*["']?\w+["']?\s*[:=]/.test(c)
      ||/["'](?:text|content|summary|body|note|memory)["']\s*[:=]/i.test(c)){invalid=true;return}
    if(plainRow)rows.push(...plainRow(c))
    else for(const line of c.split(/\n+/))if(line.trim())rows.push({text:line.trim()})
  }
  const segRe=/\{[^{}]*\}|["'](?:privacyLevel|privacy_level|memoryLevel|security_level|level|privacy|visibility|category|sensitivity|tier|classification|access|confidentiality|security|audience|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList|scope|private|isPrivate|hidden|secret|restricted|is_secret|is_private|sensitive|confidential|intimate|isSensitive|isIntimate|ownerOnly|visible|public|shared|isHidden)["']\s*[:：=]\s*["']?(?:L3|l3_intimate|private|intimate|confidential|only_me|私密|3|true|false|0|1)["']?/gi
  let m
  while((m=segRe.exec(s))){
    const seg=m[0]
    const segParsed=seg.replace(/\\"/g,'"').replace(/\\'/g,"'")
    const levelM=segParsed.match(/(?:privacyLevel|privacy_level|memoryLevel|security_level|level|privacy|visibility|category|sensitivity|tier|classification|access|confidentiality|security|audience|protection|sharing|permissions?|owner|restriction|level3|viewers|viewer|shareWith|sharedWith|allowedUsers|visibleTo|ownerOnly|isHidden|is_hidden|isRestricted|visible|public|shared|visibilityLevel|accessLevel|hidden|restricted|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|ownerId|selfOnly|meOnly|privateOnly|viewerList|shareList|allowedList|visibleList)["']?\s*[:：=]\s*["']?(L3|l3_intimate|private|intimate|confidential|only_me|hidden|secret|self|owner-only|仅自己|只有我|不公开|保密|top_secret|highly_sensitive|strictly_confidential|very_private|off|none|nobody|no_one|myself|private_only|owner_only|只有自己可见|不对外公开|私密|3\b)/i)
      ||segParsed.match(/scope["']?\s*[:：=]\s*["']?(L3|l3_intimate|intimate|only_me|私密)/i)
      ||segParsed.match(/(?:private|isPrivate|is_private|sensitive|isSensitive|confidential|isConfidential|intimate|isIntimate|restricted|secret|hidden|is_secret|isSecret|isHidden|is_hidden|isRestricted|level3|ownerOnly|isOwnerOnly|selfOnly|onlyOwner|meOnly|privateOnly|owner_only|is_owner_only|self_only|only_owner|me_only|private_only|is_restricted|isL3|l3|l3_intimate)["']?\s*[:：=]\s*(?:true|yes|on|1|y|t|是|["'](?:true|yes|on|y|t|是)["'])/i)
      ||segParsed.match(/(?:shareWith|sharedWith|viewers|viewer|allowedUsers|visibleTo|visibleUsers|sharedUsers|accessUsers|permittedUsers|authorizedUsers|readers|viewerList|shareList|allowedList|visibleList|scope|audience)["']?\s*[:：=]\s*(?:\[\s*\]|["'](?:me|self|owner-only|nobody|no_one|myself|private_only|owner_only|owner)["']|\[\s*["'](?:only_me|onlyMe|me|self|owner|myself|owner-only|我自己|本人)["']\s*\])/i)
      ||segParsed.match(/(?:visible|isVisible|public|shared|is_visible|is_public|is_shared|isPublic|isShared)["']?\s*[:：=]\s*(?:false|no|off|0|n|f|否|["'](?:false|no|off|n|f|否)["'])/i)
    const bodyM=segParsed.match(/(?:text|content|summary|body|note|memory|fact|statement|detail|details|description|desc|excerpt|snippet|quote|annotation|remark|comment|value|name|title|currentState|current_state)["']?\s*[:：=]\s*(["'])([\s\S]*?)\1/i)
    if(!levelM&&!bodyM)continue
    // 正文键在但值未引号/已损坏（{content:私密坏事,level:L3}）：
    // 不抢救，整段丢弃+警告的旧口径不变
    if(seg.startsWith('{')&&/(?:text|content|summary|body|note|memory|fact|statement|detail|details|description|desc|excerpt|snippet|quote|annotation|remark|comment|value|name|title|currentState|current_state)["']?\s*[:：=]/i.test(segParsed)&&!bodyM)return null
    found=true
    pushPlain(s.slice(cursor,m.index))
    if(invalid)return null
    const level=levelM?'L3':'L1'
    const body=bodyM?bodyM[2].trim():''
    if(body)rows.push(level==='L3'?{text:body,level:'L3'}:{text:body})
    cursor=m.index+seg.length
  }
  if(!found)return null
  pushPlain(s.slice(cursor))
  return invalid?null:rows
}
const legacyPlainTextRow=row=>{
  if(typeof row!=='string'||!row.trim())return []
  const yaml=yamlRecordRows(row)
  if(yaml)return yaml
  const segments=splitPrivateLines(row)
  if(segments)return segments.map(seg=>seg.level==='L3'?{text:seg.text,level:'L3'}:{text:seg.text})
  const loose=looseEmbeddedRows(row,null)
  if(loose)return loose
  if(hasEmbeddedObjectLevel(row)&&/\{[^{}]*\}/.test(row))return [{text:row.trim(),level:'L3'}]
  return structuredTextLike(row)?[]:[{text:row.trim()}]
}
// 内嵌 JSON 对象段 + 段外正文：段外普通正文必须保留，不能
// 只取对象段把周围正文整条丢弃（[{"x":1}] 前后正文同理）。
const hasObjectSegment=value=>Array.isArray(value)
  ? value.some(hasObjectSegment)
  : !!value&&typeof value==='object'
const embeddedObjectRows=(text,expandValue,plainRow)=>{
  const s=str(text)
  const segments=extractEmbeddedJson(s).filter(sg=>hasObjectSegment(sg.value))
  if(!segments.length)return null
  const chunks=[];let cursor=0
  for(const sg of segments){chunks.push(s.slice(cursor,sg.start));cursor=sg.end}
  chunks.push(s.slice(cursor))
  const meaningful=chunk=>chunk.trim()&&!isJsonEdgeLabel(chunk.trim())
  if(!chunks.some(meaningful))return null
  const rows=[];cursor=0
  for(const sg of segments){
    const before=s.slice(cursor,sg.start)
    if(meaningful(before))rows.push(...plainRow(before.trim()))
    rows.push(...expandValue(sg.value))
    cursor=sg.end
  }
  const tail=s.slice(cursor)
  if(meaningful(tail))rows.push(...plainRow(tail.trim()))
  return rows
}
// 摘要/画像行展开：正文多行带 [私密] 行拆行分级；summary/
// currentState/title 字段带私密行而正文普通时，私密段单独
// 成条 L3（迁移只取正文，不拆就会丢私密段或整条降 L1）。
const expandLegacyTextRow=row=>{
  if(typeof row==='string'){
    if(!hasPrivateLineMarker(row))return null // 调用方走原解析路
    return splitPrivateLines(row).flatMap(seg=>{
      const embedded=embeddedObjectRows(seg.text,
        v=>(Array.isArray(v)?v:[v]).flatMap(r=>{
          const rows=r&&typeof r==='object'?expandLegacyTextRow(r):null
          return (rows||[r]).map(x=>x&&typeof x==='object'&&seg.level==='L3'?{...x,level:'L3'}:x)
        }),
        chunk=>[seg.level==='L3'?{text:chunk,level:'L3'}:{text:chunk}])
      if(embedded)return embedded
      const parsed=parseStructuredJsonText(seg.text)
      if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)){
        const rows=expandLegacyTextRow(parsed)
        return (rows||[parsed]).map(r=>seg.level==='L3'?{...r,level:'L3'}:r)
      }
      if(Array.isArray(parsed))return parsed.flatMap(r=>{
        const rows=r&&typeof r==='object'?expandLegacyTextRow(r):null
        return (rows||[r]).map(x=>x&&typeof x==='object'&&seg.level==='L3'?{...x,level:'L3'}:x)
      })
      if(structuredTextLike(seg.text))return [] // 真 JSON 碎片段不原文落库
      return [seg.level==='L3'?{text:seg.text,level:'L3'}:{text:seg.text}]
    })
  }
  if(!row||typeof row!=='object'||Array.isArray(row))return null
  const bodyField=[...BODY_FIELDS,'title'].find(f=>typeof row[f]==='string'&&row[f].trim()&&str(row[f])===firstBodyText(row))
  const body=bodyField?row[bodyField]:''
  const extraFields=['summary','currentState','current_state','title']
    .filter(f=>f!==bodyField&&typeof row[f]==='string'&&hasPrivateLineMarker(row[f]))
  const bodySegments=body?splitPrivateLines(body):null
  if(!bodySegments&&!extraFields.length)return null
  const meta={}
  for(const f of ['date','at','createdAt','created_at','updatedAt','updated_at','deletedAt','deleted_at','status','privacyLevel','privacy_level'])
    if(row[f]!==undefined)meta[f]=row[f]
  const baseLevel=levelOfLegacy(Object.fromEntries(Object.entries(row)
    .filter(([k])=>!extraFields.includes(k)&&k!==bodyField)))
  const out=[]
  if(bodySegments)for(const seg of bodySegments)
    out.push({...meta,text:seg.text,level:seg.level==='L3'?'L3':baseLevel})
  else if(body){
    const clean={...row};for(const f of extraFields)delete clean[f]
    out.push(clean)
  }
  for(const f of extraFields)for(const seg of splitPrivateLines(row[f])||[])
    if(seg.level==='L3'&&seg.text&&!body.includes(seg.text))
      out.push({...meta,text:seg.text,level:'L3'})
  return out
}
const stampRowLevel=r=>{
  if(!r||typeof r!=='object'||r.level)return r
  const lv=levelOfLegacy(r);return lv==='L1'?r:{...r,level:lv}
}
export function summariesFromLegacyMidTerm(value){
  if(typeof value==='string'){const yaml=yamlRecordRows(value);if(yaml)return yaml}
  if(typeof value==='string'&&hasPrivateLineMarker(value))return expandLegacyTextRow(value)
  if(typeof value==='string'){
    const embedded=embeddedObjectRows(value,
      v=>summariesFromLegacyMidTerm(Array.isArray(v)?v:[v]),legacyPlainTextRow)
    if(embedded)return embedded
  }
  const parsed=typeof value==='string'?parseStructuredJsonText(value):value
  if(parsed===undefined&&typeof value==='string')return legacyPlainTextRow(value)
  if(Array.isArray(parsed))return parsed.flatMap(row=>{
    if(Array.isArray(row))return summariesFromLegacyMidTerm(row)
    if(typeof row==='string'){const yaml=yamlRecordRows(row);if(yaml)return yaml}
    if(typeof row==='string'&&hasPrivateLineMarker(row))return expandLegacyTextRow(row)
    if(typeof row==='string'){
      const embedded=embeddedObjectRows(row,
        v=>summariesFromLegacyMidTerm(Array.isArray(v)?v:[v]),legacyPlainTextRow)
      if(embedded)return embedded
    }
    const r=typeof row==='string'?parseStructuredJsonText(row):row
    if(Array.isArray(r))return summariesFromLegacyMidTerm(r)
    if(r&&typeof r==='object')return expandLegacyTextRow(r)||[stampRowLevel(r)]
    return legacyPlainTextRow(row)
  })
  if(parsed?.days&&typeof parsed.days==='object'){
    const out=[]
    for(const [date,rawDay] of Object.entries(parsed.days)){
      if(typeof rawDay==='string'&&hasPrivateLineMarker(rawDay)){
        for(const r of expandLegacyTextRow(rawDay))out.push({date,...r});continue
      }
      const day=typeof rawDay==='string'?parseStructuredJsonText(rawDay):rawDay
      if(!day||typeof day!=='object')continue
      const dayLevel=levelOfLegacy(Object.fromEntries(Object.entries(day).filter(([k])=>!['detail','highlights','events'].includes(k))))
      const components=[day?.detail,...(Array.isArray(day?.highlights)?day.highlights:[])]
        .filter(x=>typeof x==='string'&&x.trim())
      if(components.some(c=>hasPrivateLineMarker(c))){
        for(const c of components){
          const segs=splitPrivateLines(c)
          if(segs)for(const seg of segs)out.push({date,text:seg.text,level:seg.level==='L3'?'L3':dayLevel})
          else out.push({date,text:c.trim(),level:dayLevel})
        }
      }else{
        const text=components.join('；')
        if(text)out.push({date,text,level:dayLevel})
      }
      for(const ev of Array.isArray(day?.events)?day.events:[]){
        if(typeof ev==='string'&&hasPrivateLineMarker(ev)){
          for(const r of expandLegacyTextRow(ev))out.push({date,...r});continue
        }
        if(!ev||typeof ev!=='object')continue
        const rows=expandLegacyTextRow(ev)
        if(rows){for(const r of rows)out.push({date,...r});continue}
        const evText=legacyText(ev);if(evText)out.push({date,text:evText,level:levelOfLegacy(ev)})
      }
    }
    return out
  }
  if(Array.isArray(parsed?.summaries))return summariesFromLegacyMidTerm(parsed.summaries)
  if(parsed&&typeof parsed==='object'&&firstBodyText(parsed))return expandLegacyTextRow(parsed)||[stampRowLevel(parsed)]
  return []
}
export function traitsFromLegacyProfile(value){
  if(typeof value==='string'){const yaml=yamlRecordRows(value);if(yaml)return yaml}
  if(typeof value==='string'&&hasPrivateLineMarker(value))return expandLegacyTextRow(value)
  if(typeof value==='string'){
    const embedded=embeddedObjectRows(value,
      v=>traitsFromLegacyProfile(Array.isArray(v)?v:[v]),legacyPlainTextRow)
    if(embedded)return embedded
  }
  const parsed=typeof value==='string'?parseStructuredJsonText(value):value
  if(parsed===undefined&&typeof value==='string')return legacyPlainTextRow(value)
  if(Array.isArray(parsed))return parsed.flatMap(row=>{
    if(Array.isArray(row))return traitsFromLegacyProfile(row)
    if(typeof row==='string'){const yaml=yamlRecordRows(row);if(yaml)return yaml}
    if(typeof row==='string'&&hasPrivateLineMarker(row))return expandLegacyTextRow(row)
    if(typeof row==='string'){
      const embedded=embeddedObjectRows(row,
        v=>traitsFromLegacyProfile(Array.isArray(v)?v:[v]),legacyPlainTextRow)
      if(embedded)return embedded
    }
    const r=typeof row==='string'?parseStructuredJsonText(row):row
    if(Array.isArray(r))return traitsFromLegacyProfile(r)
    if(r&&typeof r==='object')return expandLegacyTextRow(r)||[stampRowLevel(r)]
    return legacyPlainTextRow(row)
  })
  if(Array.isArray(parsed?.traits))return traitsFromLegacyProfile(parsed.traits)
  if(parsed&&typeof parsed==='object'&&firstBodyText(parsed))return expandLegacyTextRow(parsed)||[stampRowLevel(parsed)]
  if(parsed&&typeof parsed==='object'){
    // 240 真机：画像散键还有容器/键值形状（{items:[...]}、
    // {profile:{...}}、{喜好:'...',性格:[...]}），旧解析认不出
    // 就每启动报解析失败、原文保留不清。逐键抢救：容器递归、
    // 数组递归、字符串成「键：值」便条，元数据键跳过不造假行。
    const meta=new Set(['id','at','createdAt','created_at','updatedAt','updated_at',
      'date','status','version','person','assistantId','owner','source'])
    const containers=new Set(['items','rows','data','profile','portrait','notes','list','entries','records'])
    const out=[]
    for(const [key,entry] of Object.entries(parsed)){
      if(meta.has(key)||entry===null||entry===undefined||entry==='')continue
      if(Array.isArray(entry)){
        out.push(...traitsFromLegacyProfile(entry).map(r=>
          r&&typeof r==='object'&&r.text&&!containers.has(key)&&!String(r.text).startsWith(key+'：')
            ?{...r,text:key+'：'+r.text}:r))
        continue
      }
      if(typeof entry==='string'){
        const rows=traitsFromLegacyProfile(entry)
        if(rows.length)out.push(...rows.map(r=>r&&typeof r==='object'&&r.text&&!containers.has(key)?{...r,text:key+'：'+r.text}:r))
        continue
      }
      if(typeof entry==='object'){out.push(...traitsFromLegacyProfile(entry));continue}
      if(typeof entry==='number'||typeof entry==='boolean')
        out.push({text:key+'：'+String(entry)})
    }
    return out
  }
  return []
}
// ---------- 全量迁移映射（旧管线 → core 唯一源） ----------
// lifecycle: active→current, archived→archived, 旧 candidate→current（无审批）,
// rejected→指纹清单不复活, retracted/superseded→留链状态, 未完→未解决,
// 中期摘要→线索, 画像→便条(助手判断), 墓碑指纹并入, L3 不降级, 锚点/时间保留。
const timeMs=v=>{const t=typeof v==='number'?v:Date.parse(v||'');return Number.isFinite(t)&&t>0?t:undefined}
// 状态合并：时间优先（新状态不被旧秩覆盖），但终局墓碑优先——
// retracted/superseded 是「记错/已被取代」，旧副本再新也不复活。
const STATE_RANK={current:0,candidate:1,archived:2,superseded:3,retracted:4,trashed:5}
const TERMINAL_STATES=new Set(['retracted','superseded'])
export function pickRecordState(aState,aTime,bState,bTime){
  const a=aState||'current',b=bState||'current'
  if(a===b)return a
  const aTerm=TERMINAL_STATES.has(a),bTerm=TERMINAL_STATES.has(b)
  if(aTerm!==bTerm)return aTerm?a:b
  const at=Number(aTime)||0,bt=Number(bTime)||0
  if(at&&bt&&at!==bt)return at>bt?a:b
  if(at&&!bt)return a
  if(bt&&!at)return b
  return (STATE_RANK[a]??0)>=(STATE_RANK[b]??0)?a:b
}
// 墓碑去重合并：同 legacyId（或无 legacy 时同 fingerprint）并成
// 一条，fingerprints/norms/prints 全取并集不丢——旧实现同 legacyId
// 只留第一 fingerprint 与最长 norm，其余销毁标记合并即丢。
// 纯 prints/norm 墓碑：prints 并一条、每个 norm 各留一条不塌。
export function mergeTombstones(list){
  const byKey=new Map();const printsOnly=[]
  for(const t of canonicalTombstones(list)){
    const key=t.legacyId?'legacy:'+t.legacyId:t.fingerprint?'fp:'+t.fingerprint:''
    if(!key){printsOnly.push(t);continue}
    const old=byKey.get(key)
    if(!old){byKey.set(key,t);continue}
    const at=[old.at,t.at].filter(Boolean).sort().at(-1)
    const merged=shapeTombstone({...old,...t,...(at?{at}:{})},{
      legacyId:old.legacyId||t.legacyId||'',
      fingerprints:[...tombstoneFingerprints(old),...tombstoneFingerprints(t)],
      norms:[...tombstoneNorms(old),...tombstoneNorms(t)],
      prints:[...(old.prints||[]),...(t.prints||[])].slice(0,20000),
    })
    if(merged)byKey.set(key,merged)
  }
  const out=[...byKey.values()]
  if(printsOnly.length){
    const prints=[...new Set(printsOnly.flatMap(t=>Array.isArray(t.prints)?t.prints:[]))].slice(0,20000)
    const norms=[...new Set(printsOnly.flatMap(t=>tombstoneNorms(t)))].sort((x,y)=>y.length-x.length)
    const at=printsOnly.map(t=>t.at).filter(Boolean).sort().at(-1)||nowIso()
    out.push({...(prints.length?{prints}:{}),...(norms.length?{norm:norms[0]}:{}),at})
    for(const norm of norms.slice(1))out.push({norm,at})
  }
  return out
}
export const anchorOfLegacy=(e={})=>{
  const anchor=parseMaybeJson(e.anchor)
  if(anchor&&typeof anchor==='object')return anchor
  const srcRaw=parseMaybeJson(e.source)
  const src=srcRaw&&typeof srcRaw==='object'?srcRaw:{}
  const conversationId=e.conversationId||e.conversation_id||e.sourceConversationId||e.source_conversation_id||src.sessionId||src.session_id||src.conversationId||src.conversation_id||''
  const sourceIds=parseMaybeJson(e.sourceMessageIds||e.source_message_ids)
  const messageId=e.messageId||e.message_id||src.startMessageId||src.start_message_id||src.messageId||src.message_id||(Array.isArray(sourceIds)?sourceIds[0]:'')||''
  const at=e.occurredAt||e.occurred_at||src.occurredAt||src.occurred_at||e.createdAt||e.created_at||''
  const quote=src.coreQuote||src.core_quote||e.coreQuote||e.core_quote
  if(!conversationId&&!messageId&&!at)return null
  return {conversationId:String(conversationId||''),messageId:String(messageId||''),...(at?{at:String(at)}:{}),...(quote?{quote:String(quote).slice(0,300)}:{})}
}
const legacyText=e=>{
  const known=firstBodyText(e);if(known)return known
  if(!e||typeof e!=='object')return ''
  const meta=new Set(['id','level','privacyLevel','privacy_level','person','assistantId','createdAt','updatedAt','date','at','by','state','lifecycle','factState','tags','labels','type','kind','role','tool','query'])
  const candidates=Object.entries(e)
    .filter(([k,v])=>typeof v==='string'&&v.trim().length>=2&&!meta.has(k)
      &&!/^(?:unknown_?field)$/i.test(k))
    .sort((a,b)=>b[1].length-a[1].length)
  return candidates.length?str(candidates[0][1]):''
}
export function migrateLegacyToCore({entries=[],summaries=[],traits=[],events=[],relations=[],latentRecords=[],tombstones=[],destroyedIds=[],destroyedPrints=[],existing=null,at}={}){
  let s=existing?normalizeMemoryState(existing):blankMemoryState()
  const conflicts=[];const report={records:0,archived:0,candidate:0,superseded:0,retracted:0,rejected:0,unresolved:0,threads:0,notes:0,relations:0,tombstones:0,skippedDestroyed:0,skippedDuplicate:0,latent:0}
  // 墓碑先行：销毁过的永不因迁移复活
  const deadIds=new Set(destroyedIds.map(String))
  for(const row of canonicalTombstones(tombstones)){
    const legacyId=row.legacyId||row.id||row.memoryId
    if(legacyId)deadIds.add(String(legacyId))
    s.tombstones.push({...(row.fingerprint?{fingerprint:row.fingerprint}:{}),
      ...(row.fingerprints?.length?{fingerprints:row.fingerprints}:{}),
      ...(row.norm?{norm:row.norm}:{}),...(row.norms?.length?{norms:row.norms}:{}),
      ...(Array.isArray(row.prints)&&row.prints.length?{prints:row.prints.filter(x=>typeof x==='string')}:{}),
      ...(legacyId?{legacyId:String(legacyId)}:{}),at:row.at||row.destroyedAt||nowIso(at)})
    report.tombstones++
  }
  s.tombstones=mergeTombstones(s.tombstones)
  for(const id of deadIds)
    if(!s.tombstones.some(x=>x.legacyId===id)){s.tombstones.push({legacyId:id,at:nowIso(at)});report.tombstones++}
  if(Array.isArray(destroyedPrints)&&destroyedPrints.length){
    const prints=[...new Set(destroyedPrints.filter(x=>typeof x==='string'))].slice(0,20000)
    const old=s.tombstones.find(t=>Array.isArray(t.prints))
    if(old)old.prints=[...new Set([...old.prints,...prints])].slice(0,20000)
    else s.tombstones.push({prints,at:nowIso(at)})
  }
  // 已有 core 先按墓碑 scrub
  s=scrubDestroyed(s)
  const migCtx=tombstoneCtx(s)
  const byLegacy=new Map(s.records.filter(r=>r.legacyId).map(r=>[r.legacyId,r]))
  const byText=new Map()
  for(const r of s.records){const k=normText(r.text);if(!r.legacyId&&k&&!byText.has(k))byText.set(k,r)}
  const addRecord=(e,source)=>{
    const body=legacyText(e);if(!body)return null
    const sourceTime=timeMs(e.occurredAt||e.occurred_at||e.createdAt||e.created_at||e.at)
    const sourceAnchor=anchorOfLegacy(e)
    // 显式 ID 或明确时间/消息锚是事件身份；无任何身份的旧文本才允许按正文幂等。
    const legacyId=e.id?String(e.id):sourceTime||sourceAnchor?.messageId?'anon:'+JSON.stringify([sourceTime||0,sourceAnchor?.conversationId||'',sourceAnchor?.messageId||'',fingerprint(body)]):''
    if(legacyId&&deadIds.has(legacyId)){report.skippedDestroyed++;return null}
    if(isDestroyed(s,body,migCtx)){report.skippedDestroyed++;return null}
    const lifecycle=str(e.lifecycle||e.state||'active').toLowerCase()
    const factState=str(e.factState||e.fact_state||'').toLowerCase()
    const title0=str(e.title);const fullText=title0&&body!==title0&&!body.startsWith(title0)?title0+'：'+body:body
    if(lifecycle==='rejected'||factState==='rejected'){
      for(const fp of [fingerprint(body),fingerprint(fullText)])if(!s.rejected.includes(fp))s.rejected.push(fp)
      report.rejected++;return null
    }
    // rejected 不分来源：Latent/旧备份/文件导入一律不复活
    if(s.rejected.includes(fingerprint(body))||s.rejected.includes(fingerprint(fullText))){report.rejected++;return null}
    let recordState='current'
    if(factState==='retracted'||lifecycle==='retracted')recordState='retracted'
    else if(factState==='superseded'||lifecycle==='superseded')recordState='superseded'
    else if(lifecycle==='archived'||e.manualArchive||e.manual_archive)recordState='archived'
    else if(lifecycle==='trashed'||e.deletedAt||e.deleted_at)recordState='trashed'
    else if(isLegacyCandidate(lifecycle))recordState='candidate' // 仅迁移合并内部，终局归一为 current
    const level=levelOfLegacy(e)
    const existingRec=legacyId?byLegacy.get(legacyId):byText.get(normText(body))||byText.get(normText(fullText))
    if(existingRec){
      // 同文合并：等级只升不降，锚点补齐；状态时间优先、终局墓碑优先
      if(LEVEL_RANK[level]>LEVEL_RANK[existingRec.level||'L1'])existingRec.level=level
      // 旧建议不能覆盖已经成立/撤回/归档的内容与锚点。
      if(isLegacyCandidate(recordState)&&!isLegacyCandidate(existingRec.state)){report.skippedDuplicate++;return existingRec}
      if(!existingRec.anchor)existingRec.anchor=anchorOfLegacy(e)
      const incomingTime=timeMs(e.updatedAt||e.updated_at||e.occurredAt||e.occurred_at||e.createdAt||e.created_at)
      const replacesCandidate=isLegacyCandidate(existingRec.state)&&!isLegacyCandidate(recordState)
      existingRec.state=replacesCandidate?recordState:pickRecordState(existingRec.state,existingRec.updatedAtMs||existingRec.createdAtMs,recordState,incomingTime)
      if(replacesCandidate||incomingTime&&(incomingTime>(existingRec.updatedAtMs||0))){
        existingRec.updatedAtMs=incomingTime||existingRec.updatedAtMs
        const csRaw=parseMaybeJson(e.currentState??e.current_state);const cs=str(csRaw?.summary||csRaw||'');if(cs)existingRec.currentState=stripPrivateMarkersInText(cs)
        if(str(e.summary))existingRec.summary=stripPrivateMarkersInText(str(e.summary))
        existingRec.text=stripPrivateMarkersInText(fullText).slice(0,8000)
        if(sourceAnchor)existingRec.anchor=sourceAnchor
      }
      if((existingRec.text!==body&&existingRec.text!==fullText)||(existingRec.by&&existingRec.by!==source))conflicts.push({text:body,kept:existingRec.id,dropped:source})
      report.skippedDuplicate++;return existingRec
    }
    const created=timeMs(e.occurredAt||e.occurred_at||e.createdAt||e.created_at||e.at)||at||Date.now()
    const title=title0;const text=fullText
    const csRaw=parseMaybeJson(e.currentState??e.current_state)
    const historyRaw=parseMaybeJson(e.history)
    const r=appendRecordRaw(s,{text,currentState:str(csRaw?.summary||csRaw||''),summary:str(e.summary||''),level,
      anchor:anchorOfLegacy(e),by:str(e.by||e.createdBy||e.created_by||source),at:created,legacyId:legacyId||undefined,recordState,
      hits:Number(e.wakeCount||e.wake_count||e.recallCount||e.recall_count||e.hits)||0,
      chain:Array.isArray(historyRaw)?historyRaw.slice(-20).map(h=>({id:String(h.id||''),text:str(h.state?.summary||h.text||''),reason:str(h.reason||''),at:h.changedAt||h.changed_at||h.at||''})).filter(h=>h.text):[],
      supersededBy:e.nextFactId||e.next_fact_id||e.supersededBy||undefined},migCtx)
    s=r.state
    if(!r.record){if(r.rejected==='destroyed')report.skippedDestroyed++;return null}
    if(e.updatedAt||e.updated_at)r.record.updatedAtMs=timeMs(e.updatedAt||e.updated_at)||r.record.updatedAtMs
    if(!legacyId)byText.set(normText(r.record.text),r.record);else byLegacy.set(legacyId,r.record)
    if(r.record.legacyId)migCtx.legacyIndex.set(r.record.legacyId,r.record)
    if(r.record.state==='current')migCtx.recentText.set(r.record.text,r.record)
    report.records++;if(recordState==='archived')report.archived++;if(recordState==='candidate')report.candidate++
    if(recordState==='superseded')report.superseded++;if(recordState==='retracted')report.retracted++
    // 未完线头 → 未解决清单（记录本身保留）
    const work=str(e.ledgerWorkState||e.ledger_work_state||e.workState||e.work_state||'')
    const lifeOpen=e.life?.v===1&&!e.life.endedAt
    if((work==='open'||lifeOpen)&&recordState==='current'){
      const u=unresolvedOpRaw(s,{action:'add',text:(title||body).slice(0,300),by:source,at:created,level});s=u.state;if(!u.deduped)report.unresolved++
    }
    return r.record
  }
  for(const e of entries||[])addRecord(e,'entry')
  for(const l of latentRecords||[]){const before=report.records;addRecord(l,'latent');if(report.records>before)report.latent++}
  for(const ev of events||[]){
    const body=legacyText(ev);if(!body)continue
    if(ev.closed||ev.status==='closed'||ev.status==='done')addRecord(ev,'event-closed')
    else if(!isDestroyed(s,body,migCtx)&&!s.rejected.includes(fingerprint(body))){const u=unresolvedOpRaw(s,{action:'add',text:body.slice(0,300),by:'event',at:timeMs(ev.createdAt||ev.created_at||ev.at)||at,level:levelOfLegacy(ev)});s=u.state;if(!u.deduped)report.unresolved++}
  }
  for(const sm of (summaries||[]).flatMap(x=>expandLegacyTextRow(x)||[x])){
    const body=stripPrivateMarkersInText(legacyText(sm));if(!body)continue
    if(isDestroyed(s,body,migCtx)||s.rejected.includes(fingerprint(body)))continue
    const label=sm.date?`[历史摘要 ${sm.date}] `:'[历史摘要] '
    const level=levelOfLegacy(sm)
    const dupThread=s.threads.find(t=>t.text===label+body)
    if(dupThread){if(LEVEL_RANK[level]>LEVEL_RANK[dupThread.level||'L1'])dupThread.level=level;continue}
    const r=threadCloseRaw(s,{text:(label+body).slice(0,4000),at:timeMs(sm.at||sm.date)||at,level});s=r.state;report.threads++
  }
  // 记忆关系 → 线索（保两端 id/类型/等级，不静默丢表）
  for(const rel of relations||[]){
    if(!rel||typeof rel!=='object')continue
    const from=str(rel.fromId||rel.from_id||rel.sourceId||rel.source_id||rel.from||rel.memoryId||rel.memory_id)
    const to=str(rel.toId||rel.to_id||rel.targetId||rel.target_id||rel.to||rel.relatedId||rel.related_id)
    const kind=str(rel.type||rel.kind||rel.relation||rel.label||'关联')
    const body=str(['text','content','memory','note','body','fact','statement','detail','description','excerpt','snippet','quote','value','summary'].map(f=>rel[f]).find(v=>typeof v==='string'&&v.trim()))||(from||to?`[记忆关系] ${from||'?'} —${kind}→ ${to||'?'}`:'')
    if(!body||isDestroyed(s,body)||s.rejected.includes(fingerprint(body)))continue
    if(s.threads.some(t=>t.text===body))continue
    const r=threadCloseRaw(s,{text:body.slice(0,1000),at:timeMs(rel.createdAt||rel.created_at||rel.at)||at,level:levelOfLegacy(rel)});s=r.state;report.relations++;report.threads++
  }
  const traitCandidates=[]
  for(const t of (traits||[]).flatMap(x=>expandLegacyTextRow(x)||[x])){
    const body=stripPrivateMarkersInText(legacyText(t));if(!body)continue
    traitCandidates.push(body)
    const noteText='[画像候选·请判断] '+body
    if(t.deletedAt||t.deleted_at||t.status==='rejected'){
      for(const fp of [fingerprint(body),fingerprint(noteText)])if(!s.rejected.includes(fp))s.rejected.push(fp)
      report.rejected++;continue
    }
    if(isDestroyed(s,body,migCtx)||s.rejected.includes(fingerprint(body))||s.rejected.includes(fingerprint(noteText)))continue
    const level=levelOfLegacy(t)
    const dupNote=s.notes.find(n=>n.text===noteText)
    if(dupNote){if(LEVEL_RANK[level]>LEVEL_RANK[dupNote.level||'L1'])dupNote.level=level;continue}
    const r=addNoteRaw(s,{text:noteText,at:timeMs(t.updatedAt||t.updated_at||t.createdAt||t.created_at)||at,level});s=r.state;report.notes++
  }
  // 终局 scrub：本轮新登记的 rejected/墓碑把已有副本一并清掉
  s=enforceCoreCaps(scrubDestroyed(s))
  s.migratedAt=nowIso(at);s.migrationReport={...report,conflicts:conflicts.length,at:s.migratedAt}
  return{state:s,conflicts,traitCandidates,report}
}
// 墓碑 scrub：记录/便条/未解决/线索/链里含销毁原文的一律清
export function scrubDestroyed(state){
  const s=normalizeMemoryState(state)
  const norms=s.tombstones.flatMap(t=>tombstoneNorms(t))
  const fps=new Set(s.tombstones.flatMap(t=>tombstoneFingerprints(t)))
  const legacyIds=new Set(s.tombstones.map(t=>t.legacyId).filter(Boolean))
  const prints=tombstonePrints(s)
  const rejected=new Set(s.rejected)
  // 墓碑（指纹/norm/prints 改述）+ rejected 指纹一律 scrub：
  // 合并/迁移/落盘都走这里，被拒与已销毁不经任何一路复活。
  const hit=text=>{if(!str(text))return false;const n=normText(text);return fps.has(fingerprint(text))||rejected.has(fingerprint(text))||norms.some(x=>x&&n.includes(x))||textMatchesDestroyedPrints(text,prints)}
  s.records=s.records.filter(r=>!legacyIds.has(r.id)&&!legacyIds.has(r.legacyId)&&!hit(r.text))
  for(const r of s.records){r.chain=(r.chain||[]).filter(c=>!hit(c.text));if(hit(r.currentState))r.currentState='';if(hit(r.summary))r.summary=r.text.slice(0,80)}
  s.notes=s.notes.filter(n=>!hit(n.text)&&!hit(n.reply||''))
  s.unresolved=s.unresolved.filter(u=>!hit(u.text))
  s.threads=s.threads.filter(t=>!hit(t.text))
  const alive=new Set(s.records.map(r=>r.id))
  for(const id of Object.keys(s.surfaced))if(!alive.has(id))delete s.surfaced[id]
  return s
}
// 当前记录过多改为归档（可历史检索），不按条数永久删除任何记忆、便条、未解决或线索。
// 真实存储配额不足由唯一保存入口拒绝，旧库/旧备份保持不动；只有可重建冷却账限量。
export const CORE_CAPS={current:4000,surfaced:2000}
export function enforceCoreCaps(state){
  const s=normalizeMemoryState(state)
  const current=s.records.filter(r=>r.state==='current')
  if(current.length>CORE_CAPS.current){
    const sorted=[...current].sort((a,b)=>(LEVEL_RANK[a.level||'L1']-LEVEL_RANK[b.level||'L1'])||((a.createdAtMs||0)-(b.createdAtMs||0)))
    for(const r of sorted.slice(0,current.length-CORE_CAPS.current))r.state='archived'
  }
  const surfaced=Object.entries(s.surfaced).sort((a,b)=>b[1]-a[1]).slice(0,CORE_CAPS.surfaced)
  s.surfaced=Object.fromEntries(surfaced)
  return s
}
// 两份 core 合并（备份恢复/云快照/跨模式）：并集+墓碑优先+L3不降级+终局状态优先
export function mergeCoreStates(a,b){
  const left=normalizeMemoryState(a,{preserveLegacyCandidates:true}),right=normalizeMemoryState(b,{preserveLegacyCandidates:true})
  let s={...blankMemoryState(),
    tombstones:mergeTombstones([...left.tombstones,...right.tombstones]),
    rejected:[...new Set([...left.rejected,...right.rejected])],
    migratedAt:right.migratedAt||left.migratedAt,migrationReport:right.migrationReport||left.migrationReport}
  // 记录身份由存储 ID / 旧来源 ID 决定，正文相同不是同一事件。
  // 同 legacyId 导出的两份仍合并，任一 ID 交叉重合归到同一槽；
  // 合并后旧 ID 的引用/冷却移到保留 ID，不留下孤儿链。
  const slots=new Map(),idSlots=new Map(),legacySlots=new Map(),aliases=new Map()
  const combine=(old,r)=>{
    // Explicit status/content always beats a still-unreviewed old suggestion,
    // even if that suggestion was exported more recently.
    if(isLegacyCandidate(old.state)!==isLegacyCandidate(r.state)){
      const winner=isLegacyCandidate(old.state)?r:old
      return {...winner,id:old.id,legacyId:old.legacyId||r.legacyId,level:LEVEL_RANK[r.level||'L1']>LEVEL_RANK[old.level||'L1']?r.level:old.level}
    }
    const oldTime=old.updatedAtMs||old.createdAtMs||0,rTime=r.updatedAtMs||r.createdAtMs||0
    const newer=rTime>=oldTime?r:old
    const merged={...old,...newer,id:old.id}
    merged.legacyId=old.legacyId||r.legacyId
    if(!merged.legacyId)delete merged.legacyId
    merged.level=LEVEL_RANK[r.level||'L1']>LEVEL_RANK[old.level||'L1']?r.level:old.level
    // 状态时间优先、终局墓碑优先；状态专属字段跟随状态胜者。
    merged.state=pickRecordState(old.state,oldTime,r.state,rTime)
    const statusRow=old.state!==r.state?(merged.state===old.state?old:r):newer
    for(const field of ['trashedAt','preTrashState','supersededBy','retractedAt','retractReason']){
      if(statusRow[field]!==undefined)merged[field]=statusRow[field];else delete merged[field]
    }
    const detachedAt=Math.max(Number(old.anchorDetachedAtMs)||0,Number(r.anchorDetachedAtMs)||0)
    if(detachedAt){
      // 没有新一轮明确挂上的锚点，就不要恢复早期备份的源引用/引语。
      const anchored=[old,r].filter(x=>x.anchor&&(Number(x.anchorSetAtMs)||Number(x.createdAtMs)||0)>detachedAt)
        .sort((a,b)=>(Number(b.anchorSetAtMs)||Number(b.createdAtMs)||0)-(Number(a.anchorSetAtMs)||Number(a.createdAtMs)||0))[0]
      clearRowSource(merged)
      merged.anchorDetachedAtMs=detachedAt
      if(anchored){merged.anchor=anchored.anchor;merged.anchorSetAtMs=Number(anchored.anchorSetAtMs)||Number(anchored.createdAtMs)||0}
      else delete merged.anchorSetAtMs
    }else merged.anchor=newer.anchor||old.anchor||r.anchor
    merged.hits=Math.max(old.hits||0,r.hits||0)
    merged.createdAtMs=Math.min(old.createdAtMs||Infinity,r.createdAtMs||Infinity)
    if(!Number.isFinite(merged.createdAtMs))delete merged.createdAtMs
    merged.createdAt=old.createdAtMs<=r.createdAtMs?old.createdAt:r.createdAt
    merged.updatedAtMs=Math.max(oldTime,rTime)||undefined
    merged.chain=[...(old.chain||[]),...(r.chain||[])].filter((c,i,arr)=>arr.findIndex(x=>x.id===c.id&&x.text===c.text&&x.at===c.at)===i).slice(-20)
    return merged
  }
  const resolveSlot=key=>{while(aliases.has(key))key=aliases.get(key);return key}
  for(const r of [...left.records,...right.records]){
    const byId=idSlots.get(r.id),byLegacy=r.legacyId?legacySlots.get(r.legacyId):undefined
    const key=byId!==undefined?resolveSlot(byId):byLegacy!==undefined?resolveSlot(byLegacy):r.id
    if(!slots.has(key))slots.set(key,{...r})
    else slots.set(key,combine(slots.get(key),r))
    if(byLegacy&&resolveSlot(byLegacy)!==key){
      const other=resolveSlot(byLegacy)
      if(slots.has(other)){
        slots.set(key,combine(slots.get(key),slots.get(other)))
        slots.delete(other);aliases.set(other,key)
      }
    }
    idSlots.set(r.id,key);if(r.legacyId)legacySlots.set(r.legacyId,key)
  }
  const canonicalId=id=>idSlots.has(id)?resolveSlot(idSlots.get(id)):id
  s.records=[...slots.values()].map(r=>{
    if(r.supersededBy)r.supersededBy=canonicalId(r.supersededBy)
    return r
  })
  const unresolved=new Map()
  for(const u of [...left.unresolved,...right.unresolved]){
    const key=u.id;const old=unresolved.get(key)
    if(!old){unresolved.set(key,{...u});continue}
    const oldTime=timeMs(old.closedAt||old.createdAt)||0,uTime=timeMs(u.closedAt||u.createdAt)||0
    const winner=uTime>oldTime?u:uTime<oldTime?old:(u.status==='closed'&&old.status!=='closed'?u:old)
    unresolved.set(key,{...winner,level:LEVEL_RANK[u.level||'L1']>LEVEL_RANK[old.level||'L1']?u.level:old.level})
  }
  s.unresolved=[...unresolved.values()]
  const notes=new Map()
  for(const n of [...left.notes,...right.notes]){
    const old=notes.get(n.id)
    if(!old){notes.set(n.id,{...n});continue}
    const oldTime=timeMs(old.repliedAt||old.at)||0,nTime=timeMs(n.repliedAt||n.at)||0
    const winner=nTime>oldTime?n:nTime<oldTime?old:(n.status==='replied'&&old.status!=='replied'?n:old)
    notes.set(n.id,{...winner,level:LEVEL_RANK[n.level||'L1']>LEVEL_RANK[old.level||'L1']?n.level:old.level})
  }
  s.notes=[...notes.values()]
  const threads=new Map()
  for(const t of [...left.threads,...right.threads]){
    const old=threads.get(t.id)
    if(!old||LEVEL_RANK[t.level||'L1']>LEVEL_RANK[old.level||'L1'])threads.set(t.id,{...t,level:old&&LEVEL_RANK[old.level||'L1']>LEVEL_RANK[t.level||'L1']?old.level:t.level})
  }
  s.threads=[...threads.values()].sort((x,y)=>String(x.at).localeCompare(String(y.at)))
  s.surfaced={}
  for(const [id,at] of [...Object.entries(left.surfaced),...Object.entries(right.surfaced)]){const key=canonicalId(id);s.surfaced[key]=Math.max(s.surfaced[key]||0,at||0)}
  return enforceCoreCaps(scrubDestroyed(s))
}
export function mergeIdentityCards(existing,incoming){
  const a=normalizeIdentityCard(existing),b=normalizeIdentityCard(incoming);const conflicts=[]
  // 时间优先：history 里该字段最近一次变更所在的一侧胜（包括改空/禁用），
  // 旧值不再因「已有值」压过新纠正；两侧都无 history 才保留 existing 并报冲突。
  const lastChange=(card,f)=>[...card.history].reverse().find(h=>h.field===f)
  for(const f of IDENTITY_FIELDS){
    if(a.fields[f]===b.fields[f])continue
    const ha=lastChange(a,f),hb=lastChange(b,f)
    const ta=ha?timeMs(ha.at)||0:0,tb=hb?timeMs(hb.at)||0:0
    if(hb&&(!ha||tb>ta)){a.fields[f]=b.fields[f];continue}
    if(ha&&(!hb||ta>tb))continue
    if(!a.fields[f]&&b.fields[f]){a.fields[f]=b.fields[f];continue}
    if(a.fields[f]&&b.fields[f])conflicts.push({field:f,kept:a.fields[f],others:[b.fields[f]]})
  }
  a.bannedCallNames=[...new Set([...a.bannedCallNames,...b.bannedCallNames])].slice(0,20)
  if(a.bannedCallNames.includes(a.fields.callName))a.fields.callName=''
  const seen=new Set(a.history.map(h=>JSON.stringify(h)))
  a.history=[...a.history,...b.history.filter(h=>!seen.has(JSON.stringify(h)))]
    .sort((x,y)=>(timeMs(x.at)||0)-(timeMs(y.at)||0)).slice(-100)
  const proposals=new Map(a.proposals.map(p=>[p.id,p]))
  for(const p of b.proposals){
    const old=proposals.get(p.id)
    if(!old||(old.status==='pending'&&p.status!=='pending'))proposals.set(p.id,p)
  }
  a.proposals=[...proposals.values()].slice(-20)
  const conflictSeen=new Set()
  a.migrationConflicts=[...(a.migrationConflicts||[]),...(b.migrationConflicts||[]),...conflicts]
    .filter(c=>{const k=JSON.stringify(c);if(conflictSeen.has(k))return false;conflictSeen.add(k);return true}).slice(-20)
  return{card:a,conflicts}
}
// 历史原文召回抑制（改读 core）：撤回/销毁锚点消息不进历史，取代只在明确回顾时放行。
// 销毁抑制套全墓碑（指纹+norm+prints 滑窗）：改写版原文只要与已销毁
// 事实共享 ≥8 字片段（或短事实整段）就不进上下文/夜梦，不只认原文。
export function isDestroyedText(state,text){
  const s=normalizeMemoryState(state)
  return !!str(text)&&isDestroyed(s,str(text))
}
export function createCoreHistoryFilter(state,{historyQuery=false,excludeL3Anchors=false}={}){
  const s=normalizeMemoryState(state)
  const ctx=tombstoneCtx(s)
  const retractedIds=new Set(),supersededIds=new Set()
  for(const r of s.records){
    const mid=r.anchor?.messageId;if(!mid)continue
    if(r.state==='retracted'||r.state==='trashed'||excludeL3Anchors&&r.level==='L3')retractedIds.add(String(mid))
    if(r.state==='superseded')supersededIds.add(String(mid))
  }
  return message=>{
    if(!message)return true
    const id=String(message.id||'')
    if(id&&retractedIds.has(id))return false
    if(id&&!historyQuery&&supersededIds.has(id))return false
    const content=str(message.content||message.text)
    if(content&&isDestroyed(s,content,ctx))return false
    return true
  }
}
export function coreHistoryAllowed(state,message,opts={}){
  return createCoreHistoryFilter(state,opts)(message)
}
export const coreHistoryEpoch=state=>{
  const s=normalizeMemoryState(state)
  return fingerprint(JSON.stringify([s.records.filter(r=>r.level==='L3'||['retracted','superseded','trashed'].includes(r.state)).map(r=>[r.id,r.state,r.level,r.anchor?.messageId]),s.tombstones]))
}
// Latent harvest 结果解析：工具返回可能是 JSON 文本/结构化，尽量保 L3/锚点/时间。
// 纯文本行没有等级字段：靠 harvest 来源标记（后端把「私密 亲密」查询的
// 结果标 _qijianHarvest.level='L3'）继承等级，绝不默认 L1 漏进群聊。
// 空文本/空结果解析出 0 条，调用方必须据此拒绝删连接（见 MemoryPanel）。
// MCP 文本块是整块 blob（{type:'text',text:'- 甲\n- 乙'}）：必须拆行，
// 整块当一条会把多条糊成一条、等级也只剩来源标记；文本里嵌 JSON
// （整块或逐行 NDJSON）必须解析，里面带的 level=L3 不解析就降级
// 成 L1 原文进群聊。噪声行（No memories found/标题/空结果提示）
// 不是记忆，算进去会绕过 0 条守卫假装导入成功。
// 完整性字段语义模式（单源）：键名先 camelCase→snake_case 归一，
// 再按语义 token 分类——partialResults/resultsTruncated/
// hasAdditionalPages/pageTotal/isCompleteExport/statusCode 这类
// 同义命名不靠逐个枚举追赶。assess 判定、噪声键值行、嵌入 JSON
// 段接受面共用同一分类，口径不双份。
const completenessKeyKind=key=>{
  const k=normalizeKeyName(key)
  if(/(^|_)(status_code|http_status_code|http_status|http_code|response_code|error_code)(_|$)/.test(k)||k==='code')
    return k.includes('error_code')?'errorCode':'statusCode'
  if(/(^|_)(total_pages?|page_total|pages_total|page_count|pages_count|num_pages|number_of_pages|total_page_count|last_page|final_page)(_|$)/.test(k)||k==='pages')return 'totalPages'
  if(/(^|_)(page_index|page_idx)(_|$)/.test(k))return 'pageIndex'
  if(/^(page|page_number|page_num|page_no|current_page|current_page_number|current_page_num|page_current|pagination_page)$/.test(k))return 'page'
  if(/^(has|have)_(more|next|additional|further|remaining|subsequent)(_|$)/.test(k)
    ||/^(more|additional|further|next)_(available|pages?|results?|records?|memories|entries|items|data)$/.test(k)
    ||/^(next|additional|further|more)_(page|pages|results?|records?|data)_(available|exist|exists|remaining)$/.test(k)
    ||/^(more|additional)_(results?|records?|pages?|data)_(exist|exists|available)$/.test(k)
    ||k==='has_more'||k==='more_available'||k==='more')return 'hasMore'
  if(/(^|_)(next|continuation|after|end)_(cursor|page|token)(_|$)/.test(k)
    ||/^(cursor|continuation|page_token|next_token|page_cursor|pagination_cursor|cursor_next|cursor_after)$/.test(k))return 'cursor'
  // partial/incomplete/truncated token 任意位置：partial_results、
  // results_truncated、export_incomplete、truncated_count 同权
  if(/(^|_)(partial|partially|incomplete|truncated|truncation|unfinished|not_complete|not_completed)(_|$)/.test(k))return 'truncation'
  if(/(^|_)completion_(rate|ratio|percent|percentage|fraction)$/.test(k)||k==='completion')return 'completionRate'
  // complete/completed token（is_complete_export/export_complete）；
  // completed_at 这类时间戳不是完整性字段，排除 _at/_time/_date
  if(/(^|_)(complete|completed)(_|$)/.test(k)&&!/(^|_)(at|time|date|timestamp)$/.test(k))return 'complete'
  if(/^(full|full_export|is_full|fully_exported|is_fully_exported|all_included|everything_included)$/.test(k)
    ||/^(all|everything)_(exported|retrieved|loaded|included|returned|shown)$/.test(k)
    ||/^(is_)?exhaustive$/.test(k)
    ||/(^|_)fully(_|$)/.test(k))return 'complete'
  if(/^(has|is)_(error|errors|failure|failed)$/.test(k))return 'hasError'
  if(/(^|_)(error|errors|warning|warnings|failure|failures|exception|exceptions)(_|$)/.test(k))return 'error'
  if(/(^|_)(success|succeeded|successful)(_|$)/.test(k)&&!/(^|_)(at|time|date|rate|count)$/.test(k))return 'success'
  if(k==='ok'||k==='is_ok')return 'success'
  if(/^(total|grand_total|overall_total)$/.test(k)
    ||/^total_(count|records?|items?|memories|results?|entries|facts?|rows?|data|available|found|matched|existing|stored|in_store)$/.test(k)
    ||/^(records?|items?|results?|memories|entries|facts?|available|overall|grand|store|database|collection)_total$/.test(k))return 'total'
  if(/(^|_)(omitted|remaining|skipped|excluded|missing|hidden|filtered|dropped|withheld|unreturned|suppressed|overflow|not_included|not_returned|not_shown|unshown|unseen|unfetched|unretrieved|leftover|pending|unprocessed|not_processed|not_loaded|unloaded|inaccessible|redacted|unavailable|not_available)(_|$)/.test(k)
    ||/^(additional|more)_(count|total)$/.test(k))return 'omitted'
  if(/^(count|result_count|record_count|memory_count|item_count|entry_count|num_returned|number_returned|batch_count|returned|shown)$/.test(k)
    ||/(^|_)(returned|shown|displayed|visible|fetched|retrieved|loaded)_(count|records?|items?|memories|results?|entries)$/.test(k)
    ||/^(results?|records?|memories|items?|entries)_(returned|shown|displayed|fetched|retrieved|loaded)$/.test(k))return 'count'
  if(/^(status|state|export_status|result_status|response_status)$/.test(k))return 'status'
  return null
}
// 文本键值行单源解析：markdown 粗体/斜体/代码标记包住键、冒号或值
// （**has_more:** true / **has_more**: true / `has_more`: **true**）
// 与裸键值同口径。assess 反证扫描与 harvest 噪声判定共用，
// 不因排版绕过。description/title/summary 是元数据文本面：
// 其值里嵌的键值反证（description: has_more=true）同样算反证，
// 但不作完整证明（证明力只限信封层）。
const TEXT_META_KEYS=new Set(['description','desc','title','summary','note','描述','标题','摘要','说明'])
const parseTextKeyValue=line=>{
  const t=str(line).replace(/^[-•*]\s+/,'').trim()
  const m=t.match(/^(?:\*\*|__|\*|_|`)?\s*"?([A-Za-z][A-Za-z0-9_ -]*?|描述|标题|摘要|说明)"?\s*(?:\*\*|__|\*|_|`)?\s*[:：=]\s*(?:\*\*|__|\*|_|`)?\s*(.+?)\s*(?:\*\*|__|\*|_|`)?$/)
  if(!m)return null
  let v=m[2].replace(/[,，]$/,'').trim()
  if(/^".*"$/.test(v)||/^'.*'$/.test(v))v=v.slice(1,-1)
  else if(/^(true|false|null)$/i.test(v))v=v.toLowerCase()==='null'?null:v.toLowerCase()==='true'
  else if(/^-?\d+(\.\d+)?$/.test(v))v=Number(v)
  return{key:m[1].trim(),value:v,rawValue:m[2].trim()}
}
const textHasCounterSignal=(text,depth=0)=>{
  const t=str(text);if(!t||depth>3)return false
  for(const line of t.split(/\n+/)){
    const kv=parseTextKeyValue(line)
    if(kv){
      const kind=completenessKeyKind(kv.key)
      // 完整性键值行本身即元数据面；值是反证形态才算反证信号，
      // complete:true 这类证明形态不把 description 行变噪声外
      // 的反证（噪声判定另按完整性键处理）。
      if(kind&&kind!=='complete'&&kind!=='success')return true
      if(TEXT_META_KEYS.has(normalizeKeyName(kv.key))&&textHasCounterSignal(String(kv.rawValue),depth+1))return true
    }
  }
  return /partial|incomplete|truncat|部分结果|结果不完整|未取完|还有更多|more (results?|pages?|records?) (available|remain)|additional (results?|pages?|records?)/i.test(t)
    ||/^(error|failed|failure|exception|warning)\b\s*[:：-]/im.test(t)
}

const LATENT_NOISE=[
  // 空结果变体：no/nothing/empty/zero + 尾巴（for this query 等）全认，
  // 噪声绕过 0 条守卫会假装导入成功、误删连接。
  /^no (relevant |matching |more |further |additional )?(memories|memory|results?|records?|facts?|matches|data|entries|items)( were| was)?( found| matched| available| returned| to (show|display))?( for\b.*)?[。.!]?$/i,
  /^nothing (found|relevant|returned|matched|to (show|display)|here|available)\.?$/i,
  /^(search|query|retrieval).{0,24}(no (results?|matches|memories)|returned nothing|found nothing|returned 0|0 results?)/i,
  /^(found|returned|retrieved|showing|displaying)?\s*(0|zero)\s+(memories|memory|results?|records?|facts?|matches|entries|items)\b/i,
  /^(found|returned|retrieved)\s+\d+\s+(memories|memory|results?|records?|facts?|matches)\b/i,
  /^found nothing[。.!]?$/i,
  /^(the )?(memory|memories|store|database|list|results?|records?)( store)? (is |are )?empty[。.!]?$/i,
  /^empty[。.!]?$/i,
  /^(没有|未|无|暂无|尚无|找不到|查无|搜不到|当前没有|还没有|尚未有).{0,16}(记忆|结果|记录|内容|相关|数据)/,
  /^(暂无|无|尚无)(任何|相关)?(记忆|结果|记录|内容|数据)[。！.]?$/,
  /^记忆(库)?(为空|是空的|暂无)[。！.]?$/,
  /^(检索|搜索|查询)?结果(为空|无|没有)[。！.]?$/,
  /^(搜索|检索|查询)无(结果|匹配|记忆|记录)[。！.]?$/,
  /^无(匹配|相关)(的)?(结果|记忆|记录)[。！.]?$/,
  /^(共|总计|合计|找到|检索到|搜到|返回)\s*\d+\s*条(记忆|记录|结果)?[。！.:：]?$/,
  /^0\s*条(记忆|记录|结果)?[。！.]?$/,
  /^(total|count|returned|results?|memories|records?|total[_ ]?(count|memories|records?|results?)|results? count|memories count)\s*[:：=]\s*\d+\s*(条|memories|records?|results?)?[。.]?$/i,
  /^(total|count)\s+\d+\s*(条|memories|records?|results?)?[。.]?$/i,
  /^(memories|memory|results?|records?|facts?|search results?|recent memories|session start|unresolved|notes?|threads?|output|response)\s*(\(\d+\)|（\d+\s*条?）)?\s*[:：]?$/i,
  /^(记忆|记忆列表|搜索结果|检索结果|最近(的)?记忆|未解决(清单|事项)?|便条|线索|会话线索|相关记忆|结果|输出|如下|记忆如下|结果如下|以下是.{0,8}记忆)\s*(\(\d+\)|（\d+\s*条?）)?\s*[:：]?$/,
  /^(showing|displaying|only showing|showing only)\s+(first\s+)?\d+(\s*[-–—~]\s*\d+)?\s*(of|\/|-|results?|memories|records?)/i,
  /^(results?|memories|records?)\s+\d+\s*(to|[-–—])\s*\d+\s+of\s+\d+/i,
  /^显示\s*(前\s*)?\d+\s*(条|\/|of|共|，|-)/,
  /^(仅|只)显示(前\s*)?\d+\s*条/,
  /^显示第\s*\d+\s*[-–—~]\s*\d+\s*条/,
  /^\[?(truncated|已截断|内容截断|结果截断|结果不完整|部分结果)\]?[。.!]?$/i,
  /^(注意|警告|提示)\s*[:：].{0,20}(不完整|截断|部分)/,
  /^结果(可能)?不完整[。！.]?$/,
  /^部分结果(如下)?\s*[:：]?$/,
  /^第\s*\d+\s*页\s*([/／共]|，共|,\s*共)/,
  /^(page|页码)\s*\d+\s*(\/|of|共)\s*\d+/i,
  // 状态键值行（蛇形/驼峰同权）：完整性元数据不是记忆正文
  /^(has[_ ]?(more|next)|hasMore|hasNext(Page)?|more[_ ]?available|next[_ ]?(cursor|page|token)|nextCursor|nextPage(Token)?|continuation(_token|Token)?|total[_ ]?(count|pages|records?|items?|memories|results?)|totalCount|totalPages|page[_ ]?count|pageCount|omitted(_count|Count)?|remaining(_count|Count)?|skipped(_count|Count)?|excluded(_count|Count)?|missing(_count|Count)?|hidden(_count|Count)?|filtered(_count|Count)?|complete|completed|is[_ ]?(complete|completed|truncated|partial)|isComplete|isTruncated|isPartial|incomplete|truncated|partial|success|ok|count|returned(_count|Count)?|current[_ ]?page|currentPage|page[_ ]?number|pageNumber)\s*[:：=]/i,
  /^(error|failed|failure|exception|warning)\b\s*[:：-]/i,
  /^failed to\b/i,
  /^(service|server|request|memory|retrieval|search|export|tool|loading|fetch|query|connection)\b.{0,24}\b(unavailable|failed|failure|error|timeout|timed out)\b/i,
  /^(timeout|timed out|unavailable)[。.!]?$/i,
  /^(错误|失败|异常|警告)\s*[:：]/,
  /(工具|调用|加载|检索|查询|导出|获取|请求|读取|连接|服务).{0,6}(失败|出错|异常|不可用|超时)[。！.]?$/,
  /^请求(失败|超时|出错)[。！.]?$/,
  /^服务(暂时)?不可用[。！.]?$/,
  /^(end of (the )?(list|results?|memories|records?|entries|items|data)|that'?s (all|it|everything)( for now)?|that is (all|everything|it)|this is (all|everything|it)|all (memories|results?|records?|entries|items|data) (are )?(shown|displayed|returned|included|here)|everything (is )?(shown|displayed|returned|included|here)|no (more|further|additional) (memories|results?|records?|entries|items|data|content)|以上(是|就是)?(全部|所有)(记忆|记录|结果)?|全部(记忆|记录|结果)?如上|以上全部|没有更多(数据|内容|记录|结果|记忆)?了?|已(全部)?显示完|全部显示|显示完毕)[。.!]?$/i,
  // All done 类收尾状态行不是记忆，算进去绕过 0 条守卫假装导入成功
  /^(all )?(done|finished|complete|completed|set)( here| for now| now| above)?(,? (thanks|thank you))?[。.!]?$/i,
  /^(that'?s|that is|that'?ll be|this is) (all|it|everything)( for now| here)?(,? (thanks|thank you))?[。.!]?$/i,
  /^(everything|all of it|it all) (is )?(done|finished|complete|completed|shown|displayed|here)[。.!]?$/i,
  /^(we'?re|we are|i'?m|i am) (done|finished)( here| for now)?[。.!]?$/i,
  /^(successfully (completed|finished|done|retrieved|loaded|exported)|(retrieval|export|search|query|loading|import|exporting) (is )?(complete|completed|finished|done|successful)|finished successfully|(done|finished) (loading|retrieving|exporting|searching))[。.!]?$/i,
  /^end of (the )?(export|output|response)[。.!]?$/i,
  /^((全部|所有)?(搞定|搞定了|完成|已完成|完成了|完毕|已完毕)|(导出|检索|搜索|查询|加载|导入)(完成|已完成|成功|完毕|已完毕|结束|已结束)|到此结束|就到这里(吧)?|就这些(了)?|就这么多(了)?|以上就是全部|全部都在这里了?|没有了|没了|结束(了|啦)?)[哦啦]?[。！.]?$/,
  /^[-=*_~·•—–\s]{2,}$/,
  /^(memory search|search|query|retrieval)\b.{0,30}\bno (results?|matches|memories)\b/i,
  /^(未找到|没有找到|查无此项|无结果|暂无)[。.]?$/,
  /^\d+\s+(memories|memory|results?|records?) (found|returned|total)\b/i,
  /^\d+\s*条(记忆|记录|结果)[。.]?$/,
  /^[—–\-\s]*end[—–\-\s.]*$/i,
  /^(done|finished|complete|completed|success|ok|以上)[。.!]?$/i,
  /^—+\s*(no (memories|results?)|暂无(记忆|结果)?)\s*—+$/i,
  /^here (are|is)\b.{0,40}\b(memories|results?|records?)\b.*[:：]?$/i,
  /^(下面|以下)(是|为).{0,12}(记忆|结果|记录|检索结果)\s*[:：]?$/,
  /^\[已销毁内容拦截/,
]
export function isLatentNoiseLine(text){
  // 带显式 [私密] 标记的行是记录不是噪声：标题私密行（# [私密] …）
  // 不能按 markdown 标题整行丢弃丢数据，调用方拆行升 L3。
  if(hasPrivateMarker(text))return false
  if(str(text).includes('\n'))return false // 多行整条不是噪声行，首行标题不吞整条
  let t=str(text).replace(/^#{1,6}\s*/,'').replace(/^[-•*]\s*/,'').replace(/^\d+[.、)]\s*/,'').trim()
  // 成对括号才剥：Memories (0) 的尾括号不是包裹，剥掉会让计数行漏网
  if(/^[（([【]/.test(t)&&/[）)\]】][。.]?$/.test(t))
    t=t.replace(/^[（([【]\s*/,'').replace(/\s*[）)\]】][。.]?$/,'').trim()
  if(!t)return true
  if(/^#{1,6}\s/.test(str(text).trim()))return true // markdown 标题行
  if(/^【[^】]{1,30}】\s*[:：]?$/.test(t))return true // 【记忆】式小节标题
  // 完整性键值行（partialResults/statusCode/isCompleteExport 等
  // 语义同源分类，含 markdown 粗体键值）是元数据不是记忆正文，
  // 不绕 0 条守卫；description/title 值里嵌反证键值同理。
  const kv=parseTextKeyValue(t)
  if(kv&&completenessKeyKind(kv.key))return true
  if(kv&&TEXT_META_KEYS.has(normalizeKeyName(kv.key))&&textHasCounterSignal(String(kv.rawValue)))return true
  const bare=t.replace(/^(?:\*\*|__|\*|_|`)/,'').replace(/(?:\*\*|__|\*|_|`)[。.!]?$/,'').trim()
  return LATENT_NOISE.some(re=>re.test(t)||re.test(bare))
}
// 前缀+pretty JSON/NDJSON：文本里嵌的 JSON 对象/数组整段提取解析，
// 绝不按行拆成 L1 碎片泄漏内嵌等级。括号配平尊重字符串/转义，
// 解析不出的花括号（正文里随手写的）跳过不当 JSON。
function balancedJsonAt(text,start){
  const open=text[start],close=open==='{'?'}':']'
  const stack=[close];let inString=false,escaped=false
  for(let i=start+1;i<text.length;i++){
    const ch=text[i]
    if(inString){
      if(escaped)escaped=false
      else if(ch==='\\')escaped=true
      else if(ch==='"')inString=false
      continue
    }
    if(ch==='"')inString=true
    else if(ch==='{'||ch==='['){
      // 病理深嵌（截断 JSON 连开万个括号）早退，防 O(n²) 假死
      if(stack.length>256)return{overflow:true,end:i}
      stack.push(ch==='{'?'}':']')
    }
    else if(ch==='}'||ch===']'){
      if(stack.pop()!==ch)return null
      if(!stack.length){
        try{return{value:JSON.parse(text.slice(start,i+1)),end:i+1}}catch{return null}
      }
    }
  }
  return null
}
function extractEmbeddedJson(text){
  const segments=[];let i=0,scanned=0
  const lastClose=Math.max(text.lastIndexOf('}'),text.lastIndexOf(']'))
  while(i<text.length){
    const brace=text.indexOf('{',i),bracket=text.indexOf('[',i)
    const start=brace<0?bracket:bracket<0?brace:Math.min(brace,bracket)
    if(start<0||start>lastClose)break
    const found=balancedJsonAt(text,start)
    if(found?.overflow)break
    scanned+=text.length-start
    if(scanned>4000000)break
    if(found&&found.value&&typeof found.value==='object'){
      segments.push({start,end:found.end,value:found.value});i=found.end
    }else i=start+1
  }
  return segments
}

// ---------- 旧记忆形态收集（备份恢复/手动迁移共用单源） ----------
// 快照 per-person 值、旧键、记忆备份的形态五花八门：字符串化、
// 前缀+JSON、```json 围栏、NDJSON、集合单对象、嵌套 map 混合、
// 顶层嵌套数组。原则收口，不逐变体打补丁：
// - 字符串含 JSON 结构/L3 标记：提取解析保等级；解析不出整段
//   丢弃+警告，绝不原文按 L1 落库泄漏。
// - 集合键（records/entries/...）单对象/字符串/数组一律归当前人，
//   不把集合键名误派成不存在的人。
// - 嵌套对象启发式收紧：只有已知人/assistant-* 形态的键才算
//   per-person map；未知嵌套归 assistant-unknown+警告，不 invent
//   person。混合形态（集合+per-person+未知字段）能迁全迁，
//   不能迁的明示警告，绝不静默丢。
// - 纯文本 [重要]/[日期]/引号/{备注} 开头不误杀（结构化只认真
//   JSON 形态）；[私密] 单独认升 L3。行内 person/assistantId
//   同样收紧：只认 knownPeople/assistant-*/名字映射，其余归
//   当前人（无当前人即 unknown）+警告，不静默 invent 人。
const LEGACY_COLLECTION_KEYS=['records','entries','items','memories','results','facts','rows','recent','unresolved','notes','threads','memory_records','recent_memories','search_results','all_memories','memory_list','record_list']
const LEGACY_WRAPPER_KEYS=['data','output','payload','response','structuredContent','structured_content','result']
const LEGACY_META_KEYS=['meta','metadata','pagination','page_info','export','status_info','paging','page_meta','export_meta','annotations']
const LEGACY_NAME_TO_ID={'晏未晞':'assistant-yanweixi','言朔':'assistant-yanshuo'}
const structuredTextLike=text=>{
  const t=str(text);if(!t)return false
  // 只认真 JSON 形态：[{ / {"key": / "key": 碎片行 / 孤括号，
  // 外加围栏与行首私密标记。[重要]/[日期]/引号/{备注}/["引用"]
  // 是纯文本不误杀；正文提及 L3/privacyLevel 字段名不是等级
  // 标记，不整条丢弃。行首显式标记单独认（调用方升 L3 剥
  // 标记，绝不按 L1 原文落库）。
  return /```/.test(t)||hasPrivateLineMarker(t)
    ||/\[\s*\{/.test(t)||/\[\s*"(?:[^"\n]*"\s*,\s*\{|[^"\n]*$)/m.test(t)||/\{\s*"[^"\n]+"\s*:/.test(t)
    ||/^\{\s*"/.test(t)||/^"[^"\n]+"\s*:/m.test(t)
    ||/^[{}[\],\s]+$/.test(t)
    ||/^\s*\[\s*"(?:[^"\n]*"\s*,\s*$|[^"\n]*$)/m.test(t)
    ||/^\s*L3(?:_intimate)?(?:\s|[:：])/m.test(t)
    ||/(?:privacyLevel|privacy_level|level)\s*[:=]\s*"L3"\s*[,}]/.test(t)
}
// harvest 行碎片守卫同口径：只丢真 JSON 碎片行（孤括号/[{
// {"key"/"key":/数组字符串元素残段 "x",），纯文本行照常保留。
const jsonFragmentLine=t=>
  /^[{}[\],\s]+$/.test(t)||/^\[\s*\{/.test(t)||/^\{\s*"/.test(t)
  ||/^"[^"\n]+"\s*:/.test(t)||/^"[^"\n]*"\s*,$/.test(t)
const isJsonEdgeLabel=chunk=>{
  const cleaned=str(chunk).replace(/```(?:json)?/gi,'').trim()
  if(!cleaned)return true
  if(cleaned.includes('\n'))return false
  // JSON 段前后的单行标签（Memories:/[重要]/{备注}）不是记忆；
  // [私密] 边缘由调用方先行处理（标记作用于后续段），不在此丢。
  return (cleaned.length<=60&&/[:：]$/.test(cleaned))
    ||/^\[[^\]]{1,30}\]$/.test(cleaned)||/^\{[^}]{1,30}\}$/.test(cleaned)
    ||isLatentNoiseLine(cleaned)
}
// 前缀/围栏/NDJSON 字符串提取结构化值：单段返回该值，多段
// （NDJSON）返回数组，解析不出返回 undefined。快照 core/身份卡
// 字符串化与旧记忆收集共用。
export function parseStructuredJsonText(text){
  if(typeof text!=='string')return text
  const parsed=parseMaybeJson(text)
  if(parsed&&typeof parsed==='object')return parsed
  // 内嵌段只认对象/含对象的数组：正文里的 [1]/[2026]/[1,2]
  // 是引用号/年份括号不是 JSON 结构，提取会把摘要/画像整条
  // 静默丢弃；标量数组段不算结构，整段按纯文本保留。
  const hasObject=value=>Array.isArray(value)
    ? value.some(hasObject)
    : !!value&&typeof value==='object'
  const segments=extractEmbeddedJson(str(text)).filter(sg=>hasObject(sg.value))
  if(!segments.length)return undefined
  const values=segments.map(sg=>sg.value)
  return values.length===1?values[0]:values
}
export function collectLegacyMemoryEntries(value,{person='assistant-unknown',label='旧记忆',map=false,knownPeople=[]}={}){
  const entries=[];const warnings=[];const warned=new Set();let unresolved=false
  const known=new Set(knownPeople||[])
  const warn=message=>{if(!warned.has(message)){warned.add(message);warnings.push(message)}}
  const safePerson=name=>{
    const n=str(name)
    if(!n||['__proto__','constructor','prototype'].includes(n))return ''
    // 名字映射只认自有键：__proto__/toString 等原型链成员不冒充映射
    return Object.hasOwn(LEGACY_NAME_TO_ID,n)?LEGACY_NAME_TO_ID[n]:n
  }
  const isPersonKey=key=>known.has(key)||Object.hasOwn(LEGACY_NAME_TO_ID,key)||/^assistant[-_][A-Za-z0-9_-]+$/.test(key)
  const hasBody=row=>BODY_FIELDS.some(f=>typeof row?.[f]==='string'&&row[f].trim())||str(row?.title||'')
  // 行内归属全字段扫描：未知 person 不遮蔽有效 assistantId，
  // 多个有效归属冲突明示警告并按首个可确认者迁入；只认
  // knownPeople/assistant-*/名字映射，其余不 invent person。
  const ATTRIBUTION_FIELDS=['person','assistantId','assistant_id','personId','person_id','assistant','ownerId','owner_id','owner']
  const resolveAttribution=(row,fallback)=>{
    const candidates=ATTRIBUTION_FIELDS
      .map(f=>[f,str(row?.[f])]).filter(([,raw])=>raw)
    if(!candidates.length)return fallback
    const mappedOf=raw=>(Object.hasOwn(LEGACY_NAME_TO_ID,raw)?LEGACY_NAME_TO_ID[raw]:'')
      ||(known.has(raw)||/^assistant[-_][A-Za-z0-9_-]+$/.test(raw)?raw:'')
    const valid=[];const unknown=[]
    for(const [f,raw] of candidates){
      const mapped=mappedOf(raw)
      if(mapped&&safePerson(mapped)){if(!valid.some(v=>v.target===mapped))valid.push({f,raw,target:mapped})}
      else unknown.push([f,raw])
    }
    if(valid.length){
      const target=valid[0].target
      if(valid.length>1)warn(label+' 行内归属冲突（'+valid.map(v=>v.f+'='+v.raw).join(', ')+'），已按首个可确认归属 '+target+' 迁入')
      for(const [f,raw] of unknown)
        warn(label+' 行内归属 '+f+'='+raw+' 无法确认，已按可确认归属 '+target+' 迁入，未 invent person')
      return target
    }
    if(candidates.length===1&&candidates[0][0]==='person')
      warn(label+' 行内 person='+candidates[0][1]+' 归属无法确认，已归 '+fallback+' 迁入，未 invent person')
    else warn(label+' 行内归属（'+candidates.map(([f,raw])=>f+'='+raw).join(', ')+'）无法确认，已归 '+fallback+' 迁入，未 invent person')
    return fallback
  }
  // 抢救条目携带信封/父对象等级：未知正文字段带 L3 不降 L1
  const carryLevel=(before,level)=>{
    if(!level||level==='L1')return
    for(let i=before;i<entries.length;i++){
      const row=entries[i].row
      const own=row&&typeof row==='object'?levelOfLegacy(row):'L1'
      if(LEVEL_RANK[level]>LEVEL_RANK[own])entries[i]={...entries[i],row:{...row,level}}
    }
  }
  const isLevelMetaKey=k=>{
    const nk=normalizeKeyName(k)
    return LEVEL_FIELDS.includes(k)||k==='tags'||k==='labels'
      ||/(^|_)(level|privacy|sensitivity|confidentiality|classification|visibility|category|tier|scope)(_|$)/.test(nk)
      ||['private','is_private','isPrivate','sensitive','is_sensitive','isSensitive','confidential','is_confidential','intimate','is_intimate'].includes(k)
  }
  // 信封自身等级：只看等级字段/tags/summary/currentState 私密
  // 行，不深扫集合条目把同批普通条目整批染 L3。
  const ownLevelOf=v=>{
    const pick={}
    for(const [k,val] of Object.entries(v))
      if(isLevelMetaKey(k)||['summary','currentState','current_state','title'].includes(k))pick[k]=val
    return levelOfLegacy(pick)
  }
  const addEntry=(owner,row)=>{
    let target=safePerson(owner)||'assistant-unknown'
    if(row&&typeof row==='object'){
      target=resolveAttribution(row,target)
      const bodyField=[...BODY_FIELDS,'title']
        .find(f=>typeof row[f]==='string'&&str(row[f])===firstBodyText(row))
      const extraFields=['summary','currentState','current_state','title']
        .filter(f=>f!==bodyField&&typeof row[f]==='string'&&hasPrivateLineMarker(row[f]))
      const bodySegments=bodyField?splitPrivateLines(row[bodyField]):null
      if(bodySegments){
        // 正文拆行分级；summary/currentState 私密段单独成条，
        // 不随普通段以 L1 泄漏、也不整批染 L3。
        const baseLevel=levelOfLegacy(Object.fromEntries(Object.entries(row)
          .filter(([k])=>k!==bodyField&&!extraFields.includes(k))))
        for(const seg of bodySegments){
          const segRow={...row,[bodyField]:seg.text}
          for(const f of extraFields)delete segRow[f]
          if(seg.level==='L3'||baseLevel==='L3')segRow.level='L3'
          else if(baseLevel==='L2')segRow.level='L2'
          entries.push({person:target,row:segRow})
        }
        for(const f of extraFields)for(const seg of splitPrivateLines(row[f])||[])
          if(seg.level==='L3'&&seg.text)entries.push({person:target,row:{text:seg.text,lifecycle:'active',level:'L3'}})
        return
      }
      if(extraFields.length){
        // 不能拆的整条升 L3 并剥标记，summary/currentState
        // 内容保留在记录内受等级门控。
        const outRow={...row,level:'L3'}
        for(const f of extraFields)outRow[f]=stripPrivateMarkersInText(row[f])
        entries.push({person:target,row:outRow});return
      }
    }
    if(row&&typeof row==='object'&&!row.level){
      const lv=levelOfLegacy(row);if(lv!=='L1')row={...row,level:lv}
    }
    entries.push({person:target,row})
  }
  const collectString=(text,owner,isMap,depth)=>{
    const trimmed=str(text);if(!trimmed)return
    // [私密] 行级标记先拆行：多行/编号/bullet 私密段升 L3，
    // 普通段照常；标记后 JSON 段抢救出的条目统一携带 L3，
    // 解析不出整段丢弃+警告，不原文落库。
    const yamlRows=yamlRecordRows(trimmed)
    if(yamlRows){
      for(const r of yamlRows)addEntry(owner,{text:r.text,lifecycle:'active',...(r.level?{level:r.level}:{})})
      return
    }
    if(hasPrivateLineMarker(trimmed)){
      for(const seg of splitPrivateLines(trimmed)||[]){
        const before=entries.length
        if(seg.text===trimmed)addEntry(owner,{text:seg.text,lifecycle:'active',level:seg.level})
        else collectString(seg.text,owner,isMap,depth)
        carryLevel(before,seg.level)
      }
      return
    }
    const parsed=parseMaybeJson(trimmed)
    if(parsed&&typeof parsed==='object'){
      warn(label+' 字符串化（'+owner+'），已抢救解析并迁入 core')
      collect(parsed,owner,isMap,depth+1);return
    }
    // 嵌入 JSON 段接受面与 harvest 同口径（embeddedSegmentAccepted）：
    // 纯文本里提到的非记录 JSON（{"foo":"bar"}）不是记忆结构，
    // 整段按纯文本保留，不拆碎成多条/不把字段值抢救成条目。
    const allSegments=extractEmbeddedJson(trimmed)
    // harvest 接受面之外，含记录的 per-person map/嵌套集合段
    // （NDJSON {"assistant-a":[...]}）也是记录结构照常抢救；
    // {"foo":"bar"} 这类非记录 JSON 不在此列。
    const collectSegmentAccepted=(value,depth=0)=>{
      if(embeddedSegmentAccepted(value))return true
      if(depth>6||!value||typeof value!=='object')return false
      if(Array.isArray(value))return value.some(v=>collectSegmentAccepted(v,depth+1))
      if(Object.keys(value).some(k=>isPersonKey(k)||LEGACY_COLLECTION_KEYS.includes(k)
        ||LEGACY_WRAPPER_KEYS.includes(k)))return true
      return Object.values(value).some(v=>collectSegmentAccepted(v,depth+1))
    }
    const segments=allSegments.filter(sg=>collectSegmentAccepted(sg.value))
    if(allSegments.length&&!segments.length){
      let masked=trimmed
      for(const sg of [...allSegments].reverse())masked=masked.slice(0,sg.start)+' '+masked.slice(sg.end)
      if(!structuredTextLike(masked)){addEntry(owner,{text:trimmed,lifecycle:'active'});return}
    }
    if(segments.length){
      warn(label+' 字符串化（含前缀/围栏/NDJSON，'+owner+'），已抢救解析并迁入 core')
      let cursor=0;let pendingPrivate=false
      const edge=(chunk,chunkStart)=>{
        const c=str(chunk);if(!c)return
        // 边缘文本里夹的非记录 JSON 按纯文本保留：结构化判定
        // 先遮掉未接受段，只看段外是否真结构化/L3 标记。
        let masked=c
        for(const sg of [...allSegments].reverse()){
          if(sg.start>=chunkStart&&sg.end<=chunkStart+chunk.length&&!segments.includes(sg))
            masked=masked.slice(0,sg.start-chunkStart)+' '+masked.slice(sg.end-chunkStart)
        }
        if(hasPrivateLineMarker(c)){collectString(c,owner,isMap,depth);return}
        if(isJsonEdgeLabel(masked))return
        if(structuredTextLike(masked)){
          unresolved=true
          warn(label+'（'+owner+'）字符串含 JSON 结构/L3 标记但无法解析，未抢救到该段记忆，未按原文迁入')
          return
        }
        addEntry(owner,{text:c,lifecycle:'active'})
      }
      for(const segment of segments){
        edge(trimmed.slice(cursor,segment.start),cursor)
        const before=entries.length
        collect(segment.value,owner,isMap,depth+1)
        if(pendingPrivate){carryLevel(before,'L3');pendingPrivate=false}
        cursor=segment.end
      }
      edge(trimmed.slice(cursor),cursor)
      return
    }
    const loose=looseEmbeddedRows(trimmed,null)
    if(loose){
      warn(label+' 字符串含宽松对象/字段碎片（'+owner+'），已抢救解析并迁入 core')
      for(const r of loose)addEntry(owner,{text:r.text,lifecycle:'active',...(r.level?{level:r.level}:{})})
      return
    }
    if(structuredTextLike(trimmed)){
      unresolved=true
      warn(label+'（'+owner+'）字符串含 JSON 结构/L3 标记但无法解析，未抢救到其中记忆，未按原文迁入')
      return
    }
    addEntry(owner,{text:trimmed,lifecycle:'active'})
  }
  const collectMeta=(metaValue,depth,level='L1')=>{
    // meta/annotations 里藏记录形数据：归属无法确认，归 unknown
    // 并警告，不静默丢；纯元数据标量忽略。
    const deepHasRecord=(v,d)=>{
      if(d>6||!v||typeof v!=='object')return false
      if(Array.isArray(v))return v.some(x=>deepHasRecord(x,d+1))
      if(hasBody(v)||LEGACY_COLLECTION_KEYS.some(k=>v[k]!==undefined))return true
      return Object.values(v).some(x=>deepHasRecord(x,d+1))
    }
    if(deepHasRecord(metaValue,0)){
      warn(label+' meta 内含记录形数据，归属无法确认，已归 assistant-unknown 迁入')
      const before=entries.length
      collect(metaValue,'assistant-unknown',false,depth+1)
      carryLevel(before,level)
    }
  }
  const collect=(v,owner,isMap,depth=0,stack=new Set())=>{
    if(v===null||v===undefined||depth>12){
      if(depth>12&&v!==null&&v!==undefined){unresolved=true;warn(label+'（'+owner+'）嵌套过深，未迁入深层内容')}
      return
    }
    if(typeof v==='string'){collectString(v,owner,isMap,depth);return}
    if(typeof v!=='object'){
      unresolved=true;warn(label+'（'+owner+'）含无法识别的条目（'+typeof v+'），未迁入');return
    }
    if(stack.has(v)){unresolved=true;warn(label+'（'+owner+'）含循环引用，未迁入循环部分');return}
    stack.add(v)
    try{
      if(Array.isArray(v)){
        for(const item of v)collect(item,owner,false,depth+1,stack)
        return
      }
      const keys=Object.keys(v)
      const collectionKeys=keys.filter(k=>LEGACY_COLLECTION_KEYS.includes(k)&&v[k]!==undefined)
      const wrapperKeys=keys.filter(k=>LEGACY_WRAPPER_KEYS.includes(k)&&v[k]!==undefined)
      const contentWrapper=keys.includes('content')&&(v.content&&typeof v.content==='object')
      const record=hasBody(v)
      // 文本块自带 error（含字符串化 meta/annotations）：块内文本
      // 不迁入，与 Latent harvest/assess 同口径。
      if((str(v.type).toLowerCase()==='text')&&blockErrorSignal(v)){
        unresolved=true;warn(label+'（'+owner+'）文本块带 error，未迁入该块内容');return
      }
      if(record)addEntry(owner,v)
      else if(v.id!==undefined&&(v.level!==undefined||v.privacyLevel!==undefined||v.lifecycle!==undefined)){
        unresolved=true;warn(label+'（'+owner+'）有记录无正文（id='+String(v.id)+'），未迁入')
      }
      let handled=record||collectionKeys.length>0||wrapperKeys.length>0||contentWrapper
      // 信封等级/归属：集合与未知字段抢救携带信封 level（未知
      // 正文字段带 L3 不抢救成 L1 unknown）；信封行内归属全
      // 字段扫描，可确认者决定集合归属。
      const ownLevel=ownLevelOf(v)
      const envelopeOwner=(collectionKeys.length||wrapperKeys.length||contentWrapper)
        ?resolveAttribution(v,safePerson(owner)||'assistant-unknown'):owner
      const collectCarried=(val,own,isMapArg)=>{
        const before=entries.length
        collect(val,own,isMapArg,depth+1,stack)
        carryLevel(before,ownLevel)
      }
      // 未知正文字段抢救走行内归属全字段扫描：有效 assistantId
      // 不被忽略归 unknown，多有效冲突/未知字段明示警告；无可
      // 确认归属才 fallback unknown，不 invent person、不把
      // 字段名当作人物。抢救条目携带父对象等级。
      const salvageUnknownField=k=>{
        const target=resolveAttribution(v,'assistant-unknown')
        const where=target==='assistant-unknown'
          ?'归属无法确认，已归 assistant-unknown 迁入'
          :'已按行内归属 '+target+' 迁入'
        if(v[k]&&typeof v[k]==='object'){
          warn(label+'（'+owner+'）嵌套字段 '+k+' '+where+'，未把字段名当作人物')
          collectCarried(v[k],target,false);return true
        }
        if(typeof v[k]==='string'&&v[k].trim()){
          if(structuredTextLike(v[k])||hasPrivateLineMarker(v[k])){
            warn(label+'（'+owner+'）嵌套字段 '+k+' '+where+'，未把字段名当作人物')
            collectCarried(v[k],target,false)
          }else if(v[k].trim().length>=4&&!/^\d{4}-\d{2}-\d{2}/.test(v[k].trim())
            &&!['active','archived','candidate','pending','true','false'].includes(v[k].trim().toLowerCase())){
            warn(label+'（'+owner+'）未知字段 '+k+' '+where)
            addEntry(target,{text:v[k].trim(),lifecycle:'active',
              ...(ownLevel!=='L1'?{level:ownLevel}:{})})
          }else{unresolved=true;warn(label+'（'+owner+'）未知字段 '+k+' 无法识别，未迁入')}
          return true
        }
        if(v[k]!==null&&v[k]!==undefined&&v[k]!==''){
          unresolved=true;warn(label+'（'+owner+'）未知字段 '+k+' 无法识别，未迁入');return true
        }
        return false
      }
      const hasAttribution=ATTRIBUTION_FIELDS.some(f=>str(v[f]))
      for(const k of collectionKeys)collectCarried(v[k],envelopeOwner,false)
      for(const k of wrapperKeys)collectCarried(v[k],envelopeOwner,isMap&&envelopeOwner==='assistant-unknown')
      if(contentWrapper)collectCarried(v.content,envelopeOwner,false)
      // 等级/归属/生命周期/时间等元字段不是未知内容，不误派
      // 成 unknown 条目、不报未抢救（level:'L3' 本身曾被当
      // 结构化字符串丢弃+警告）。
      const isMetaKey=k=>{
        if(isLevelMetaKey(k)||ATTRIBUTION_FIELDS.includes(k))return true
        if(['lifecycle','state','factState','fact_state','id','memoryId','memory_id','type',
          'version','exportedAt','exported_at','createdAt','created_at','updatedAt','updated_at',
          'occurredAt','occurred_at','at','anchor','source','history','chain'].includes(k)
          &&!(v[k]&&typeof v[k]==='object'))return true
        if(completenessKeyKind(k)&&!(v[k]&&typeof v[k]==='object'))return true
        return false
      }
      for(const k of keys){
        if(collectionKeys.includes(k)||wrapperKeys.includes(k)||(k==='content'&&contentWrapper))continue
        if(LEGACY_META_KEYS.includes(k)){collectMeta(v[k],depth,ownLevel);continue}
        if(isMap){
          // 记录对象本身（NDJSON 段/单条记录）在 map 上下文里
          // 字段是记录元数据，不把 content/level 误派成的人；
          // 只有明确人物键才按混合 map 继续分拣。
          if(record&&!isPersonKey(k))continue
          if(isMetaKey(k))continue
          // 带行内归属的对象是行/信封不是 per-person map：未知
          // 正文字段按行内归属抢救，不把字段名 invent 成的人
          // （顶层 {customBody,assistantId} 曾归 customBody 人）。
          if(hasAttribution&&!isPersonKey(k)){
            if(salvageUnknownField(k))handled=true
            continue
          }
          // 顶层 per-person map：键即归属（集合/包装/meta 已分拣）；
          // 完整性/版本类标量元数据不误派成的人。
          if(completenessKeyKind(k)&&!(v[k]&&typeof v[k]==='object'))continue
          if(['version','exportedAt','exported_at','createdAt','updatedAt'].includes(k)&&!(v[k]&&typeof v[k]==='object'))continue
          const target=safePerson(k)
          if(!target){unresolved=true;warn(label+' 归属键 '+k+' 无效，其中内容已归 assistant-unknown 迁入')}
          collectCarried(v[k],target||'assistant-unknown',false)
          handled=true;continue
        }
        if(record)continue // 记录自身字段是元数据，不逐字段警告
        if(isMetaKey(k))continue
        if(isPersonKey(k)){collectCarried(v[k],safePerson(k),false);handled=true;continue}
        // 未知嵌套/正文字段：走行内归属抢救（salvageUnknownField），
        // 无可确认归属才归 unknown+警告，标量元数据明示未迁入。
        if(salvageUnknownField(k))handled=true
      }
      if(!handled&&keys.length){
        unresolved=true;warn(label+'（'+owner+'）形状无法识别，未迁入其中内容')
      }
    }finally{stack.delete(v)}
  }
  collect(value,person,map,0)
  return{entries,warnings,unresolved}
}

const COLLECTION_KEYS_PARSE=['records','items','results','memories','facts','unresolved','notes','threads','recent','entries','rows','memory_records','recent_memories','search_results','all_memories','memory_list','record_list','memoryRecords','recentMemories','searchResults','allMemories','memoryList','recordList','memory_items','memory_entries','all_records','recent_records','latent_records','export_records','memoryItems','memoryEntries','allRecords','recentRecords','latentRecords','exportRecords','found','matched','relevant','related','storedMemories','memory_results','memoryResults','search_memories','searchMemories','hits','hitList']
const WRAPPER_KEYS_PARSE=['structuredContent','data','output','payload','response','record','item','memory','value','document','doc','entry','note','body','detail','message','info','data_record','memory_data','record_data','structured_content']
// 非文本块类型（任何位置都不当正文）：MCP/OpenAI/Anthropic 块形态全表。
// content 块位置更严：白名单只认 type:'text' 或无 type，未知新块
// 类型默认不导入，不靠黑名单追赶。
const NON_TEXT_BLOCK_TYPES=new Set(['image','audio','video','file','document','resource','resource_link',
  'embedded_resource','tool_result','tool_use','error','thinking','redacted_thinking','blob','base64',
  'input_image','input_audio','image_url','video_url','audio_url','document_url','file_url','refusal',
  'input_text','output_text','text_delta','reasoning','function_call','tool_call','computer_call',
  'web_search_call','file_search_call','code_interpreter_call','mcp_call','mcp_tool_use','server_tool_use','citation'])
const isEmptySignal=v=>{
  if(v===null||v===undefined||v===false||v===0)return true
  if(typeof v==='string')return ['','false','no','0','none','null','无','没有'].includes(v.trim().toLowerCase())
  if(Array.isArray(v))return v.length===0||v.every(isEmptySignal)
  if(typeof v==='object')return Object.keys(v).length===0
  return false
}
const hasErrorSignal=value=>{
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  if(truthyFlag(value.isError)||truthyFlag(value.is_error)
    ||truthyFlag(value.hasError)||truthyFlag(value.has_error))return true
  return Object.entries(value).some(([k,v])=>
    /(^|_)(error|errors|failure|failures|exception|exceptions)(_|$)/.test(normalizeKeyName(k))
    &&!isEmptySignal(v))
}
// 文本块自带 error（含 meta/metadata/annotations 里的，对象/
// 数组/字符串化 JSON/键值文本形态同权）是块级错误信号：
// 块内文本不导入，assess 也不算完整。harvest 与 assess 共用
// 同一判定，不因 meta 是字符串就一路放行一路拦截。
const metadataErrorSignal=(value,depth=0)=>{
  if(depth>6||value===null||value===undefined)return false
  const parsed=parseMaybeJson(value)
  if(parsed!==value)return metadataErrorSignal(parsed,depth+1)
  if(typeof value==='string'){
    const t=value.trim();if(!t)return false
    if(/^(error|failed|failure|exception)\b\s*[:：-]/i.test(t))return true
    return t.split(/\n+/).some(line=>{
      const kv=parseTextKeyValue(line)
      return kv&&completenessKeyKind(kv.key)==='error'&&!isEmptySignal(kv.value)
    })
  }
  if(Array.isArray(value))return value.some(v=>metadataErrorSignal(v,depth+1))
  if(typeof value==='object'){
    if(hasErrorSignal(value)||str(value.type).toLowerCase()==='error')return true
    return Object.values(value).some(v=>metadataErrorSignal(v,depth+1))
  }
  return false
}
const blockErrorSignal=value=>hasErrorSignal(value)
  ||['meta','metadata','annotations','annotation','_meta'].some(k=>metadataErrorSignal(value?.[k]))
const jsonHasRecordShape=value=>{
  if(Array.isArray(value))return value.some(jsonHasRecordShape)
  if(!value||typeof value!=='object')return false
  if([...COLLECTION_KEYS_PARSE,...WRAPPER_KEYS_PARSE,'content','result'].some(k=>value[k]!==undefined))return true
  return BODY_FIELDS.some(k=>typeof value[k]==='string'&&value[k].trim())
}
// 嵌入 JSON 段接受面：记录形、带等级标记（未知正文字段+level:L3）、
// 错误/警告/完整性元数据段都整段按结构走，绝不留在行文本里按
// L1 原文落库泄漏内嵌等级。
const embeddedSegmentAccepted=value=>{
  if(Array.isArray(value))return value.some(embeddedSegmentAccepted)
  if(!value||typeof value!=='object')return false
  if(jsonHasRecordShape(value)||hasErrorSignal(value))return true
  if(levelOfLegacy(value)!=='L1')return true
  return Object.keys(value).some(k=>completenessKeyKind(k))
}
const stripBullet=line=>line.replace(LIST_LINE,'').trim()
export function parseLatentHarvest(results){
  const records=[];const seen=new Map(),levelsByText=new Map()
  const pushOne=(row,text,level)=>{
    if(!text||isLatentNoiseLine(text))return
    const normalized=normText(text),anchor=anchorOfLegacy(row)
    const createdAt=row.createdAt||row.created_at||row.occurredAt||row.occurred_at||row.at
    const key=row.id?'id:'+String(row.id):JSON.stringify([normalized,timeMs(createdAt)||0,anchor?.conversationId||'',anchor?.messageId||''])
    const dup=seen.get(key)
    if(!levelsByText.has(normalized)||LEVEL_RANK[level]>LEVEL_RANK[levelsByText.get(normalized)])levelsByText.set(normalized,level)
    const record={id:row.id?String(row.id):undefined,text,title:stripPrivateMarkersInText(str(row.title||''))||undefined,level,
      anchor,createdAt,
      updatedAt:row.updatedAt||row.updated_at,
      lifecycle:row.lifecycle||row.state||'active',factState:row.factState||row.fact_state,
      summary:row.summary&&row.summary!==text?stripPrivateMarkersInText(str(row.summary)):''}
    if(dup){
      const newer=(timeMs(record.updatedAt||record.createdAt)||0)>(timeMs(dup.updatedAt||dup.createdAt)||0)
      const highest=LEVEL_RANK[level]>LEVEL_RANK[dup.level]?level:dup.level
      const retainedAnchor=record.anchor||dup.anchor
      if(newer)Object.assign(dup,record)
      dup.level=highest;dup.anchor=retainedAnchor
      return
    }
    seen.set(key,record);records.push(record)
  }
  const walkText=(raw,inheritedLevel,row={})=>{
    const trimmed=str(raw)
    if(!trimmed)return
    // [私密] 整块标记（字面开头）：剥标记后整块按 L3 走（含内嵌
    // JSON 段）；bullet 列表逐行标记走行处理，不整批染 L3。
    if(/^\[私密\]/.test(trimmed)){walkText(stripPrivateMarker(trimmed),'L3',row);return}
    // ```json 围栏（可带前缀/后缀）：围栏内按结构走，围栏外逐行
    const fenced=trimmed.match(/```(?:json)?\s*\n([\s\S]*?)\n?```/i)
    if(fenced){
      walkText(trimmed.slice(0,fenced.index),inheritedLevel,row)
      walkText(fenced[1],inheritedLevel,row)
      walkText(trimmed.slice(fenced.index+fenced[0].length),inheritedLevel,row)
      return
    }
    // 整块 JSON-in-text：解析后按结构走，内嵌 level 与来源等级取高
    const parsed=parseMaybeJson(trimmed)
    if(parsed&&typeof parsed==='object'){walk(parsed,inheritedLevel);return}
    // 前缀+pretty JSON/NDJSON：嵌入 JSON 整段提取，段外文本逐行；
    // 拆行碎片（"level": "L3" 之类）绝不当 L1 正文。未知正文字段
    // （memory/note/body）与带 L3 标记的段同样整段提取不泄漏。
    const segments=extractEmbeddedJson(trimmed).filter(s=>embeddedSegmentAccepted(s.value))
    if(segments.length){
      // JSON 段前后的单行标签（Memories:/[重要]/{备注}）是前缀
      // 不是记忆；多行/成句文本照常逐行。[私密] 边缘标记作用于
      // 后续 JSON 段，整段升 L3。
      let pendingPrivate=false
      const walkEdge=chunk=>{
        const c=str(chunk);if(!c)return
        if(hasPrivateMarker(c)&&!stripPrivateMarker(c)){pendingPrivate=true;return}
        if(!c.includes('\n')&&c.length<=60
          &&(/[:：]$/.test(c)||/^\[[^\]]{1,30}\]$/.test(c)||/^\{[^}]{1,30}\}$/.test(c)))return
        walkText(chunk,inheritedLevel,row)
      }
      let cursor=0
      for(const segment of segments){
        walkEdge(trimmed.slice(cursor,segment.start))
        walk(segment.value,pendingPrivate?'L3':inheritedLevel)
        pendingPrivate=false
        cursor=segment.end
      }
      walkEdge(trimmed.slice(cursor))
      return
    }
    const looseRows=looseEmbeddedRows(trimmed,null)
    if(looseRows){
      for(const r of looseRows){
        const level=LEVEL_RANK[r.level||'L1']>=LEVEL_RANK[inheritedLevel||'L1']?(r.level||'L1'):(inheritedLevel||'L1')
        pushOne(row,r.text,level)
      }
      return
    }
    if(hasEmbeddedObjectLevel(trimmed)&&/\{[^{}]*\}/.test(trimmed)){pushOne(row,trimmed,'L3');return}
    let privateContinuation=false
    // 块内有 [私密] 行（含 bullet/+/>/任务前缀）即列表上下文：
    // 普通项粘连（-普通乙事/+普通/>普通/- [ ] 普通）同样剥
    // 前缀并结束私密段；无私密块保持原口径，行首 +/>/-/*
    // 普通文本不剥不误杀。
    const privateContext=hasPrivateLineMarker(trimmed)
    for(const line of trimmed.split(/\n+/)){
      if(isLatentNoiseLine(line)){
        // 标题/小节噪声行虽不落库，仍是段落边界：私密段后的
        // 普通标题结束私密续行，后续普通行不整段染 L3。
        if(privateContext&&(ordinaryStructuralText(line)!==null||/^#{1,6}\s/.test(line.trim())
          ||/^【[^】]{1,30}】/.test(line.trim())))privateContinuation=false
        continue
      }
      // 私密标记先于普通结构剥离判定：LOOSE 标签 token 会把
      // [私密]/【私密】本身当括号标签剥掉，剥完再判就降 L1。
      if(hasPrivateMarker(line)){
        const rest=stripTrailingHtmlTags(stripPrivateMarker(line))
        if(rest)pushOne(row,rest,'L3')
        privateContinuation=true // 后续无列表前缀行是私密段续行
        continue
      }
      const ordinary=privateContext?ordinaryStructuralText(line):null
      const t=stripTrailingHtmlTags(ordinary!==null?ordinary:privateContext?line.trim():stripBullet(line))
      if(t.length<2||/^```/.test(t)||isLatentNoiseLine(t))continue
      // JSON 碎片行（pretty 残段/键值行）不当记忆；只认真 JSON
      // 形态，[重要]/[日期]/引号/{备注} 开头纯文本行照常保留。
      if(jsonFragmentLine(t))continue
      const lineJson=parseMaybeJson(t)
      if(lineJson&&typeof lineJson==='object'){walk(lineJson,inheritedLevel);continue}
      // 普通结构行结束私密段；无结构前缀行继承私密段等级不泄漏
      if(privateContext?ordinary!==null:LIST_LINE.test(line))privateContinuation=false
      pushOne(row,t,privateContinuation?'L3':inheritedLevel)
    }
  }
  const push=(row,inheritedLevel)=>{
    if(!row||typeof row!=='object')return
    let raw=Array.isArray(row.text)?row.text.map(v=>typeof v==='string'?v:strongBodyText(v)).filter(v=>v.trim()).join('\n'):strongBodyText(row)||legacyText(row)
      ||WEAK_BODY_FIELDS.map(f=>row[f]).find(v=>typeof v==='string'&&v.trim())
    if(raw===undefined){
      // 未知正文字段抢救（与 collect 同口径）：对象带明确等级+
      // 未知字符串字段即正文，不静默整丢
      const candidates=Object.entries(row)
        .filter(([k,v])=>typeof v==='string'&&v.trim().length>=2
          &&['message','entry','memo','observation','info','record','log','journal','diary','insight','preference','trait','headline','caption','answer','prompt','event','story','data','response'].includes(k))
        .sort((a,b)=>b[1].length-a[1].length)
      if(candidates.length&&(levelOfLegacy(row)!=='L1'||inheritedLevel==='L3'))raw=candidates[0][1]
      else return
    }
    const own=levelOfLegacy(row)
    let level=LEVEL_RANK[own]>=LEVEL_RANK[inheritedLevel||'L1']?own:(inheritedLevel||'L1')
    let text=str(raw)
    if(!text)return
    // 字面 [私密] 整条 / 单行列表标记升 L3 剥标记；多行列表
    // 无 id 留给 walkText 逐行判定不整批染 L3，带 id 整条升
    // L3 保 id/锚点（第二行/编号私密行不降 L1）。
    if(hasPrivateMarker(text)&&(/^\[私密\]/.test(text)||!text.includes('\n'))){
      level='L3';text=stripPrivateMarker(text);if(!text)return
    }else if(hasPrivateLineMarker(text)&&row.id){
      level='L3';text=stripPrivateMarkersInText(text);if(!text)return
    }
    // JSON-in-text（结构化行 text 里嵌整条 JSON）：解析保内嵌 level，
    // 外层行等级作继承下限，不把 JSON 原文当 L1 正文。
    const fenced=text.match(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i)
    const parsed=parseMaybeJson(fenced?fenced[1].trim():text)
    if(parsed&&typeof parsed==='object'){walk(parsed,level);return}
    // 纯文本 blob（无 id 的文本块/内容串）拆行；带 id 的结构化记录
    // 多行正文是它自己的一条，不拆碎丢 id/锚点。但正文里嵌带更高
    // 等级/错误标记的 JSON 段时整段提取，不按行等级原文落库。
    const segments=extractEmbeddedJson(text).filter(s=>embeddedSegmentAccepted(s.value))
    if((!row.id&&(text.includes('\n')||segments.length||hasPrivateLineMarker(text)))
      ||segments.some(s=>hasErrorSignal(s.value)||LEVEL_RANK[levelOfLegacy(s.value)]>LEVEL_RANK[level])){
      // 拆行时继承等级不含正文自身的私密行（否则普通行整批
      // 染 L3）；summary/currentState/title 私密则整条 L3。
      const bodyField=BODY_FIELDS.find(f=>typeof row[f]==='string'&&str(row[f])===str(raw))
      const extraPrivate=['summary','currentState','current_state','title']
        .some(f=>f!==bodyField&&typeof row[f]==='string'&&hasPrivateLineMarker(row[f]))
      const baseLevel=extraPrivate?'L3':levelOfLegacy(Object.fromEntries(
        Object.entries(row).filter(([k])=>k!==bodyField)))
      const inherit=LEVEL_RANK[baseLevel]>=LEVEL_RANK[inheritedLevel||'L1']?baseLevel:(inheritedLevel||'L1')
      walkText(text,inherit,row);return
    }
    pushOne(row,stripBullet(text),level)
  }
  // blockPosition：content 块数组/块对象位置，白名单只认 text/无 type；
  // 记录/信封位置 type 是记录元数据，只拦已知非文本块类型。
  const walk=(value,inheritedLevel='L1',blockPosition=false)=>{
    if(!value)return
    if(typeof value==='string'){walkText(value,inheritedLevel);return}
    if(Array.isArray(value)){for(const v of value)walk(v,inheritedLevel,blockPosition);return}
    if(typeof value==='object'){
      const blockType=str(value.type).toLowerCase()
      if(blockPosition&&blockType&&blockType!=='text')return
      if(NON_TEXT_BLOCK_TYPES.has(blockType))return
      if(truthyFlag(value.isError)||truthyFlag(value.is_error))return
      // 后端 harvest 包装：{_qijianHarvest:{level,query},result}
      const mark=value._qijianHarvest
      if(mark&&typeof mark==='object'){
        const level=levelOfLegacy({level:mark.level})==='L3'||/私密|亲密/.test(str(mark.query))?'L3':inheritedLevel
        walk(value.result,level);return
      }
      const hasText=!!strongBodyText(value)||!!legacyText(value)||(Array.isArray(value.text)&&value.text.some(v=>(typeof v==='string'&&v.trim())||strongBodyText(v)))||WEAK_BODY_FIELDS.some(f=>typeof value[f]==='string'&&value[f].trim())
        ||((levelOfLegacy(value)!=='L1'||inheritedLevel==='L3')&&Object.entries(value).some(([k,v])=>typeof v==='string'&&v.trim().length>=2&&['message','entry','memo','observation','info','record','log','journal','diary','insight','preference','trait','headline','caption','answer','prompt','event','story','data','response'].includes(k)))
      const hasCollectionKeys=COLLECTION_KEYS_PARSE.some(k=>value[k]!==undefined)
      // 信封（带集合/嵌套结果）自带的 text/summary 是说明不是记录，
      // 不与集合内记录重复导入；错误信封的说明更不是记忆。
      const hasCollection=hasCollectionKeys
        ||WRAPPER_KEYS_PARSE.some(k=>value[k]&&typeof value[k]==='object')
        ||(value.content&&typeof value.content==='object')||(value.result&&typeof value.result==='object')
      // 信封等级只看信封自身字段，不深扫集合条目——一条 L3 记录
      // 不把同批普通记录全染成 L3；信封自报 L3 才整批继承。
      const own=hasCollection
        ? levelOfLegacy(Object.fromEntries(Object.entries(value).filter(([k])=>
            ![...COLLECTION_KEYS_PARSE,...WRAPPER_KEYS_PARSE,'content','result'].includes(k))))
        : levelOfLegacy(value)
      const level=LEVEL_RANK[own]>LEVEL_RANK[inheritedLevel]?own:inheritedLevel
      // 文本块自带 error：块内文本不导入（P0-4），不照常当记忆。
      if((blockPosition||blockType==='text')&&blockErrorSignal(value))return
      // 错误信封（无正文/只有弱正文字段如 description/detail/
      // value/name/带集合）整份不导入；强正文记录自带 error
      // 字段是记录字段，不因它丢记录（与 assess 记录判定同口径）。
      const strongText=['text','content','memory','note','body','fact','statement','excerpt','snippet','quote']
        .some(f=>typeof value[f]==='string'&&value[f].trim())
      if(hasErrorSignal(value)&&(!strongText||hasCollection))return
      // 记录行只传信封继承等级：自身等级 push 内判定，拆行时
      // 正文私密行不把普通行整批染 L3。
      if(hasText&&!hasCollection)push(value,inheritedLevel)
      for(const key of COLLECTION_KEYS_PARSE)
        if(value[key]!==undefined)walk(value[key],level)
      for(const key of WRAPPER_KEYS_PARSE){
        if(value[key]&&typeof value[key]==='object')walk(value[key],level)
        else if(typeof value[key]==='string'&&(!hasText||hasCollectionKeys))walk(value[key],level)
      }
      // 形状驱动递归（原则收口）：不认集合/信封键名，任何对象数组/
      // 含正文嵌套对象都下钻继承等级；元数据以正文/等级/id/日期设门
      for(const [key,v] of Object.entries(value)){
        if(COLLECTION_KEYS_PARSE.includes(key)||WRAPPER_KEYS_PARSE.includes(key)
          ||key==='content'||key==='result'||key==='tags'||key==='labels')continue
        if(Array.isArray(v)&&v.some(x=>x&&typeof x==='object'))walk(v,level)
        else if(v&&typeof v==='object'
          &&(strongBodyText(v)||levelOfLegacy(v)!=='L1'||v.id||v.date||v.createdAt))
          walk(v,level)
      }
      // content 是 MCP 块数组/块对象（白名单位置），result 是嵌套
      // 结果；字符串已被 push 拆行消费，再走会整块+逐行双份。
      if(value.content&&typeof value.content==='object')walk(value.content,level,true)
      else if((!hasText||hasCollection)&&typeof value.content==='string')walk(value.content,level)
      if(value.result&&typeof value.result==='object')walk(value.result,level)
      else if((!hasText||hasCollection)&&typeof value.result==='string')walk(value.result,level)
    }
  }
  for(const r of results||[])walk(r)
  for(const record of records){const level=levelsByText.get(normText(record.text));if(LEVEL_RANK[level]>LEVEL_RANK[record.level])record.level=level}
  return records
}
// 导入计数按实际落 core 条数：解析出但被墓碑/rejected 拦截、或
// 落盘 scrub 掉的不算导入；噪声行解析阶段已剔。已在 core 里的
// 同条（重试导入）算落了——内容确实在库里，不因去重假报 0 条。
export function countLatentLanded(parsedRecords,coreState){
  const s=normalizeMemoryState(coreState)
  const byLegacy=new Set(s.records.map(r=>r.legacyId).filter(Boolean))
  const byId=new Set(s.records.map(r=>r.id))
  const texts=new Set(s.records.map(r=>normText(r.text)))
  let landed=0
  for(const row of parsedRecords||[]){
    const body=str(row?.text);if(!body)continue
    const titled=row.title?row.title+'：'+body:body
    if((row.id&&(byLegacy.has(String(row.id))||byId.has(String(row.id))))||
       texts.has(normText(body))||texts.has(normText(titled)))landed++
  }
  return landed
}
// Latent 全量导出完整性判据（fail-closed）：只有强肯定证据
// （信封 complete 为真/has_more 为假/总数与解析吻合/总页数=1）
// 且无任何反证才 complete。truncated:false、partial:false、
// next_cursor:null、count 吻合都是弱证据，单独不证明全量；
// count 是本批条数不是总数。字符串/数值形态的反证
// （has_more:'true'/1、omitted:'2'、error/warnings 非空等）与
// 原生形态同权。记录行里的 completed/error 不冒充信封字段。
export function assessLatentExport(raw){
  const reasons=[];let proof=false
  const extracted=parseLatentHarvest([raw]).length
  if(!extracted)reasons.push('导出返回 0 条有效内容')
  const totals=[];const counts=[]
  // 布尔/数值字符串形态与原生形态同权：has_more:'true'/1 是反证，
  // complete:'false'/0 是自报不完整，认不出的非空形态判不准。
  // 键名先 camelCase→snake_case 归一：isTruncated/hasNextPage/
  // nextPageToken/continuation/remainingCount/pageCount 等驼峰
  // 反证与蛇形同权，不因命名风格漏扫。
  const boolOf=v=>{
    if(v===true||v===1)return true
    if(v===false||v===0)return false
    if(typeof v==='number')return v!==0
    if(typeof v==='string'){
      const t=v.trim().toLowerCase()
      if(['true','yes','1'].includes(t))return true
      if(['false','no','0',''].includes(t))return false
    }
    return null
  }
  const numOf=v=>{
    if(typeof v==='number')return Number.isFinite(v)?v:null
    if(typeof v==='string'){const m=v.match(/^\s*(-?\d+(?:\.\d+)?)\s*(条|items?|records?|memories|results?|pages?)?\s*$/i);if(m)return Number(m[1])}
    return null
  }
  // 完整性字段判定单源：结构化信封与文本键值行共用，口径不双份。
  // 字段分类走 completenessKeyKind 语义模式（partialResults/
  // hasAdditionalPages/pageTotal/isCompleteExport/statusCode 等
  // 同义命名同权）。proofAllowed=false 时只认反证不认证明：
  // 证明力只限信封/meta/pagination/包装层，任意未知嵌套对象
  // （extra/settings 等）里的 complete/total 不冒充证明，
  // 但其中反证全域算数。
  const evaluateField=(key,v,k,proofAllowed=true)=>{
    const kind=completenessKeyKind(key)
    if(!kind)return
    const ambiguous=()=>{if(!isEmptySignal(v))reasons.push('导出完整性字段 '+k+' 形态无法确认，判不准')}
    const setProof=()=>{if(proofAllowed)proof=true}
    if(kind==='hasMore'){
      if(Array.isArray(v)){if(v.length)reasons.push('导出分页未取完（'+k+' 非空）');return}
      const b=boolOf(v)
      if(b===true)reasons.push('导出分页未取完（'+k+' 为真）')
      else if(b===false)setProof()
      else ambiguous()
    }
    else if(kind==='cursor'){
      // next_cursor=null 只是弱证据，单独不构成完整证明；
      // 游标 '0'/0 也可能是真游标，按未取处理不放行。
      const cursorEmpty=v===null||v===undefined||v===false
        ||(typeof v==='string'&&['','null','none','false'].includes(v.trim().toLowerCase()))
        ||(Array.isArray(v)&&!v.length)||(v&&typeof v==='object'&&!Object.keys(v).length)
      if(!cursorEmpty)reasons.push('导出带下一页游标（'+k+'）未取')
    }
    else if(kind==='truncation'){
      // partialResults/truncatedResults/incompleteResults/
      // resultsTruncated：布尔真、计数>0、数组非空都是反证；
      // 假/0/空是弱证据，单独不证明全量。
      if(Array.isArray(v)){if(v.length)reasons.push('导出被截断/不完整（'+k+' 非空）');return}
      const b=boolOf(v)
      if(b===true)reasons.push('导出被截断/不完整（'+k+' 为真）')
      else if(b===null)ambiguous()
    }
    else if(kind==='complete'){
      const b=boolOf(v)
      if(b===true)setProof()
      else if(b===false)reasons.push('导出自报不完整（'+k+' 为假）')
      else ambiguous()
    }
    else if(kind==='completionRate'){
      const b=boolOf(v)
      if(b===true&&typeof v!=='number')setProof()
      else if(b===false&&typeof v!=='number')reasons.push('导出自报不完整（'+k+' 为假）')
      else{
        const n=typeof v==='string'?numOf(v.replace(/%\s*$/,'')):numOf(v)
        if(n===null)ambiguous()
        else if(n>=100||n===1)setProof()
        else if(n>0&&n<100)reasons.push('导出完成度 '+k+'='+v+'，不完整')
        else ambiguous()
      }
    }
    else if(kind==='success'){
      const b=boolOf(v)
      if(b===false)reasons.push('导出自报失败（'+k+' 为假）')
      else if(b===null)ambiguous()
      // success:true 弱证据，不单独证明全量
    }
    else if(kind==='hasError'){
      const b=boolOf(v)
      if(b===true)reasons.push('导出工具返回错误（'+k+' 为真）')
      else if(b===null)ambiguous()
    }
    else if(kind==='total'){
      const n=numOf(v)
      // 总数吻合的证明力同样只限信封层；未知嵌套里的 total
      // 只作反证（对不上/矛盾），吻合不证明。
      if(n!==null)totals.push({n,proofAllowed});else ambiguous()
    }
    else if(kind==='count'){
      // count 是本批条数不是总数：不作完整证据、不遮蔽 total_count；
      // 与实际解析对不上说明有条目没解析出来，判不准。
      const n=numOf(v)
      if(n!==null)counts.push(n);else ambiguous()
    }
    else if(kind==='omitted'){
      if(!isEmptySignal(v))reasons.push('导出有省略/剩余条目（'+k+'），未取全')
    }
    else if(kind==='error'){
      if(!isEmptySignal(v))reasons.push('导出带'+(key.includes('warning')?'警告':'错误')+'信息（'+k+'），判不准是否全量')
    }
    else if(kind==='errorCode'){
      if(!isEmptySignal(v))reasons.push('导出带错误码（'+k+'），判不准是否全量')
    }
    else if(kind==='statusCode'){
      // statusCode/httpStatus：206 是 Partial Content 反证，
      // >=400 错误反证，2xx 只是弱证据不证明全量，
      // 其余（1xx/3xx/0/超范围）形态判不准。code:0 是常见
      // 成功约定，弱证据放行不误杀。
      const text=typeof v==='string'?v.trim():''
      const m=text.match(/^(\d{3})\b/)
      const n=typeof v==='number'?v:m?Number(m[1]):null
      if(n===null){
        if(/partial|incomplete|truncated|error|fail/i.test(text))
          reasons.push('导出状态码 '+k+'='+v+'，不完整')
        else if(!/^(ok|success|successful|complete|completed)$/i.test(text))ambiguous()
      }
      else if(n===206)reasons.push('导出状态码 206 Partial Content（'+k+'），只取了部分')
      else if(n>=400)reasons.push('导出状态码 '+n+'（'+k+'），工具返回错误')
      else if(n>=200&&n<300){/* 2xx 弱证据 */}
      else if(key==='code'&&n===0){/* code:0 成功约定，弱证据 */}
      else reasons.push('导出状态码 '+n+'（'+k+'）形态无法确认，判不准')
    }
    else if(kind==='totalPages'){
      const n=numOf(v)
      if(n!==null&&n>1)reasons.push('导出共 '+n+' 页，只取了第一页')
      else if(n===1)setProof()
      else ambiguous()
    }
    else if(kind==='page'){
      const n=numOf(v)
      if(n!==null&&n>1)reasons.push('导出返回的是第 '+n+' 页而非全量')
      else if(n===null)ambiguous()
    }
    else if(kind==='pageIndex'){
      const n=numOf(v)
      if(n!==null&&n>0)reasons.push('导出返回的是第 '+(n+1)+' 页而非全量')
      else if(n===null)ambiguous()
    }
    else if(kind==='status'){
      if(typeof v==='number'||(typeof v==='string'&&/^\d{3}\b/.test(v.trim())))
        evaluateField('status_code',v,k,proofAllowed)
      else if(typeof v==='string'
        &&/partial|incomplete|truncated|error|fail|pending|running|processing|timeout|unavailable|unfinished|not[_ ]complete|in[_ ]progress|queued|cancelled|canceled|aborted|interrupted|degraded|capped|overflow|exhausted|rate[_ ]limited|部分|不完整|截断|失败|进行中|未完成|已取消|中断/i.test(v))
        reasons.push('导出状态为 '+v+'，不完整')
    }
  }
  const scanText=(text,proofAllowed=true,depth=0)=>{
    const t=str(text);if(!t)return
    const parsed=parseMaybeJson(t)
    if(parsed&&typeof parsed==='object'){scan(parsed,0,'envelope',proofAllowed);return}
    // 前缀+JSON 文本：嵌入 JSON 整段扫（error/warning 信封也扫，
    // 不因不是记录形就漏掉文本里嵌的 error JSON），段外扫提示。
    const segments=extractEmbeddedJson(t)
    if(segments.length){
      let cursor=0
      for(const sg of segments){scanText(t.slice(cursor,sg.start),proofAllowed);scan(sg.value,0,'envelope',proofAllowed);cursor=sg.end}
      scanText(t.slice(cursor),proofAllowed);return
    }
    // 文本键值行与结构化字段同口径（驼峰/蛇形/markdown 粗体都认）；
    // description/title/summary 值里嵌的键值反证递归扫，但只认
    // 反证不认证明（元数据文本面不冒充信封证明）。
    for(const line of t.split(/\n+/)){
      const kv=parseTextKeyValue(line)
      if(!kv)continue
      if(TEXT_META_KEYS.has(normalizeKeyName(kv.key))){
        if(depth<3)scanText(String(kv.rawValue),false,depth+1)
        continue
      }
      evaluateField(normalizeKeyName(kv.key),kv.value,kv.key,proofAllowed)
    }
    if(/truncat|incomplete|partially complete|not all (results?|records?|memories)|已截断|内容截断|结果截断|被截断|partial results?|部分结果|部分导出|结果不完整|未全部(导出|取回|显示)|尚未全部/i.test(t))reasons.push('导出文本带截断标记')
    if(/(omitted|remaining|skipped|excluded|missing)(_count|Count)?\s*[:：=]?\s*[1-9]\d*/i.test(t)
      ||/(省略|遗漏|剩余|未包含|未显示)\s*[1-9]\d*\s*条/.test(t))reasons.push('导出文本提示有省略/剩余条目')
    if(/^(error|failed|failure|exception)\b/im.test(t)||/(工具|调用|导出|检索).{0,6}(失败|出错)/.test(t))reasons.push('导出文本带错误提示')
    if(/^(warning|警告)\b\s*[:：]/im.test(t))reasons.push('导出文本带警告提示')
    const showing=t.match(/(?:showing|displaying|显示|展示)\s*(?:first\s*|前\s*)?(\d+)\s*(?:of|\/\s*共?|共|，共)\s*(\d+)/i)
    if(showing&&Number(showing[1])<Number(showing[2]))reasons.push('导出只显示 '+showing[1]+'/'+showing[2]+' 条')
    if(proofAllowed&&showing&&Number(showing[1])>=Number(showing[2])&&Number(showing[2])>0)proof=true
    const page=t.match(/第\s*(\d+)\s*页\s*[/／共，,]\s*(?:共\s*)?(\d+)\s*页/)
      ||t.match(/page\s*(\d+)\s*(?:of|\/)\s*(\d+)/i)
    if(page&&Number(page[2])>1)reasons.push('导出是分页结果（第 '+page[1]+'/'+page[2]+' 页）')
    if(proofAllowed&&page&&Number(page[2])===1&&Number(page[1])===1)proof=true
    if(/还有更多|更多(结果|页面|记录)未|未取完|未显示完|剩余未取|分页未取完|more (results?|pages?|records?) (available|remain|exist)|additional (results?|pages?|records?|pages? (exist|available))|next page (available|exists)/i.test(t))
      reasons.push('导出文本提示还有更多内容')
    const httpCode=t.match(/\bhttp\s*[:：]?\s*(\d{3})\b/i)
    if(httpCode&&(Number(httpCode[1])===206||Number(httpCode[1])>=400))
      reasons.push('导出文本带 HTTP 状态码 '+httpCode[1]+'，不完整')
    for(const m of t.matchAll(/(?:共|total(?: count| of)?\s*[:：=]?)\s*(\d+)\s*(?:条|memories|records?|results?)/gi))
      totals.push({n:Number(m[1]),proofAllowed})
  }
  const COLLECTION_KEYS=['records','items','results','memories','facts','unresolved','notes','threads','recent','entries','rows','memory_records','recent_memories','search_results','all_memories','memory_list','record_list']
  const WRAPPER_KEYS=['content','result','structured_content','data','output','payload','response']
  const META_KEYS=['pagination','meta','metadata','page_info','export','status_info','paging','page_meta','export_meta']
  const isRecordLike=value=>{
    const keys=Object.keys(value).map(normalizeKeyName)
    // 带集合/包装才是信封；meta/metadata/pagination 不把记录升级
    // 成信封——记录带 meta:{complete:true} 绝不冒充完整证据。
    if(keys.some(k=>COLLECTION_KEYS.includes(k)||WRAPPER_KEYS.includes(k)))return false
    return [...BODY_FIELDS,'title'].some(k=>typeof value[k]==='string'&&value[k].trim())
      ||(value.id!==undefined&&keys.some(k=>['level','privacy','category','scope','lifecycle','state'].includes(k)))
  }
  // context: envelope 信封/包装层 / meta meta/pagination 层
  // / collection 集合（条目是记录）/ block content 块位置。
  // 证明力只限信封/meta/pagination/包装层：未知嵌套对象
  // （extra/settings 等）、集合条目、文本块自带字段一律
  // proofAllowed=false，只认反证不认证明；反证全域算数，
  // 记录行自身字段除外（completed/error 是记录字段）。
  const scan=(value,depth,context,proofAllowed=true)=>{
    if(value===null||value===undefined||depth>10)return
    if(typeof value==='string'){
      if(context==='collection')scanText(value,false)
      else scanText(value,proofAllowed)
      return
    }
    if(Array.isArray(value)){
      for(const v of value)scan(v,depth+1,context,proofAllowed)
      return
    }
    if(typeof value!=='object')return
    const keys=Object.keys(value).map(normalizeKeyName)
    const hasCollection=keys.some(k=>COLLECTION_KEYS.includes(k)||WRAPPER_KEYS.includes(k))
    const blockType=str(value.type).toLowerCase().replace(/-/g,'_')
    if(blockType==='error'||truthyFlag(value.isError)||truthyFlag(value.is_error)
      ||truthyFlag(value.hasError)||truthyFlag(value.has_error)){
      reasons.push('导出工具返回错误');return
    }
    // 块白名单：content 位置只认 text/无 type，未知块类型判不准；
    // 已知非文本块（image_url/embedded_resource/refusal 等）任何
    // 位置都判不准，其中内容未解析不能证明全量。
    if((context==='block'&&blockType&&blockType!=='text')||NON_TEXT_BLOCK_TYPES.has(blockType)){
      reasons.push('导出含非文本块（'+blockType+'），其中内容未解析，判不准是否全量');return
    }
    if((blockType==='text'||context==='block')&&blockErrorSignal(value)){
      reasons.push('导出文本块带错误信息（meta/annotations），判不准是否全量');return
    }
    if(blockType==='text'||context==='block'){
      // 文本块：文本本身是主载荷（可带完整性键值行/JSON 信封）；
      // 块上自带字段（error/warning/complete/meta 等）不冒充
      // 信封证明，但 error 等反证全域算数（P0-4）。
      for(const [k,v] of Object.entries(value)){
        const key=normalizeKeyName(k)
        if(key==='type')continue
        if((key==='text'||key==='content')&&typeof v==='string'){scanText(v,proofAllowed);continue}
        if(TEXT_META_KEYS.has(key)&&typeof v==='string'){scanText(v,false);continue}
        evaluateField(key,v,k,false)
        if(COLLECTION_KEYS.includes(key))scan(v,depth+1,'collection',false)
        else if(META_KEYS.includes(key))scan(v,depth+1,'meta',false)
        else if(WRAPPER_KEYS.includes(key))scan(v,depth+1,'envelope',false)
        else if(v&&typeof v==='object')scan(v,depth+1,'envelope',false)
        else if(typeof v==='string'&&!completenessKeyKind(key)){
          const parsed=parseMaybeJson(v)
          if(parsed&&typeof parsed==='object')scan(parsed,depth+1,'envelope',false)
          else if(![...BODY_FIELDS,'title'].includes(k))scanText(v,false)
        }
      }
      return
    }
    // 记录行判定优先于深度：顶层单条/集合条目/带 meta 的记录里
    // completed/error/meta 都是记录字段，绝不冒充信封证据，
    // 也不算反证。
    if(!hasCollection&&isRecordLike(value))return
    for(const [k,v] of Object.entries(value)){
      const key=normalizeKeyName(k)
      evaluateField(key,v,k,proofAllowed)
      if(COLLECTION_KEYS.includes(key))scan(v,depth+1,'collection',false)
      else if(key==='content')scan(v,depth+1,'block',proofAllowed)
      else if(META_KEYS.includes(key)){
        // meta/pagination 只在带集合的信封上才有证明力；
        // meta 内再嵌 meta/pagination 保持同一证明力，
        // 未知层里进来的 meta 证明力已是 false 不复活。
        const metaProof=context==='meta'?proofAllowed:proofAllowed&&hasCollection
        if(typeof v==='string'){
          const parsedMeta=parseMaybeJson(v)
          if(parsedMeta&&typeof parsedMeta==='object')scan(parsedMeta,depth+1,'meta',metaProof)
          else scanText(v,metaProof)
        }
        else scan(v,depth+1,'meta',metaProof)
      }
      else if(WRAPPER_KEYS.includes(key)){
        if(typeof v==='string')scanText(v,proofAllowed)
        else scan(v,depth+1,'envelope',proofAllowed)
      }
      else if(v&&typeof v==='object')scan(v,depth+1,'envelope',false)
      else if(typeof v==='string'&&!completenessKeyKind(key)){
        const parsed=parseMaybeJson(v)
        if(parsed&&typeof parsed==='object')scan(parsed,depth+1,'envelope',false)
        else if(TEXT_META_KEYS.has(key))scanText(v,false)
        else if(![...BODY_FIELDS,'title','type'].includes(k))scanText(v,false)
      }
    }
  }
  scan(raw,0,'envelope')
  const total=totals.length?totals[0].n:null
  if(totals.length){
    const values=[...new Set(totals.map(t=>t.n))]
    if(values.length>1)reasons.push('导出多个总数互相矛盾（'+values.join('/')+'），判不准')
    else if(total>extracted)reasons.push('导出总数 '+total+' 条，实际解析 '+extracted+' 条，未取全')
    // 总数吻合只在信封/meta/包装层才证明；未知嵌套里的 total
    // 吻合不证明（只在对不上时作反证，上面已处理）。
    else if(total===extracted&&extracted>0&&totals.some(t=>t.proofAllowed))proof=true
    else if(total<extracted)reasons.push('导出总数 '+total+' 与解析条数 '+extracted+' 对不上，判不准')
  }
  for(const n of counts)
    if(n!==extracted)reasons.push('导出本批条数 count='+n+' 与实际解析 '+extracted+' 条对不上，判不准')
  if(!proof&&!reasons.length)reasons.push('导出无强完整性证据（complete/has_more=false/总数吻合），判不准是否全量')
  return{complete:proof&&!reasons.length&&extracted>0,reasons:[...new Set(reasons)],extracted,total}
}
// 8 工具定义（判断权在助手）
export const MEMORY_TOOLS=[
 {name:'memory_session_start',description:'换窗召回全量：未回便条、未解决清单、上次线索、最近记录（封顶展开，余量明示）。开场先看。',parameters:{type:'object',properties:{},additionalProperties:false}},
 {name:'memory_search',description:'检索自己的记忆（默认 source=memory；问现在只返当前，问以前带 history=true）。命中带 anchor，anchor=null 表示没有原话定位。需要查普通聊天原话时用 source=chat + query（支持时间与数字检索）；按原话锚点翻阅用 source=chat + conversationId + messageId，长原话用返回的 nextOffset 续读。找不到/不可见如实说，不冒称读到了。',parameters:{type:'object',properties:{query:{type:'string'},history:{type:'boolean'},source:{type:'string',enum:['memory','chat']},conversationId:{type:'string'},messageId:{type:'string'},offset:{type:'number'},limit:{type:'number'}},additionalProperties:false}},
 {name:'memory_append',description:'你判断值得记时自己写回：正文+当下状态。不要记评语。系统自动挂本轮原话锚点，不用你传。回便条时带 noteId，text 写回话。',parameters:{type:'object',properties:{text:{type:'string'},currentState:{type:'string'},level:{type:'string',enum:['L1','L2','L3']},noteId:{type:'string'}},required:['text'],additionalProperties:false}},
 {name:'memory_supersede',description:'事实变了：新记录取代旧的，留变迁链。系统自动挂本轮原话锚点。',parameters:{type:'object',properties:{id:{type:'string'},text:{type:'string'},currentState:{type:'string'},reason:{type:'string'}},required:['id','text'],additionalProperties:false}},
 {name:'memory_correct',description:'记错了：给 text 更正，只给 reason 撤回。系统自动挂本轮原话锚点。',parameters:{type:'object',properties:{id:{type:'string'},text:{type:'string'},reason:{type:'string'}},required:['id'],additionalProperties:false}},
 {name:'memory_cleanup',description:'清理：默认进回收站；destroy=true 永久销毁且永不复活（需用户确认）。',parameters:{type:'object',properties:{id:{type:'string'},destroy:{type:'boolean'}},required:['id'],additionalProperties:false}},
 {name:'memory_unresolved',description:'未解决清单你自己记自己划：action=add/close/list。悬着没完的事记，完了划。私密事项带 level=L3。',parameters:{type:'object',properties:{action:{type:'string',enum:['add','close','list']},text:{type:'string'},id:{type:'string'},level:{type:'string',enum:['L1','L2','L3']}},required:['action'],additionalProperties:false}},
 {name:'memory_thread_close',description:'会话收尾：记下聊到哪、什么状态，下次开场带回。私密线索带 level=L3。',parameters:{type:'object',properties:{text:{type:'string'},level:{type:'string',enum:['L1','L2','L3']}},required:['text'],additionalProperties:false}},
]
// ctx: {by,allowL3,destroyConfirmed,anchor:{conversationId,messageId},
// identityCard}。anchor 由执行上下文注入（本轮会话+用户原话），模型
// 传的 anchor 一律不认；取不到时记录 anchor=null 且结果如实标注。
// 旧称呼提议已退役；兼容旧请求但不修改旧身份资料。
export function runMemoryTool(state,name,args={},ctx={}){
  const allowL3=ctx.allowL3===true // 默认不带 L3，只有明确私密回合才传 true
  const anchor=normalizeAnchor(ctx.anchor)
  // 读权限与写入密级独立：合法私密回合的产物强制 L3，不能靠模型自己填。
  const protectedWrite=ctx.privateTurn===true||allowL3
  const denied=()=>({state:normalizeMemoryState(state),result:{saved:false,error:'记忆不存在或本轮不可操作'}})
  if(!allowL3&&['memory_supersede','memory_correct','memory_cleanup','memory_append','memory_unresolved'].includes(name)){
    const source=normalizeMemoryState(state)
    const record=source.records.find(r=>r.id===args.id)
    if(record?.level==='L3'&&['memory_supersede','memory_correct','memory_cleanup'].includes(name))return denied()
    if(name==='memory_append'&&args.noteId&&source.notes.some(n=>n.id===args.noteId&&n.level==='L3'))return denied()
    if(name==='memory_unresolved'&&source.unresolved.some(u=>u.level==='L3'&&
      (args.action==='close'&&(u.id===args.id||u.text===str(args.text))||args.action==='add'&&u.status==='open'&&u.text===stripPrivateMarkersInText(str(args.text)))))return denied()
  }
  // Older cached model schemas may still supply this retired argument. Do not
  // mutate archived identity data; normal memory writes remain available.
  const retiredProposal = str(args.proposeCallName)?{proposalSaved:false,proposalNote:'称呼提议功能已停用'}:{}
  switch(name){
    case 'memory_session_start':return{state:normalizeMemoryState(state),result:sessionStartContext(state,{allowL3})}
    case 'memory_search':{
      const s=normalizeMemoryState(state)
      if(args.source==='chat')return{state:s,result:typeof ctx.readHistory==='function'?ctx.readHistory(args):{ok:false,error:'本轮没有可用原话读取通道'}}
      if(args.source!==undefined&&args.source!=='memory'||args.conversationId||args.messageId||!str(args.query))
        return{state:s,result:{ok:false,error:'查询记忆需提供 query；查普通原话用 source=chat'}}
      return{state:s,result:rankRecords(s,[args.query],{includeHistory:!!args.history,allowL3,vectorScores:ctx.vectorScores})[0]}
    }
    case 'memory_append':{let st=state
      if(args.noteId){const r=replyNote(st,args.noteId,{reply:args.text,applied:true,...(protectedWrite?{level:'L3'}:{})});return{state:r.state,result:{saved:!!r.note,noteReplied:!!r.note,...retiredProposal}}}
      const {proposeCallName:_drop,anchor:_modelAnchor,...rest}=args
      const r=appendRecord(st,{...rest,by:ctx.by,anchor,...(protectedWrite?{level:'L3'}:{})})
      if(r.deduped&&r.record?.level==='L3'&&!allowL3&&normalizeMemoryState(state).records.some(old=>old.id===r.record.id&&old.level==='L3'))return denied()
      return{state:r.state,result:r.record?{id:r.record.id,saved:true,deduped:!!r.deduped,anchor:r.record.anchor||null,...(r.record.anchor?{}:{anchorNote:'本轮取不到原话锚点，这条没有锚点'}),...retiredProposal}:{saved:false,rejected:r.rejected,...retiredProposal}}}
    case 'memory_supersede':{const r=supersedeRecord(state,args.id,{...args,anchor,...(protectedWrite?{level:'L3'}:{})});return{state:r.state,result:r.record?{id:r.record.id,saved:!r.unchanged,unchanged:!!r.unchanged,anchor:r.record.anchor||null}:{saved:false,rejected:r.rejected}}}
    case 'memory_correct':{const r=correctRecord(state,args.id,{...args,anchor,...(protectedWrite?{level:'L3'}:{})});return{state:r.state,result:{saved:!!r.record&&!r.unchanged,unchanged:!!r.unchanged,anchor:r.record?.anchor||null}}}
    case 'memory_cleanup':{if(args.destroy&&!ctx.destroyConfirmed)return{state:normalizeMemoryState(state),result:{saved:false,needsConfirmation:true}}
      const r=cleanupRecord(state,args.id,{destroy:!!args.destroy});return{state:r.state,result:{saved:!!r.removed,destroyed:!!r.destroyed}}}
    case 'memory_unresolved':{const r=unresolvedOp(state,{...args,by:ctx.by,...(protectedWrite?{level:'L3'}:{})});const items=r.items?r.items.filter(u=>allowL3||u.level!=='L3'):null;return{state:r.state,result:items||(r.item?.level==='L3'&&!allowL3?{saved:!!r.item}:r.item)}}
    case 'memory_thread_close':{const r=threadClose(state,{...args,...(protectedWrite?{level:'L3'}:{})});return{state:r.state,result:{id:r.thread.id,saved:true,...retiredProposal}}}
    default:throw new Error('未知记忆工具 '+name)
  }
}
