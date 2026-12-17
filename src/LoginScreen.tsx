import type { FormEvent } from 'react'
import { MaskedInput } from './MaskedInput'

export function LoginScreen({status,password,setPassword,error,onSubmit,onUseLocal}:{status:'checking'|'signedOut'|'signedIn',password:string,setPassword:(v:string)=>void,error:string,onSubmit:(e:FormEvent)=>void,onUseLocal?:()=>void}) {
  return <main className="login-shell"><form className="login-card" onSubmit={onSubmit}>
    <div className="login-mark">居</div><p className="login-eyebrow">A SMALL PRIVATE SPACE</p><h1>回到栖间</h1>
    <p className="login-copy">登录后，聊天记录、人物设置、世界书和长期记忆会保存到你的云服务器。</p>
    {status==='checking'?<p className="login-copy">正在检查登录状态……</p>:<>
      <label>登录密码<MaskedInput value={password} onChange={e=>setPassword(e.target.value)} placeholder="输入登录密码" autoFocus/></label>
      {error&&<p className="login-error">{error}</p>}
      <button className="login-submit" type="submit" disabled={!password}>进入栖间</button>
      <small>这是私人预览版。请勿把登录密码分享给别人。</small>
      {onUseLocal&&<button type="button" className="login-local-mode" onClick={onUseLocal}>清除服务器地址，改用本地模式（数据只存本机）</button>}
    </>}
  </form></main>
}
