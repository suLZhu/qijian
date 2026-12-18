import {useEffect,useId,useState,type CSSProperties} from 'react'
import {configurePulse,PULSE_EVENT,pulseActivityCounts,readPulse,type PulseState,type PulseTrace} from './autonomyPulse.mjs'
import {EMOTION_UPDATED,readLatestEmotionEntry,readRecentTurnEmotions,type RecentTurnEmotion} from './emotionStore.mjs'
import {EMOTION_FACES,EMOTION_TAGS,EMOTION_DECAY_MS,decayedEmotion,type EmotionState,type EmotionTag} from './emotionState.mjs'
import {LIFE_EVENT,readLife} from './autonomyLife.mjs'
import {readLatestDreamNote,type DreamNote} from './dreamStore.mjs'
import {configureHomePhraseDeck,PULSE_SURFACE_EVENT,readPulseSurface,readPulseThreads} from './pulseSurfaces.mjs'
import {HOME_PHRASE_REFRESH_DAYS,normalizeHomePhrases,type HomePhraseDeck} from './homePhrases.mjs'
import {SoftSelect} from './SoftSelect'
import {TimeSelect} from './TimeSelect'
import {loadChatInjection} from './chatInjectionPrefs.mjs'
import {fetchMemoryRecordsWithin} from './memoryPages.mjs'
import {IconMoon,QjChevron} from './icons'
import './PhoneMoodDashboard.css'

const HOUR=3_600_000
const DAY=24*HOUR
const drives={missing:'想念值',sharing:'分享欲',curiosity:'探索欲',moodSwing:'小情绪'} as const
const lifeDrives=[
 {key:'care',label:'牵挂',desc:['安安静静的','偶尔想起你','想知道你忙完了没有','惦记着，想找你说话','牵挂得很，想现在就见到你']},
 {key:'jealousy',label:'醋意',desc:['一点醋意都没有','有一点点','刷别的比陪他久，有一点','吃醋了，想把你抢回来','醋意上头，要哄']},
 {key:'control',label:'控制欲',desc:['完全放任你','晚安查岗时才会冒头','想管管你的作息','想锁你应用了','执法欲很强，别惹他']},
 {key:'curiosity',label:'探索欲',desc:['只想待在栖间','有点想出去看看','想去论坛逛逛','想去发个帖试试','探索欲爆棚，拦不住']},
] as const
const dots=(v:number)=>Math.max(0,Math.min(5,Math.round(v/20)))
const actions={status:'主页状态',moment:'旧动态',game:'小游戏邀请',message:'主动私聊',call:'模拟来电'} as const
const weather:Record<EmotionTag,string>={
  悸动:'心口有微光',渴慕:'候着一阵暖风',撩拨:'晴风来闹',沉溺:'陷进柔软云层',
  偏爱:'窗边暖晴',妒意:'云边有点酸',委屈:'屋檐下有点小雨',嗔怒:'风有一点急',
  戏谑:'风里藏着笑',雀跃:'晴得想奔跑',思念:'有一点点想你',平淡:'日光刚刚好',
  害羞:'晚霞爬上脸颊',无奈:'云朵摊了摊手',疑惑:'雾里有个问号',坏笑:'风里藏着小把戏',困倦:'月亮催着打哈欠',
}
const clock=(at:number)=>new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
const stamp=(at:number)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const percent=(n:number)=>({'--mood-value':n+'%'} as CSSProperties)

function usePulse(person:string){
  const [snapshot,setSnapshot]=useState(()=>({person,state:readPulse(person)}))
  useEffect(()=>{
    const refresh=()=>setSnapshot({person,state:readPulse(person)})
    const change=(event:Event)=>{if((event as CustomEvent).detail?.assistantId===person)refresh()}
    refresh()
    window.addEventListener(PULSE_EVENT,change)
    window.addEventListener('storage',refresh)
    return()=>{window.removeEventListener(PULSE_EVENT,change);window.removeEventListener('storage',refresh)}
  },[person])
  return snapshot.person===person?snapshot.state:readPulse(person)
}

