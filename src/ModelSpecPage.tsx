import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { pushBackHandler } from './backStack.mjs'
import { IconArrowDown, IconArrowUp, IconBack, IconCheck, IconChart, IconGrid, IconPlus, IconSparkles, IconTrash, type IconComponent } from './icons'
import {
  MODEL_TYPES, INPUT_MODALITIES, OUTPUT_MODALITIES, MODEL_ABILITIES,
  normalizeModelSpec, type ModelSpec, type ResolvedModelSpec,
} from './modelSpecs.mjs'
import './ModelSpecPage.css'

type Tab = 'basic' | 'advanced' | 'tools'

type Props = {
  vendorName: string
  modelId: string
  spec: ResolvedModelSpec
  onSave: (spec: ModelSpec) => void
  onReset: () => void
  onClose: () => void
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'basic', label: '基本设置' },
  { id: 'advanced', label: '高级设置' },
  { id: 'tools', label: '内置工具' },
]

const CONTEXT_OPTIONS = [
  { label: '128K', value: 128000 },
  { label: '200K', value: 200000 },
  { label: '1M', value: 1000000 },
]

function toggle<T extends string>(list: T[], id: T): T[] {
  return list.includes(id) ? list.filter(x => x !== id) : [...list, id]
}

function Field({ label, icon: Icon, children }: { label: string; icon?: IconComponent; children: ReactNode }) {
  return <section className="mep-card">
    <div className="mep-card-head">{Icon && <Icon size={14}/>}<b>{label}</b></div>
    {children}
  </section>
}

