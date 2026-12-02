import { HelpHint } from './HelpHint'
import {appendDiagLog,buildDiagSnapshot,loadDiagLogs,saveDiagLogs} from './requestDiag.mjs'
import {recordMediaUsage} from './usageLedger.mjs'
import {useCallback,useEffect,useRef,useState} from 'react'
import {recognizeAudio} from './hearingProtocol.mjs'
import {type Vendor} from './vendors.mjs'
import {SoftSelect} from './SoftSelect'
import {apiFetch,isLocalMode} from './apiBase.mjs'

type Config={vendor:string;model:string;path:string;mode:'transcribe'|'understand';trigger:string;triggerIntervalSeconds:number;sentinelEnabled:boolean}
const defaults:Config={mode:'transcribe',vendor:'',model:'whisper-1',path:'audio/transcriptions',trigger:'',triggerIntervalSeconds:120,sentinelEnabled:false}
export function HearingSettings({vendors,person,onUse,onSendVoice,onOpenSettings,compact=false}:{vendors:Vendor[];person:string;onUse?:(text:string)=>void;onSendVoice?:(file:File,text:string)=>Promise<boolean>;onOpenSettings?:()=>void;compact?:boolean}){
  const available=vendors.filter(v=>v.enabled!==false&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  const [cfg,setCfg]=useState<Config>(()=>{try{return {...defaults,...JSON.parse(localStorage.getItem('ai-home.hearing.'+person)||'{}'),sentinelEnabled:false}}catch{return defaults}})
  const [enabled,setEnabled]=useState(()=>localStorage.getItem('ai-home.hearing.enabled.'+person)==='true')
  const [file,setFile]=useState<File|null>(null),[result,setResult]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const [voiceSending,setVoiceSending]=useState(false)
  const active=useRef<AbortController|null>(null)
  const recorder=useRef<MediaRecorder|null>(null),stream=useRef<MediaStream|null>(null),recordTimer=useRef<ReturnType<typeof setTimeout>|null>(null)
  const discardRecording=useRef(false),permissionEpoch=useRef(0)
  const alive=useRef(true),[recording,setRecording]=useState(false),[starting,setStarting]=useState(false)
  const sentinel=useRef(false),[sentinelActive,setSentinelActive]=useState(false)
  const [sentinelPhase,setSentinelPhase]=useState<'recording'|'recognizing'|''>('')
  const release=useCallback(()=>{
    if(recordTimer.current)clearTimeout(recordTimer.current)
    recordTimer.current=null
    stream.current?.getTracks().forEach(t=>t.stop());stream.current=null
  },[])
  const stopSentinel=useCallback(()=>{
    sentinel.current=false
    active.current?.abort()
    if(recorder.current?.state==='recording')recorder.current.stop()
    release()
    if(alive.current){setSentinelActive(false);setSentinelPhase('');setNotice('实时听觉已停止')}
    void apiFetch('/api/hearing/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({person})}).catch(()=>{})
  },[person,release,setNotice])
  useEffect(()=>{alive.current=true;if(isLocalMode())void apiFetch('/api/hearing/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({person})}).catch(()=>{});const hidden=()=>{if(!document.hidden)return;permissionEpoch.current++;if(sentinel.current)stopSentinel();else if(recorder.current?.state==='recording'){discardRecording.current=true;recorder.current.stop();release();if(alive.current)setNotice('切到后台，录音已取消')}};document.addEventListener('visibilitychange',hidden);return ()=>{alive.current=false;permissionEpoch.current++;document.removeEventListener('visibilitychange',hidden);if(sentinel.current)stopSentinel();active.current?.abort();if(recorder.current?.state==='recording')recorder.current.stop();release()}},[person,stopSentinel,release])

  async function startRecording(hold=false){
    if(!enabled||starting||recording||busy)return
    setStarting(true)
    const requestEpoch=permissionEpoch.current
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw Error('当前环境不支持麦克风录音，请上传音频文件')
      const input=await navigator.mediaDevices.getUserMedia({audio:true})
      if(!alive.current||document.hidden||requestEpoch!==permissionEpoch.current){input.getTracks().forEach(t=>t.stop());return}
      discardRecording.current=false
      stream.current=input
      const r=new MediaRecorder(input);recorder.current=r
      const chunks:Blob[]=[];let failed=false
      r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
      r.onstop=()=>{release();recorder.current=null;if(!alive.current)return;setRecording(false);if(failed||discardRecording.current)return;const type=r.mimeType||'audio/webm';const ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':'webm';const recorded=new File(chunks,'recording.'+ext,{type});if(!recorded.size){setNotice('录音太短，请重试');return}setFile(recorded);setResult('');if(hold)void recognize(recorded,true);else setNotice('录音已停止，请确认后识别')}
      r.onerror=()=>{failed=true;if(r.state==='recording')r.stop();release();if(alive.current){setRecording(false);setNotice('录音失败')}}
      r.start(1000);setRecording(true);setNotice('正在录音…')
      recordTimer.current=setTimeout(()=>{if(r.state==='recording')r.stop()},120000)
    }catch(e){release();if(alive.current)setNotice(e instanceof Error?e.message:'无法使用麦克风')}
    finally{if(alive.current)setStarting(false)}
  }
  const vendor=available.find(v=>v.id===cfg.vendor)
  async function startSentinel(){
    if(!isLocalMode()||!enabled||sentinel.current||starting||recording||busy)return
    if(!cfg.trigger.trim()||!vendor||!cfg.model.trim()||cfg.mode!=='transcribe'){setNotice('请选择语音转文字模型并填写触发词');return}
    setStarting(true)
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw Error('当前环境不支持麦克风录音')
      const input=await navigator.mediaDevices.getUserMedia({audio:true})
      if(!alive.current||document.hidden){input.getTracks().forEach(t=>t.stop());return}
      stream.current=input
      localStorage.setItem('ai-home.hearing.'+person,JSON.stringify({...cfg,sentinelEnabled:true}))
      localStorage.setItem('ai-home.hearing.enabled.'+person,'true')
      sentinel.current=true;setSentinelActive(true);setNotice('实时听觉已开启，正在录音并分段识别')
      const segment=()=>{
        if(!sentinel.current||!stream.current)return
        setSentinelPhase('recording')
        const r=new MediaRecorder(stream.current);recorder.current=r
        const chunks:Blob[]=[]
        r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
        r.onerror=()=>{stopSentinel();if(alive.current)setNotice('实时录音失败，已停止')}
        r.onstop=()=>{void (async()=>{
          if(!sentinel.current||!alive.current)return
          const type=r.mimeType||'audio/webm',ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':'webm'
          const audio=new File(chunks,'recording.'+ext,{type})
          if(!audio.size){stopSentinel();if(alive.current)setNotice('录音为空，实时听觉已停止');return}
          setSentinelPhase('recognizing')
          const controller=new AbortController();active.current=controller
          const timer=setTimeout(()=>controller.abort(),120000),started=Date.now();let attempted=false,status=0,outcome='失败'
          try{
            const result=await recognizeAudio({vendor,config:cfg,file:audio,signal:controller.signal,onAttempt:()=>{attempted=true}})
            status=result.status
            recordMediaUsage(localStorage,person,{at:new Date().toISOString(),model:cfg.model,vendorId:vendor.id,vendor:vendor.name,subscription:false,promptTokens:result.usage?.prompt_tokens,completionTokens:result.usage?.completion_tokens})
            if(!sentinel.current||controller.signal.aborted)return
            const response=await apiFetch('/api/hearing/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({person,text:result.text}),signal:controller.signal})
            if(!response.ok)throw Error('听觉事件处理失败')
            const event=await response.json();outcome='成功'
            if(alive.current)setNotice(event.queued?'已听到触发词，助手正在处理':'实时听觉运行中 · '+(event.reason||'未触发'))
          }catch(e){status=Number((e as {status?:number})?.status)||status;if(!controller.signal.aborted){stopSentinel();if(alive.current)setNotice(e instanceof Error?e.message:'听觉识别失败，已停止')}}
          finally{
            if(attempted){const log=buildDiagSnapshot({assistantId:person,trigger:'听觉哨兵',provider:vendor.name,requestBody:{model:cfg.model},requestChars:audio.size});log.serverInjects=[];log.elapsedMs=Date.now()-started;log.outcome=controller.signal.aborted?'已停止':outcome;log.error=outcome==='失败'?(status?'HTTP '+status:'网络或响应异常'):undefined;try{saveDiagLogs(localStorage,appendDiagLog(loadDiagLogs(localStorage),log))}catch{}}
            clearTimeout(timer);if(active.current===controller)active.current=null
          }
          if(sentinel.current&&alive.current)segment()
        })()}
        r.start();recordTimer.current=setTimeout(()=>{if(r.state==='recording')r.stop()},10000)
      }
      segment()
    }catch(e){stopSentinel();if(alive.current)setNotice(e instanceof Error?e.message:'无法启动实时听觉')}
    finally{if(alive.current)setStarting(false)}
  }
  function save(){localStorage.setItem('ai-home.hearing.'+person,JSON.stringify({...cfg,sentinelEnabled:false}));localStorage.setItem('ai-home.hearing.enabled.'+person,String(enabled))}
  async function recognize(inputFile=file,autoSend=false){
    if(active.current||!inputFile)return
    const controller=new AbortController();active.current=controller;setBusy(true);setResult('');setNotice('正在识别…')
    const started=Date.now();let attempted=false,outcome="失败",status=0
    const timer=setTimeout(()=>controller.abort(),120000)
    try{
      if(!enabled)throw Error('请先启用当前助手的听觉')
      if(!vendor)throw Error('请选择供应商和模型')
      save()
      const {text,usage,status:responseStatus}=await recognizeAudio({vendor,config:cfg,file:inputFile,signal:controller.signal,onAttempt:()=>{attempted=true}})
      status=responseStatus
      recordMediaUsage(localStorage,person,{at:new Date().toISOString(),model:cfg.model,vendorId:vendor.id,vendor:vendor.name,subscription:false,promptTokens:usage?.prompt_tokens,completionTokens:usage?.completion_tokens})
      setResult(text);setNotice('识别完成');outcome='成功'
      if(autoSend&&onSendVoice&&!controller.signal.aborted&&alive.current){setVoiceSending(true);try{if(await onSendVoice(inputFile,text)){if(alive.current){setFile(null);setResult('');setNotice('语音已发送')}}else if(alive.current)setNotice('语音未发送，请重试')}finally{if(alive.current)setVoiceSending(false)}}
    }catch(e){status=Number((e as {status?:number})?.status)||status;setNotice(controller.signal.aborted?'识别已取消或超时':e instanceof Error?e.message:'识别失败')}
    finally{
      if(attempted){const log=buildDiagSnapshot({assistantId:person,trigger:'听觉',provider:vendor?.name,requestBody:{model:cfg.model},requestChars:inputFile.size});log.serverInjects=[];log.elapsedMs=Date.now()-started;log.outcome=controller.signal.aborted?'取消或超时':outcome;log.error=outcome==='失败'?(status?'HTTP '+status:'网络或响应异常'):undefined;saveDiagLogs(localStorage,appendDiagLog(loadDiagLogs(localStorage),log))}
      clearTimeout(timer);active.current=null;setBusy(false)
    }
  }
  if(compact) return <section className="voice-input" aria-label="语音输入">
    <h3>语音输入</h3>
    {!enabled&&<p>请先在设置里的听觉页面为当前助手开启听觉并保存配置。{onOpenSettings&&<button type="button" onClick={onOpenSettings}>去开启 ›</button>}</p>}
    {enabled&&cfg.mode!=='transcribe'&&<p>请在听觉设置中选择语音转文字模式。</p>}
    <button type="button" className="voice-hold" disabled={!enabled||busy||voiceSending||cfg.mode!=='transcribe'} onContextMenu={e=>e.preventDefault()} onPointerDown={e=>{if(starting||recording)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);void startRecording(true)}} onPointerUp={e=>{e.preventDefault();if(recorder.current?.state==='recording')recorder.current.stop();else {permissionEpoch.current++;setNotice('未录到声音，请按住重新说话')}}} onPointerCancel={()=>{discardRecording.current=true;permissionEpoch.current++;if(recorder.current?.state==='recording')recorder.current.stop();release();setNotice('录音已取消')}}>{starting?'等待麦克风权限…':recording?'松开发送':'按住说话'}</button>
    {recording&&<button type="button" onClick={()=>{discardRecording.current=true;recorder.current?.stop();release();setNotice('录音已取消')}}>取消录音</button>}
    {file&&<button type="button" disabled={busy||recording} onClick={()=>void recognize()}>识别录音</button>}
    {busy&&<button type="button" onClick={()=>active.current?.abort()}>取消识别</button>}
    <p role="status">{notice}</p>{result&&<><p>{result}</p><button type="button" onClick={()=>onUse?.(result)}>加入输入框</button>{onSendVoice&&file&&<button type="button" disabled={voiceSending} onClick={async()=>{setVoiceSending(true);try{if(await onSendVoice(file,result)){setFile(null);setResult('');setNotice('语音已发送')}else setNotice('语音未发送，请重试')}catch(error){setNotice(error instanceof Error?error.message:'语音发送失败')}finally{if(alive.current)setVoiceSending(false)}}}>{voiceSending?'正在发送…':'发送语音'}</button>}</>}
  </section>
  return <section className="settings-form hearing-settings" aria-label="听觉设置"><header className="settings-form-heading"><h2>听觉设置</h2><p>为当前助手选择识别方式并配置使用权限。</p></header>
    <label className="settings-form-switch"><input type="checkbox" checked={enabled} disabled={busy||recording||starting||sentinelActive} onChange={e=>setEnabled(e.target.checked)}/>启用当前助手的听觉</label>
    <div className="settings-form-row"><span>供应商</span><SoftSelect ariaLabel="听觉供应商" disabled={busy||sentinelActive} value={cfg.vendor} onChange={value=>setCfg({...cfg,vendor:value})} options={[{value:'',label:'请选择'},...available.map(v=>({value:v.id,label:v.name}))]}/></div>
    <div className="settings-form-row"><span>听觉模式</span><SoftSelect ariaLabel="听觉模式" disabled={busy||recording||starting||sentinelActive} value={cfg.mode} onChange={value=>{const mode=value==='understand'?'understand':'transcribe';setCfg({...cfg,mode,model:mode==='transcribe'?'whisper-1':'',path:mode==='transcribe'?'audio/transcriptions':'chat/completions'});setResult('')}} options={[{value:'transcribe',label:'语音转文字'},{value:'understand',label:'音频内容理解'}]}/></div>
    {cfg.mode==='understand'&&<p>需要支持 OpenAI input_audio 协议的模型，当前支持 WAV、MP3 文件。</p>}
    <label>模型<input disabled={busy||sentinelActive} value={cfg.model} onChange={e=>setCfg({...cfg,model:e.target.value})}/></label>
    <label>接口路径<input disabled={busy||sentinelActive} value={cfg.path} onChange={e=>setCfg({...cfg,path:e.target.value})}/></label>
    <button disabled={busy||sentinelActive} onClick={()=>{try{save();setNotice('配置已保存')}catch{setNotice('保存失败')}}}>保存配置</button>
    <h3>识别音频 <HelpHint text="单次识别仅上传所选文件。实时听觉每次录音 10 秒并上传至所选供应商，识别期间暂停录音；切到后台或关闭页面会停止。"/></h3>
    <label className="settings-form-file"><span>音频文件</span><span className="settings-file-choice">{file?.name||'选择文件'}</span><input aria-label="音频文件" disabled={busy||recording||starting||sentinelActive} type="file" accept="audio/*,.webm,.mp4,.m4a" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>

    <h3>实时听觉</h3>
    <label>触发词<input disabled={sentinelActive||busy} value={cfg.trigger} onChange={e=>setCfg({...cfg,trigger:e.target.value})}/></label>
    <label>触发间隔（秒）<input type="number" min={60} max={3600} disabled={sentinelActive||busy} value={cfg.triggerIntervalSeconds} onChange={e=>setCfg({...cfg,triggerIntervalSeconds:Math.max(60,Math.min(3600,Number(e.target.value)||120))})}/></label>
    {sentinelActive?<button onClick={stopSentinel}>立即停止实时听觉</button>:<button disabled={!isLocalMode()||!enabled||busy||recording||starting||cfg.mode!=='transcribe'} onClick={()=>void startSentinel()}>开启实时听觉</button>}
    {sentinelActive&&<p role="status">{sentinelPhase==='recording'?'正在录音':'录音已暂停，正在识别'} · 离开页面或切到后台会停止</p>}
    {!isLocalMode()&&<p>实时听觉目前仅支持本地模式。</p>}

    {recording?<button onClick={()=>recorder.current?.stop()}>停止录音</button>:<button disabled={!enabled||busy||starting||sentinelActive||cfg.mode==='understand'} onClick={()=>void startRecording(false)}>{starting?'等待麦克风权限…':'开始录音'}</button>}
    {file&&<p>已选择：{file.name} · {Math.ceil(file.size/1024)} KB</p>}
    <button disabled={busy||!file||!enabled||recording||starting||sentinelActive} onClick={()=>void recognize()}>识别音频</button>{busy&&<button onClick={()=>active.current?.abort()}>取消</button>}
    <p role="status">{notice}</p>{result&&<><label className="settings-form-stacked">识别结果<textarea readOnly value={result}/></label>{onUse&&<button onClick={()=>onUse(result)}>加入聊天输入框</button>}</>}
  </section>
}