export function MoodPulseControls({person}:{person:string}){
  const pulse=usePulse(person)
  const [error,setError]=useState('')
  const [phraseDeck,setPhraseDeck]=useState(()=>normalizeHomePhrases(readPulseSurface(person).phrases))
  useEffect(()=>{
    const refresh=()=>setPhraseDeck(normalizeHomePhrases(readPulseSurface(person).phrases))
    const change=(event:Event)=>{if((event as CustomEvent).detail===person)refresh()}
    refresh()
    window.addEventListener(PULSE_SURFACE_EVENT,change)
    window.addEventListener('storage',refresh)
    return()=>{window.removeEventListener(PULSE_SURFACE_EVENT,change);window.removeEventListener('storage',refresh)}
  },[person])
  function setPhraseSettings(settings:Partial<Pick<HomePhraseDeck,'enabled'|'refreshDays'>>){
    setError(configureHomePhraseDeck(person,settings)?'':'未能保存主页短语设置，请重试。')
  }
  function configure(patch:{enabled?:boolean;allowMessages?:boolean;allowCalls?:boolean;quietStart?:string;quietEnd?:string;dailyMessageCap?:number}){
    try{
      const stored=configurePulse(person,patch)
      setError(Object.entries(patch).every(([key,value])=>stored[key as keyof typeof patch]===value)?'':'未能保存自主生活设置，请重试。')
    }catch{setError('未能保存自主生活设置，请重试。')}
  }
  return <div className="phone-mood-controls">
    <label className="qj-switch-row"><span className="qj-switch-row-label">自主生活</span><input type="checkbox" className="ui-switch" checked={pulse.enabled} onChange={e=>configure({enabled:e.target.checked})}/></label>
    <label className="qj-switch-row"><span className="qj-switch-row-label">允许主动发消息</span><input type="checkbox" className="ui-switch" checked={pulse.allowMessages} onChange={e=>configure({allowMessages:e.target.checked})}/></label>
    <label className="qj-switch-row"><span className="qj-switch-row-label">允许应用内模拟来电</span><input type="checkbox" className="ui-switch" checked={pulse.allowCalls} onChange={e=>configure({allowCalls:e.target.checked})}/></label>
    <p>情绪分数仅供参考。巡检时可能调用当前助手模型，即使最后没有发消息也可能消耗 Token。</p>
    <div className="qj-field-row"><span className="qj-field-row-label">免打扰开始</span><TimeSelect label="免打扰开始" value={pulse.quietStart} onChange={quietStart=>configure({quietStart})}/></div>
    <div className="qj-field-row"><span className="qj-field-row-label">免打扰结束</span><TimeSelect label="免打扰结束" value={pulse.quietEnd} onChange={quietEnd=>configure({quietEnd})}/></div>
    <label className="qj-field-row"><span className="qj-field-row-label">每日主动消息上限</span><input type="number" min={0} max={200} value={pulse.dailyMessageCap??30} onChange={e=>configure({dailyMessageCap:Number(e.target.value)})}/></label>
    <p>边界由你划，闸内他自己定闹钟、自己探索、自己查岗。免打扰起止相同表示不免打扰。</p>
    <label className="qj-switch-row"><span className="qj-switch-row-label">自动更新主页短语</span><input type="checkbox" className="ui-switch" checked={phraseDeck.enabled} onChange={e=>setPhraseSettings({enabled:e.target.checked})}/></label>
    {phraseDeck.enabled&&<div className="phone-mood-phrase-settings">
      <div className="qj-field-row"><span className="qj-field-row-label">换批间隔</span>
      <SoftSelect ariaLabel="主页短语换批间隔" value={String(phraseDeck.refreshDays)}
        options={HOME_PHRASE_REFRESH_DAYS.map(days=>({value:String(days),label:'每 '+days+' 天换一批'}))}
        onChange={days=>setPhraseSettings({refreshDays:Number(days)})}/></div>
      <p>每批 6–12 条，每两小时本地换一句，不消耗 Token。生成新一批时使用当前助手模型。</p>
    </div>}
    {error&&<p role="alert">{error}</p>}
  </div>
}

function useMoodEvidence(person:string){
  const [evidence,setEvidence]=useState<{person:string;latest:{state:EmotionState;turnOrder:number}|null;rows:RecentTurnEmotion[];note:DreamNote|null;failed:boolean}>()
  const [threadEvidence,setThreadEvidence]=useState(()=>({person,rows:readPulseThreads(person)}))
  useEffect(()=>{
    let stopped=false,sequence=0
    const run=async()=>{
      const request=++sequence
      const [latest,history,dream,records]=await Promise.allSettled([
        readLatestEmotionEntry(person),readRecentTurnEmotions(person,Math.max(0,Date.now()-7*DAY)),
        readLatestDreamNote(person),fetchMemoryRecordsWithin(person,'active',{timeoutMs:800}),
      ])
      if(stopped||request!==sequence)return
      const note=dream.status==='fulfilled'?dream.value:null
      setThreadEvidence({person,rows:readPulseThreads(person,undefined,records.status==='fulfilled'?records.value:[])})
      setEvidence({person,latest:latest.status==='fulfilled'?latest.value:null,rows:history.status==='fulfilled'?history.value:[],note,failed:latest.status==='rejected'||history.status==='rejected'})
    }
    const refresh=()=>void run()
    const signal=(event:Event)=>{if((event as CustomEvent).detail===person)void run()}
    refresh()
    window.addEventListener(EMOTION_UPDATED,signal)
    window.addEventListener('storage',refresh)
    window.addEventListener('focus',refresh)
    return()=>{stopped=true;window.removeEventListener(EMOTION_UPDATED,signal);window.removeEventListener('storage',refresh);window.removeEventListener('focus',refresh)}
  },[person])
  return {evidence:evidence?.person===person?evidence:undefined,threads:threadEvidence.person===person?threadEvidence.rows:[]}
}