export function ModelSpecPage({ vendorName, modelId, spec, onSave, onReset, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('basic')
  const [draft, setDraft] = useState<ModelSpec>(() => normalizeModelSpec(spec))
  const [customContext, setCustomContext] = useState(() => Boolean(spec.contextWindow && !CONTEXT_OPTIONS.some(o => o.value === spec.contextWindow)))
  useEffect(() => pushBackHandler(() => { onClose(); return true }), [onClose])

  const patch = (next: Partial<ModelSpec>) => setDraft(old => ({ ...old, ...next }))
  const patchTools = (next: Partial<ModelSpec['builtinTools']>) => setDraft(old => ({ ...old, builtinTools: { ...old.builtinTools, ...next } }))
  const pairs = (key: 'headers' | 'body') => draft[key].map((pair, index) => (
    <div className="mep-kv" key={key + index}>
      <input aria-label={key === 'headers' ? 'Header 名称' : 'Body 字段'} value={pair.key} placeholder={key === 'headers' ? 'Header 名称' : '字段名'}
        onChange={e => patch({ [key]: draft[key].map((x, i) => i === index ? { ...x, key: e.target.value } : x) } as Partial<ModelSpec>)}/>
      <input aria-label={key === 'headers' ? 'Header 值' : '字段值'} value={pair.value} placeholder="值"
        onChange={e => patch({ [key]: draft[key].map((x, i) => i === index ? { ...x, value: e.target.value } : x) } as Partial<ModelSpec>)}/>
      <button data-icon-action="" type="button" aria-label="删除这一行" onClick={() => patch({ [key]: draft[key].filter((_, i) => i !== index) } as Partial<ModelSpec>)}><IconTrash size={14}/></button>
    </div>
  ))

  // portal 到 body：整页实底盖住供应商页，不吃祖先的包含块与层级。
  return createPortal(<div className="model-edit-page">
    <header className="mep-head">
      <button data-icon-action="" type="button" className="mep-close" aria-label="返回" onClick={onClose}><IconBack size={16}/></button>
      <b>编辑模型</b>
      <button type="button" className="mep-reset" aria-label="恢复默认" onClick={onReset}>恢复默认</button>
      <button type="button" className="mep-save" aria-label="保存" onClick={() => onSave(normalizeModelSpec(draft))}><IconCheck size={14}/>保存</button>
    </header>

    <div className="mep-tabs" role="tablist" aria-label="模型设置分组">
      {TABS.map(t => <button type="button" key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>{t.label}</button>)}
    </div>

    <div className="mep-body">
      {tab === 'basic' && <>
        <p className="mep-vendor">{vendorName}</p>

        <Field label="模型 ID">
          <input value={modelId} readOnly aria-label="模型 ID"/>
        </Field>

        <Field label="模型名称">
          <input value={draft.displayName} placeholder={modelId} onChange={e => patch({ displayName: e.target.value })} aria-label="模型名称"/>
        </Field>

        <Field label="类型" icon={IconGrid}>
          <div className="mep-seg">
            {MODEL_TYPES.map(t => <button type="button" key={t.id} aria-pressed={draft.type === t.id} onClick={() => patch({ type: t.id })}>{t.label}</button>)}
          </div>
        </Field>

        <Field label="输入" icon={IconArrowDown}>
          <div className="mep-seg">
            {INPUT_MODALITIES.map(m => <button type="button" key={m.id} aria-pressed={draft.input.includes(m.id)} onClick={() => patch({ input: toggle(draft.input, m.id) })}>{m.label}</button>)}
          </div>
        </Field>

        <Field label="输出" icon={IconArrowUp}>
          <div className="mep-seg">
            {OUTPUT_MODALITIES.map(m => <button type="button" key={m.id} aria-pressed={draft.output.includes(m.id)} onClick={() => patch({ output: toggle(draft.output, m.id) })}>{m.label}</button>)}
          </div>
        </Field>

        <Field label="能力" icon={IconSparkles}>
          <div className="mep-seg">
            {MODEL_ABILITIES.map(a => <button type="button" key={a.id} aria-pressed={draft.abilities.includes(a.id)} onClick={() => patch({ abilities: toggle(draft.abilities, a.id) })}>{a.label}</button>)}
          </div>
        </Field>

        <Field label="上下文" icon={IconChart}>
          <div className="mep-seg">
            {CONTEXT_OPTIONS.map(o => <button type="button" key={o.value} aria-pressed={!customContext && draft.contextWindow === o.value} onClick={() => { setCustomContext(false); patch({ contextWindow: o.value }) }}>{o.label}</button>)}
            <button type="button" aria-pressed={customContext} onClick={() => setCustomContext(true)}>自定义</button>
          </div>
          {customContext && <input className="mep-num" type="number" min="0" step="1000" inputMode="numeric" value={draft.contextWindow || ''} placeholder="例如 128000" onChange={e => patch({ contextWindow: Number(e.target.value) || 0 })} aria-label="自定义上下文"/>}
        </Field>
      </>}

      {tab === 'advanced' && <>
        <h3 className="mep-section">供应商覆盖</h3>
        <p className="mep-desc">这里填的 Headers / Body 会真的发到这家接口。鉴权头（Authorization 等）不能覆盖；Body 不能改模型和消息，其余字段如 temperature 会按数字/布尔自动识别。</p>
        <button type="button" className="mep-wide" onClick={() => patch({ headers: [...draft.headers, { key: 'x-provider-rewrite', value: '' }] })}><IconPlus className="ui-icon-inline" size={14}/> 添加供应商覆盖</button>

        <div className="mep-plain-row"><span>自定义 Headers</span><button data-icon-action="" type="button" className="mep-add" aria-label="添加 Header" onClick={() => patch({ headers: [...draft.headers, { key: '', value: '' }] })}><IconPlus size={14}/></button></div>
        <div className="mep-kv-list">{pairs('headers')}</div>

        <div className="mep-plain-row"><span>自定义 Body</span><button data-icon-action="" type="button" className="mep-add" aria-label="添加 Body" onClick={() => patch({ body: [...draft.body, { key: '', value: '' }] })}><IconPlus size={14}/></button></div>
        <div className="mep-kv-list">{pairs('body')}</div>
      </>}

      {tab === 'tools' && <>
        <h3 className="mep-section">内置工具</h3>
        <p className="mep-desc">打开后会真的随请求发给这家接口，按它的协议翻译；这家不支持的组合不会硬塞。类型/输入/输出用于生图、语音等筛选，上下文用于请求预算。</p>
        <div className="mep-tools-list">
          <label className="mep-tool-row"><span><b>搜索</b><small>启用联网搜索集成</small></span><input type="checkbox" checked={!!draft.builtinTools.search} onChange={e => patchTools({ search: e.target.checked })}/></label>
          <label className="mep-tool-row"><span><b>URL 上下文</b><small>启用 URL 内容处理</small></span><input type="checkbox" checked={!!draft.builtinTools.urlContext} onChange={e => patchTools({ urlContext: e.target.checked })}/></label>
          <label className="mep-tool-row"><span><b>图像生成</b><small>启用图像生成功能</small></span><input type="checkbox" checked={!!draft.builtinTools.imageGeneration} onChange={e => patchTools({ imageGeneration: e.target.checked })}/></label>
        </div>
      </>}
    </div>

  </div>, document.body)
}
