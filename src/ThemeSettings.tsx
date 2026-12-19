import {Capacitor} from '@capacitor/core'
import {launcherVariantForTheme} from './themeLauncher.mjs'
import {UiRange} from './UiRange'
import { useEffect, useRef, useState } from 'react'
import { DEFAULT_THEME, THEMES, type ThemePrefs } from './theme'
import { getActivePackId, loadThemePacks, packFromZip, parseThemePack, removeThemePack, setActivePack, upsertThemePack, applyPackVars, warmThemePackAssets, type ThemePack } from './themePack.mjs'
import './ThemeSettings.css'
import {BUILTIN_THEME_PACKS,EXPORTED_THEME_PACKS,builtInThemePack,legacyExportedPack} from './builtinThemes'
import { IconTrash } from './icons'
import { confirmDialog } from './uiDialog'
import { ENABLE_THEME_SKINS } from './plainBase'

// 花笺是程序内置外观，不计入导入包，不会被同名包覆盖或删除。
const flowerNotes=THEMES.find(theme=>theme.id===DEFAULT_THEME.theme)!
export function ThemeSettings({ value, onChange }: { value: ThemePrefs; onChange: (v: ThemePrefs) => void }) {
  const [packs, setPacks] = useState<ThemePack[]>(() => loadThemePacks())
  const [activeId, setActiveId] = useState<string>(() => getActivePackId())
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const selection = useRef(0)

  // 224：进主题页就空闲预载内置包（蜡笔/电台 zip 解包+图片转 data URL
  // 不压在点击上），点切换时直接应用。失败静默，点击时照常重试报错。
  useEffect(()=>{
    // 225：逐包 idle 预载，用户点切换时不与解包抢主线程。
    let cancelled=false
    void (async()=>{
      const {waitForQuietIdle,yieldToMain}=await import('./perfYield.mjs')
      for(const preset of BUILTIN_THEME_PACKS){
        if(cancelled||!await waitForQuietIdle({quietMs:4000}))return
        try{warmThemePackAssets(await preset.load())}catch{/* 点击时重试 */}
        await yieldToMain()
      }
    })()
    return ()=>{cancelled=true}
  },[])

  const update = (patch: Partial<ThemePrefs>) => onChange({ ...value, ...patch })

  const customPacks=packs.filter(pack=>!builtInThemePack(pack.id))
  const builtInActive=value.theme===DEFAULT_THEME.theme&&!builtInThemePack(activeId)&&!customPacks.some(pack=>pack.id===activeId)

  const applyPack = (pack: ThemePack | null, resetPreferences=false) => {
    selection.current++
    // 211 素胚模式：选择照常记录保存，皮肤注入旁路暂存，不丢数据。
    if(ENABLE_THEME_SKINS)applyPackVars(pack)
    setActivePack(pack ? pack.id : '')
    window.dispatchEvent(new Event('aihome:theme-pack'))
    setActiveId(pack ? pack.id : '')
    if (!pack) {
      if(resetPreferences)onChange(DEFAULT_THEME)
      else if(value.theme!==DEFAULT_THEME.theme)update({theme:DEFAULT_THEME.theme})
    }
    const note = !ENABLE_THEME_SKINS ? (pack?`已暂存「${pack.name}」，皮肤层恢复后生效`:'已记录默认外观，当前为素胚模式') : pack ? `已应用「${pack.name}」` : resetPreferences?'已恢复默认外观':'已切回「花笺」'
    const androidRadio = Capacitor.getPlatform()==='android' && launcherVariantForTheme(pack?.id)==='radio'
    setNotice(androidRadio ? note+'。回到安卓桌面后会尝试刷新图标。' : note)
    window.setTimeout(() => setNotice(''), androidRadio ? 3200 : 1800)
  }

  const importPack = async (file: File | undefined) => {
    if (!file) return
    setError('')
    try {
      const pack = /\.zip$/i.test(file.name) ? await packFromZip(await file.arrayBuffer()) : parseThemePack(await file.text())
      const builtIn=builtInThemePack(pack.id)
      if(builtIn){
        applyPack(await builtIn.load())
        return
      }
      const next = upsertThemePack(pack)
      setPacks(next)
      applyPack(pack)
      setNotice(ENABLE_THEME_SKINS?`已导入并应用「${pack.name}」`:`已导入并暂存「${pack.name}」，皮肤层恢复后生效`)
    } catch (e: any) {
      setError(e?.message || '导入失败，请检查 JSON。')
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const removePack = async (id: string) => {
    const pack = packs.find(item => item.id === id)
    if (!pack || !(await confirmDialog({ title:'删除美化包', message:'删除「'+pack.name+'」？'+(activeId===id?'当前正在使用，删除后将切回花笺。':''), confirmLabel:'删除', danger:true }))) return
    const next = removeThemePack(id)
    setPacks(next)
    if (activeId === id) applyPack(null)
  }

  return <section className="theme-settings" aria-label="全局外观设置">
    {!ENABLE_THEME_SKINS&&<p className="theme-plain-notice" role="status">当前为素胚调试模式，皮肤层已暂存。主题选择会照常保存，恢复皮肤后生效。</p>}
    <div className="theme-pack-block">
      <div className="theme-pack-head"><b>美化包</b><small>{`${BUILTIN_THEME_PACKS.length+1} 个内置 · ${EXPORTED_THEME_PACKS.length} 个主题包${customPacks.length?' · '+customPacks.length+' 个导入':''}`}</small></div>
      <div className="theme-pack-list">
        <div className={'theme-pack-row theme-pack-builtin'+(builtInActive?' active':'')}>
          <button type="button" className="theme-pack-main" aria-pressed={builtInActive} onClick={()=>applyPack(null)}>
            <span className="theme-pack-swatches" aria-hidden="true">{flowerNotes.swatches.map(color=><i key={color} style={{background:color}}/>)}</span>
            <span className="theme-pack-text"><b>{flowerNotes.name}</b><small>内置默认主题</small></span>
            <span className="theme-pack-state">{builtInActive?'使用中':'应用'}</span>
          </button>
        </div>
        {BUILTIN_THEME_PACKS.map(preset=><div key={preset.id} className={'theme-pack-row theme-pack-builtin'+(activeId===preset.id?' active':'')}>
          <button type="button" className="theme-pack-main" aria-pressed={activeId===preset.id} onClick={async()=>{
            setError('')
            const request=++selection.current
            try{
              const pack=await preset.load()
              if(selection.current===request)applyPack(pack)
            }catch{if(selection.current===request)setError('内置主题暂时无法读取：'+preset.name)}
          }}>
            <span className="theme-pack-swatches" aria-hidden="true">{preset.colors.map(color=><i key={color} style={{background:color}}/>)}</span>
            <span className="theme-pack-text"><b>{preset.name}</b><small>内置主题 · {preset.hint}</small></span>
            <span className="theme-pack-state">{activeId===preset.id?'使用中':'应用'}</span>
          </button>
        </div>)}
        {/* 226：三套已移出主包，点按打开文件选择，导入「栖间主题-*.zip」后轮换使用。
            旧版已装回的包（无 css）也在这里提示重新导入，不静默缺皮肤。 */}
        {EXPORTED_THEME_PACKS.filter(preset=>{
          const installed=packs.find(pack=>pack.id===preset.id)
          return !installed||legacyExportedPack(installed)
        }).map(preset=>{
          const installed=packs.find(pack=>pack.id===preset.id)
          return <div key={preset.id} className="theme-pack-row">
          <button type="button" className="theme-pack-main" onClick={()=>{setError('');fileRef.current?.click()}}>
            <span className="theme-pack-swatches" aria-hidden="true">{preset.colors.map(color=><i key={color} style={{background:color}}/>)}</span>
            <span className="theme-pack-text"><b>{preset.name}</b><small>{installed?'旧版皮肤不完整 · 重新导入 ':'主题包 · 导入 '}{preset.file}</small></span>
            <span className="theme-pack-state">{installed?'重新导入':'导入'}</span>
          </button>
        </div>})}
        {customPacks.map(pack => <div className={'theme-pack-row' + (pack.id === activeId ? ' active' : '')} key={pack.id}>
          <button type="button" className="theme-pack-main" aria-pressed={pack.id===activeId} onClick={() => applyPack(pack)} title="应用这个美化包">
            <span className="theme-pack-swatches">{Object.values(pack.tokens).slice(0, 4).map((c, i) => <i key={i} style={{ background: c }}/>)}</span>
            <span className="theme-pack-text"><b>{pack.name}</b><small>{legacyExportedPack(pack)?'旧版 · 皮肤不完整，请重新导入新版主题包':(pack.author || '未署名')+(pack.description ? ' · ' + pack.description : '')}</small></span>
            <span className="theme-pack-state">{pack.id === activeId ? '使用中' : '应用'}</span>
          </button>
          {<button data-icon-action="" type="button" className="theme-pack-del" aria-label={'删除 ' + pack.name} onClick={() => void removePack(pack.id)}><IconTrash size={14}/></button>}
        </div>)}
      </div>
      <div className="theme-pack-actions">
        <button type="button" className="theme-pack-import qj-btn-secondary qj-broken-box" onClick={() => fileRef.current?.click()}>导入 .json / .zip 美化包</button>
        <input ref={fileRef} type="file" accept=".json,.zip,application/json,application/zip" hidden onChange={e => void importPack(e.target.files?.[0])}/>
      </div>
      {error && <p className="theme-pack-error">{error}</p>}
      {notice && <p className="theme-pack-notice">{notice}</p>}
    </div>

    <div className="theme-fontctl">
      <UiRange label="字体大小" min={80} max={160} step={5} value={value.scale} onChange={scale=>update({scale})} unit="%"/>
      <div className="theme-fontctl-foot"><button type="button" className="qj-action" onClick={() => update({ scale: 100 })}>跟随系统</button><small>100% = 系统字号</small></div>
    </div>

    <button type="button" className="theme-reset qj-btn-secondary qj-broken-box" onClick={() => applyPack(null,true)}>恢复默认外观</button>
  </section>
}