function MoodChart({samples,span,now}:{samples:RecentTurnEmotion[];span:number;now:number}){
  if(!samples.length)return <p className="phone-mood-muted" role="status">这段时间还没有情绪记录。</p>
  // Time is a real axis; an empty interval is not silently filled with invented observations.
  const points=samples.slice(0,120).reverse().map(row=>({
    x:8+304*Math.max(0,Math.min(1,(row.at-now+span)/span)),y:61-11*(row.state.emotionIntensity-1),
  }))
  return <figure className="phone-mood-chart">
    <svg viewBox="0 0 320 70" aria-hidden="true">
      <path className="phone-mood-chart-guide" d="M8 17H312 M8 39H312 M8 61H312"/>
      <polyline className="phone-mood-chart-trend" points={points.map(row=>row.x+','+row.y).join(' ')}/>
      {points.map((row,i)=><circle key={i} cx={row.x} cy={row.y} r={2.2}/>)}
    </svg>
    <figcaption><span>{span===DAY?'24 小时前':'7 天前'}</span><span>{samples.length} 条记录 · 最新强度 {samples[0].state.emotionIntensity}/5</span><span>现在</span></figcaption>
  </figure>
}

function timelineText(entry:PulseTrace){
  const label=entry.dominant?drives[entry.dominant]:undefined
  const delta=entry.delta?(' '+(entry.delta>0?'+':'')+entry.delta):''
  switch(entry.kind){
    case 'quiet': return '静默巡检，未调用模型'
    case 'scored': return label?label+delta+'，已记录本地波动':'记录本地波动'
    case 'decision': return '醒来看看有没有想做的事'
    case 'action': return entry.action?'完成'+actions[entry.action]:'完成一次自主动作'
    case 'silent': return '这次没有发出新动静'
    case 'failed': return '本次动作未完成'
    case 'relief': return '聊过以后，想念和分享欲慢慢回落'
  }
}
function pulseWindow(pulse:PulseState){
  if(!pulse.enabled)return '暂停巡检'
  if(!pulse.windowStart||!pulse.windowEnd)return '准备计算下次巡检窗口'
  if(pulse.windowEnd<=Date.now())return '等待应用恢复巡检'
  return '预计 '+stamp(pulse.windowStart)+' 至 '+stamp(pulse.windowEnd)
}
function pulseZone(person:string){
  try{return loadChatInjection(person,JSON.parse(localStorage.getItem('ai-home.timeZone')||'""')).timeZone}catch{return undefined}
}

