import { useEffect, useRef, useState } from 'react'
import { DEFAULT_THEME, type ThemePrefs } from './theme'
import { getActivePackId, loadThemePacks, packFromZip, parseThemePack, removeThemePack, setActivePack, upsertThemePack, applyPackVars, type ThemePack } from './themePack.mjs'
import './ThemeSettings.css'
import { IconTrash } from './icons'
import { SoftSelect } from './SoftSelect'
import { HelpHint } from './HelpHint'
import { confirmDialog } from './uiDialog'

// 主题系统：像手机主题一样统一整 App 的背景、surface、控件、按钮、线性图标语义色、字体与聊天气泡。
// 功能图标的形状固定为同一套线性 SVG，主题只负责颜色与状态，不再替换成 emoji。
export function ThemeSettings({ value, onChange }: { value: ThemePrefs; onChange: (v: ThemePrefs) => void }) {
  const [packs, setPacks] = useState<ThemePack[]>(() => loadThemePacks())
  const [activeId, setActiveId] = useState<string>(() => getActivePackId())
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (value.theme !== DEFAULT_THEME.theme) onChange({ ...value, theme: DEFAULT_THEME.theme })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const update = (patch: Partial<ThemePrefs>) => onChange({ ...value, ...patch })

  const applyPack = (pack: ThemePack | null) => {
    applyPackVars(pack)
    setActivePack(pack ? pack.id : '')
    window.dispatchEvent(new Event('aihome:theme-pack'))
    setActiveId(pack ? pack.id : '')
    if (pack?.bubble?.style) update({ bubble: pack.bubble.style as ThemePrefs['bubble'] })
    setNotice(pack ? `已应用「${pack.name}」` : '已恢复默认外观')
    window.setTimeout(() => setNotice(''), 1800)
  }

  const importPack = async (file: File | undefined) => {
    if (!file) return
    setError('')
    try {
      const pack = /\.zip$/i.test(file.name) ? await packFromZip(await file.arrayBuffer()) : parseThemePack(await file.text())
      const next = upsertThemePack(pack)
      setPacks(next)
      applyPack(pack)
      setNotice(`已导入并应用「${pack.name}」`)
    } catch (e: any) {
      setError(e?.message || '导入失败，请检查 JSON。')
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const removePack = async (id: string) => {
    const pack = packs.find(item => item.id === id)
    if (!pack || !(await confirmDialog({ title:'删除美化包', message:'删除「'+pack.name+'」？'+(activeId===id?'当前正在使用，删除后将恢复默认外观。':''), confirmLabel:'删除', danger:true }))) return
    const next = removeThemePack(id)
    setPacks(next)
    if (activeId === id) applyPack(null)
  }

  return <section className="theme-settings" aria-label="全局外观设置">
    <div className="theme-tab-panel">
      <div className="theme-font-choice"><span>界面字体</span><SoftSelect value={value.font || 'serif'} onChange={v=>update({font:v as ThemePrefs['font']})} options={[{value:'serif',label:'书页宋体'},{value:'sans',label:'简洁无衬线'},{value:'custom',label:'自定义字体'}]}/></div>

    </div>

    <div className="theme-pack-block">
      <div className="theme-pack-head"><b>美化包 <HelpHint text="格式见设置 → 关于栖间 → 使用说明。支持全局颜色、背景、气泡、字体与图标。"/></b><small>{packs.length ? `${packs.length} 个已安装` : '还没有安装'}</small></div>
      {packs.length > 0 && <div className="theme-pack-list">
        {packs.map(pack => <div className={'theme-pack-row' + (pack.id === activeId ? ' active' : '')} key={pack.id}>
          <button type="button" className="theme-pack-main" onClick={() => applyPack(pack)} title="应用这个美化包">
            <span className="theme-pack-swatches">{Object.values(pack.tokens).slice(0, 4).map((c, i) => <i key={i} style={{ background: c }}/>)}</span>
            <span className="theme-pack-text"><b>{pack.name}</b><small>{pack.author || '未署名'}{pack.description ? ' · ' + pack.description : ''}</small></span>
            <span className="theme-pack-state">{pack.id === activeId ? '使用中' : '应用'}</span>
          </button>
          {<button type="button" className="theme-pack-del" aria-label={'删除 ' + pack.name} onClick={() => void removePack(pack.id)}><IconTrash size={14}/></button>}
        </div>)}
      </div>}
      <div className="theme-pack-actions">
        <button type="button" className="theme-pack-import" onClick={() => fileRef.current?.click()}>导入 .json / .zip 美化包</button>
        {activeId && <button type="button" className="theme-pack-reset" onClick={() => applyPack(null)}>取消美化包</button>}
        <input ref={fileRef} type="file" accept=".json,.zip,application/json,application/zip" hidden onChange={e => void importPack(e.target.files?.[0])}/>
      </div>
      {error && <p className="theme-pack-error">{error}</p>}
      {notice && <p className="theme-pack-notice">{notice}</p>}
    </div>

    <div className="theme-fontctl">
      <div className="theme-fontctl-head"><b>字体大小 <HelpHint text="默认跟随系统字体和字号，向右拖动可放大。"/></b><span>{value.scale}%</span></div>
      <div className="theme-fontctl-range">
        <span className="theme-fontctl-a" aria-hidden="true">A</span>
        <input type="range" min="80" max="160" step="5" value={value.scale} aria-label="字体大小" onChange={e => update({ scale: Number(e.target.value) })}/>
        <span className="theme-fontctl-a large" aria-hidden="true">A</span>
      </div>
      <div className="theme-fontctl-foot"><button type="button" onClick={() => update({ scale: 100 })}>跟随系统</button><small>100% = 系统字号</small></div>
    </div>

    <button type="button" className="theme-reset" onClick={() => onChange(DEFAULT_THEME)}>恢复默认外观</button>
  </section>
}
