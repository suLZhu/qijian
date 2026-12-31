import {MaskedInput} from './MaskedInput'
import {recordFailure} from './useFailureNotice'
import {ExpandableTextarea} from './ExpandableTextarea'
import {useEffect,useId,useRef,useState} from 'react'
import {generateConfiguredImage,imageApiModelOptions,imageCandidates,loadImageConfig,resolveImageSubscription,saveImageConfig,subscriptionImageAccounts,normalizedImageApiBase,type ChatImageConfig} from './chatImage'
import {imageOutputOptions,IMAGE_QUALITIES,IMAGE_RATIOS} from './imageOutputOptions.mjs'
import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import type {Vendor} from './vendors.mjs'
import type {RouteAggregate} from './routeState.mjs'
import {SoftSelect} from './SoftSelect'
import {recordMediaUsage,usageSite} from './usageLedger.mjs'
import {QjChevron} from './icons'

type Props={vendors:Vendor[];allVendors:Vendor[];subscriptions:SubscriptionAccount[];aggregates?:RouteAggregate[];assistantId?:string}
export function ImageSettingsForm({vendors,allVendors,subscriptions,aggregates=[],assistantId}:Props) {
  const [cfg,setCfg]=useState(()=>loadImageConfig(assistantId)),[prompt,setPrompt]=useState(''),[notice,setNotice]=useState(''),[result,setResult]=useState(''),[dimensions,setDimensions]=useState(''),[busy,setBusy]=useState(false)
  const active=useRef<AbortController|null>(null)
  useEffect(()=>()=>{const current=active.current;active.current=null;current?.abort()},[])
  const id=useId()
  const sources={vendors:allVendors,subscriptions,aggregates}
  const accountOptions=subscriptionImageAccounts(sources)
  const {account,models,model:imageModel}=resolveImageSubscription(cfg,sources)
  const vendor=vendors.find(v=>v.id===cfg.vendor)
  const modelOptions=imageApiModelOptions(cfg,sources)
  const subscription=cfg.source==='subscription',custom=cfg.apiSource==='custom',aggregate=cfg.apiSource==='aggregate'
  const activeModel=subscription?imageModel||'':cfg.model
  const output=imageOutputOptions(activeModel,cfg.ratio,cfg.quality)
  const oldManual=!custom&&!aggregate&&!!cfg.model&&!!vendor&&!(vendor.models||[]).length
  const apiOptions=[{value:'',label:'请选择生图模型'},...modelOptions]
  const sharedChoice=(patch:Partial<ChatImageConfig>)=>{
    const next={...cfg,...patch}
    const available=imageApiModelOptions(next,sources)
    // 换线路或供应商后，只有旧模型仍可用才延续选择；唯一模型直接选中。
    set({...patch,model:available.some(option=>option.value===cfg.model)?cfg.model:available.length===1?available[0].value:''})
  }
  const set=(patch:Partial<ChatImageConfig>)=>{setCfg(old=>({...old,...patch}));setResult('');setDimensions('');setNotice('')}
  function save(){
    if(!subscription&&custom&&cfg.baseUrl?.trim()&&!normalizedImageApiBase(cfg.baseUrl)){
      setNotice(recordFailure('接口地址须为 HTTP(S) Base URL，不能含密钥、查询参数或片段','生图'))
      return
    }
    if(!subscription&&!custom&&!imageCandidates(cfg,sources).length){setNotice(recordFailure('请先在供应商勾选可生图的模型，确认线路和密钥可用','生图'));return}
    try{saveImageConfig(assistantId,cfg);setNotice('配置已保存')}
    catch{setNotice(recordFailure('保存失败','生图'))}
  }
  async function generate(){
    if(active.current)return
    const controller=new AbortController()
    active.current=controller
    setBusy(true);setResult('');setDimensions('');setNotice('正在生成…')
    try{
      const result=await generateConfiguredImage(prompt,sources,controller.signal,cfg,attempt=>{
        if(assistantId)try{recordMediaUsage(localStorage,assistantId,{at:new Date().toISOString(),model:attempt.model,vendorId:attempt.vendorId,vendor:attempt.vendorName,site:attempt.subscription?'':usageSite(attempt.endpoint||''),subscription:!!attempt.subscription,sourceType:attempt.sourceType,kind:'image',ok:attempt.ok!==false,failed:attempt.ok===false,status:attempt.status||undefined,trial:true})}catch{}
      })
      if(active.current!==controller)return
      setResult('data:'+result.mime+';base64,'+result.base64)
      setNotice('已收到生成结果')
    }catch(e){
      if(active.current===controller)setNotice(recordFailure(controller.signal.aborted?'已停止等待，供应商任务可能仍在执行':e instanceof Error?e.message:'生图请求失败','生图'))
    }finally{
      if(active.current===controller){active.current=null;setBusy(false)}
    }
  }

  const accountLabel=account?.identity||account?.label
  const apiModel=<input id={id+'-model'} placeholder="输入生图模型名" autoComplete="off" disabled={busy} value={cfg.model} onChange={e=>set({model:e.target.value})}/>
  return <section className="settings-form media-settings image-settings" aria-label="生图设置">
    <div className="settings-form-row"><span>生图来源</span><SoftSelect ariaLabel="生图来源" disabled={busy} value={cfg.source||'api'} onChange={value=>set({source:value==='subscription'?'subscription':'api'})} options={[{value:'subscription',label:'订阅额度'},{value:'api',label:'独立生图 API'}]}/></div>
    {subscription?<>
      <div className="settings-form-row"><span>订阅账号</span><SoftSelect ariaLabel="生图订阅账号" disabled={busy} value={cfg.subscriptionId||''} onChange={value=>set({subscriptionId:value,subscriptionModel:''})} options={[
        {value:'',label:accountLabel&&!cfg.subscriptionId?'自动 · '+accountLabel:'自动选用'},
        ...(cfg.subscriptionId&&!accountOptions.some(a=>a.id===cfg.subscriptionId)?[{value:cfg.subscriptionId,label:'原账号已不可用'}]:[]),
        ...accountOptions.map(a=>({value:a.id,label:a.identity||a.label||'GPT 订阅'}))
      ]}/></div>
      <div className="settings-form-row"><span>生图模型</span>{models.length?<SoftSelect ariaLabel="订阅生图模型" value={imageModel||''} disabled={busy} onChange={value=>set({subscriptionModel:value})} options={models.map(value=>({value,label:value}))}/>:<small>{accountOptions.length?'没有启用的订阅生图模型':'没有可用的生图订阅账号'}</small>}</div>
    </>:<>
      {(vendors.length>0||aggregates.length>0||cfg.apiSource!=='custom')&&<div className="settings-form-row"><span>接口来源</span><SoftSelect ariaLabel="生图接口来源" disabled={busy} value={cfg.apiSource||'custom'} onChange={value=>value==='custom'?set({apiSource:'custom'}):sharedChoice({apiSource:value as ChatImageConfig['apiSource']})} options={[{value:'custom',label:'独立配置'},{value:'vendor',label:'沿用供应商'},...(aggregates.length?[{value:'aggregate',label:'聚合线路（多家中转站）'}]:[])]}/></div>}
      {aggregate?<>
        <div className="settings-form-row"><span>聚合线路</span><SoftSelect ariaLabel="生图聚合线路" disabled={busy} value={cfg.aggregateId||''} onChange={value=>sharedChoice({aggregateId:value})} options={[{value:'',label:'请选择'},...aggregates.map(g=>({value:g.id,label:g.name+'（'+g.nodes.length+' 家）'}))]}/></div>
        <small>从这条线路各家已勾选的生图模型中选择；仅在支持所选模型的节点间按顺序切换。</small>
      </>:custom?<>
        <label>Base URL<input type="url" autoComplete="off" placeholder="https://api.example.com/v1" disabled={busy} value={cfg.baseUrl||''} onChange={e=>{const baseUrl=e.target.value;set({baseUrl,apiKey:normalizedImageApiBase(cfg.baseUrl||'')===normalizedImageApiBase(baseUrl)?cfg.apiKey:''})}}/></label>
        <label>API Key<MaskedInput placeholder="生图接口密钥" disabled={busy} value={cfg.apiKey||''} onChange={e=>set({apiKey:e.target.value})}/></label>
      </>:<div className="settings-form-row"><span>供应商</span><SoftSelect ariaLabel="生图供应商" disabled={busy} value={cfg.vendor} onChange={value=>sharedChoice({vendor:value})} options={[{value:'',label:'请选择'},...vendors.map(v=>({value:v.id,label:v.name}))]}/></div>}
      <div className="settings-form-row">
        <label htmlFor={id+'-model'}>生图模型</label>
        {custom?apiModel:oldManual?<input id={id+'-model'} value={cfg.model} readOnly aria-label="原生图模型"/>:modelOptions.length?
          <SoftSelect ariaLabel="选择生图模型" disabled={busy} value={apiOptions.some(option=>option.value===cfg.model)?cfg.model:''} onChange={model=>set({model})} options={apiOptions}/>
          :<small>当前来源没有已勾选且可用的生图模型</small>}
      </div>
      {custom&&<details className="settings-form-details">
        <summary><span className="qj-disclosure-label">接口路径</span><QjChevron/></summary>
        <label>请求路径<input disabled={busy} value={cfg.path} onChange={e=>set({path:e.target.value})}/></label>
      </details>}

    </>}
    <div className="settings-form-row"><span>画面比例</span><SoftSelect ariaLabel="画面比例" disabled={busy} value={cfg.ratio||''} onChange={value=>set({ratio:value})} options={IMAGE_RATIOS.map(value=>({value,label:value||'接口默认'}))}/></div>
    <div className="settings-form-row"><span>画质</span><SoftSelect ariaLabel="画质" disabled={busy} value={cfg.quality||''} onChange={value=>set({quality:value})} options={IMAGE_QUALITIES.map(value=>({value,label:value==='high'?'高清':value==='standard'?'标准':'接口默认'}))}/></div>
    {output.size&&<div className="settings-form-row"><span>请求尺寸</span><small>{output.size.replace('x',' × ')}</small></div>}
    <div className="media-settings-actions"><button type="button" disabled={busy} onClick={save}>保存配置</button></div>
    <details className="settings-form-details">
      <summary><span className="qj-disclosure-label">试生成</span><QjChevron/></summary>
      <ExpandableTextarea fieldLabel="生成描述" fieldClassName="settings-form-row settings-form-stacked" disabled={busy} placeholder="描述想要生成的图片" maxLength={3000} value={prompt} onChange={e=>setPrompt(e.target.value)}/>
      <div className="media-settings-actions">
        <button type="button" disabled={busy||!prompt.trim()} onClick={()=>void generate()}>生成图片</button>
        {busy&&<button type="button" onClick={()=>active.current?.abort()}>停止等待</button>}
      </div>
      <small>试生成使用当前表单，不会保存配置，可能消耗额度。</small>
    </details>
    {notice&&<p className="media-settings-notice" role="status">{notice}</p>}
    {result&&<figure className="media-image-preview"><img src={result} alt="生成结果" className="media-image-result"
      onLoad={e=>setDimensions(e.currentTarget.naturalWidth+' × '+e.currentTarget.naturalHeight)} onError={()=>{setResult('');setNotice(recordFailure('未能解码返回的图片','生图'))}}/>
      {dimensions&&<figcaption>实际图片：{dimensions}</figcaption>}
    </figure>}
  </section>
}