export function PhoneMoodDashboard({person,name}:{person:string;name?:string}){
  const [life,setLife]=useState(()=>readLife(person))
  useEffect(()=>{const r=()=>setLife(readLife(person));r();window.addEventListener(LIFE_EVENT,r);window.addEventListener('storage',r);return()=>{window.removeEventListener(LIFE_EVENT,r);window.removeEventListener('storage',r)}},[person])
  const baseId=useId()
  const pulse=usePulse(person)
  const {evidence,threads}=useMoodEvidence(person)
  const [range,setRange]=useState<1|7>(1)
  const [,setClock]=useState(Date.now)
  const now=Date.now()
  const lastEntry=evidence?.latest
  useEffect(()=>{
    const refresh=()=>setClock(Date.now())
    refresh()
    const interval=setInterval(refresh,60_000)
    window.addEventListener('focus',refresh)
    return()=>{clearInterval(interval);window.removeEventListener('focus',refresh)}
  },[person,lastEntry])
  const span=range*DAY
  const samples=(evidence?.rows||[]).filter(row=>row.at>now-span&&row.at<=now)
  const counts=samples.reduce<Partial<Record<EmotionTag,number>>>((memo,row)=>{
    const key=row.state.primaryEmotion;memo[key]=(memo[key]||0)+1;return memo
  },{})
  const timedOut=Boolean(lastEntry&&now-lastEntry.turnOrder>EMOTION_DECAY_MS)
  const latest=lastEntry?decayedEmotion(lastEntry.state,lastEntry.turnOrder,now):null
  const countsToday=pulseActivityCounts(pulse,pulseZone(person),now)
  return <article className="phone-mood-dashboard phone-open-widget" aria-label="内心晴雨表">
    <section className="phone-mood-section phone-mood-weather phone-mood-card" aria-labelledby={baseId+'weather'}>
      <div className="phone-mood-face">
        <span className="phone-mood-emoji" aria-hidden="true">{latest?EMOTION_FACES[latest.primaryEmotion]||'🙂':'🙂'}</span>
        <div>{name&&<div className="phone-mood-name">{name}</div>}
        <h2 id={baseId+'weather'}>{latest?latest.primaryEmotion+(latest.secondaryEmotion?' · '+latest.secondaryEmotion:'')+' · '+weather[latest.primaryEmotion]:'等一缕新心情'}</h2></div>
      </div>
      <p className="phone-mood-quote">{latest?.innerPhrase?'“'+latest.innerPhrase+'”':timedOut?'上一条心情已经回落，原记录仍在下方。':(!evidence?'正在翻看情绪记录…':evidence.failed?'暂时读不到情绪记录。':'还没有可以展示的内心独白。')}</p>
      <details className="phone-mood-details">
        <summary><span className="qj-disclosure-label">这几天的情绪记录</span><QjChevron/></summary>
        <div className="phone-mood-range" role="group" aria-label="情绪记录范围">
          <button type="button" aria-pressed={range===1} onClick={()=>setRange(1)}>24 小时</button>
          <button type="button" aria-pressed={range===7} onClick={()=>setRange(7)}>7 天</button>
        </div>
        <MoodChart samples={samples} span={span} now={now}/>
        {samples.length>0&&<dl className="phone-mood-distribution" aria-label="17 维主情绪占比">
          {EMOTION_TAGS.map(tag=>{
            const ratio=Math.round((counts[tag]||0)/samples.length*100)
            return <div key={tag}><dt>{tag}</dt><dd><span className="phone-mood-track" aria-hidden="true"><i style={percent(ratio)}/></span><small>{ratio}%</small></dd></div>
          })}
        </dl>}
      </details>
    </section>

    <section className="phone-mood-section phone-mood-card" aria-labelledby={baseId+'pulse'}>
      <h3 id={baseId+'pulse'}>他心里惦记着</h3>
      <div className="phone-mood-drives">
        {lifeDrives.map(d=>{
          const value=Math.round(d.key==='curiosity'?pulse.drives.curiosity:life.drives[d.key])
          const n=dots(value)
          return <div className="phone-mood-drive" key={d.key}>
            <span><span className="phone-mood-drive-label">{d.label}</span><small className="phone-mood-muted">{d.desc[Math.min(4,n)]}</small></span>
            <span className="phone-mood-dots" role="progressbar" aria-label={d.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={d.desc[Math.min(4,n)]}>
              {[0,1,2,3,4].map(i=><i key={i} data-on={i<n||undefined}>●</i>)}
            </span>
          </div>
        })}
      </div>
      <details className="phone-mood-details">
        <summary><span className="qj-disclosure-label">巡检窗口与设置</span><QjChevron/></summary>
        <p>{pulseWindow(pulse)}</p>
        <p>今日动作：{(Object.keys(actions) as (keyof typeof actions)[]).map(key=>actions[key]+' '+countsToday[key]).join(' · ')}</p>
        <MoodPulseControls person={person}/>
      </details>
    </section>

    <section className="phone-mood-section phone-mood-card" aria-labelledby={baseId+'trace'}>
      <h3 id={baseId+'trace'}>起心动念</h3>
      {(life.traces.length||pulse.trace.length)?<ol className="phone-mood-timeline">
        {[...life.traces.map((t:any)=>({at:t.at,text:t.text})),...pulse.trace.map(e=>({at:e.at,text:timelineText(e)}))].sort((a,b)=>b.at-a.at).slice(0,10).map((entry,i)=><li key={entry.at+':'+i}><time dateTime={new Date(entry.at).toISOString()} title={stamp(entry.at)}>{clock(entry.at)}</time><span>{entry.text}</span></li>)}
      </ol>:<p className="phone-mood-muted">还没有自主生活轨迹。</p>}
      <details className="phone-mood-details phone-mood-dream">
        <summary><IconMoon size={16}/><span className="qj-disclosure-label">梦境余韵</span><QjChevron/></summary>
        {evidence?.note?<><time dateTime={new Date(evidence.note.createdAt).toISOString()}>{stamp(evidence.note.createdAt)} · 梦境非现实记录</time><p>{evidence.note.summary||evidence.note.monologue||'这段梦还没有摘要。'}</p></>:<p>暂时没有梦境回响。</p>}
      </details>
    </section>
    <section className="phone-mood-section phone-mood-card" aria-labelledby={baseId+'threads'}>
      <h3 id={baseId+'threads'}>未完线头</h3>
      {threads.length?<ul className="phone-mood-notes">{threads.slice(0,3).map(row=><li key={row.id}>{row.text}</li>)}</ul>:<p className="phone-mood-muted">暂时没有挂着的事项。</p>}
    </section>

    <p className="phone-mood-foot">数 值 藏 起 来 · 只 留 心 情</p>
  </article>
}
