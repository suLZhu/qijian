// 互动卡片渲染：L1 单选卡 + L2 追问胶囊/确认卡。
// 骨架几何在这里定死，颜色/字体全走主题变量（花笺/夜白只装饰不改几何）。
// 图标走 IconImage（icons.tsx），不用内联 svg（Android WebView 隐形）。
import { Fragment, memo, useMemo, type ReactNode } from 'react'
import { IconCheck, IconClose } from './icons'
import {
  parseTagletBlocks, tagletResolutionFor,
  type TagletBlock, type TagletResolution, type TagletResolutions,
} from './tagletCards.mjs'
import './TagletCards.css'

export type TagletChoose = (blockKey: string, resolution: TagletResolution, sendText: string) => void

function OptionCard({ block, resolution, disabled, onChoose }: {
  block: Extract<TagletBlock, { kind: 'option' }>
  resolution: TagletResolution | null
  disabled?: boolean
  onChoose?: TagletChoose
}) {
  const resolved = Boolean(resolution)
  return <div className={'qj-taglet-card qj-taglet-option' + (resolved ? ' is-resolved' : '')}
    role="group" aria-label={block.question || '请选择'}>
    {block.question && <p className="qj-taglet-question">{block.question}</p>}
    <div className="qj-taglet-choices">
      {block.choices.map(choice => {
        const picked = resolution?.choice === choice
        return <button key={choice} type="button" className={'qj-taglet-choice' + (picked ? ' is-picked' : '')}
          disabled={disabled || resolved || !onChoose} aria-pressed={picked}
          onClick={() => onChoose?.(block.blockKey,
            { choice, at: new Date().toISOString() }, choice)}>
          <span className="qj-taglet-choice-text">{choice}</span>
          {picked && <IconCheck size={16}/>}
        </button>
      })}
    </div>
    {resolved && <p className="qj-taglet-resolved-note" role="status">已选：{resolution!.choice}</p>}
  </div>
}

function ConfirmCard({ block, resolution, disabled, onChoose }: {
  block: Extract<TagletBlock, { kind: 'action'; actionType: 'confirm' }>
  resolution: TagletResolution | null
  disabled?: boolean
  onChoose?: TagletChoose
}) {
  const resolved = Boolean(resolution)
  const meta = [block.tag, block.dueAt].filter(Boolean).join(' · ')
  const choose = (outcome: 'confirmed' | 'cancelled', sendText: string) =>
    onChoose?.(block.blockKey, { choice: sendText, outcome, at: new Date().toISOString() }, sendText)
  return <div className={'qj-taglet-card qj-taglet-confirm' + (resolved ? ' is-resolved' : '')}
    role="group" aria-label={'确认：' + block.title}>
    <p className="qj-taglet-confirm-title">{block.title}</p>
    {block.note && <p className="qj-taglet-confirm-note">{block.note}</p>}
    {meta && <p className="qj-taglet-confirm-meta">{meta}</p>}
    <div className="qj-taglet-confirm-actions">
      <button type="button" className={'qj-taglet-confirm-yes' + (resolution?.outcome === 'confirmed' ? ' is-picked' : '')}
        disabled={disabled || resolved || !onChoose}
        onClick={() => choose('confirmed', block.confirmText)}>
        {resolution?.outcome === 'confirmed' && <IconCheck size={15}/>}{block.confirmLabel}
      </button>
      <button type="button" className={'qj-taglet-confirm-no' + (resolution?.outcome === 'cancelled' ? ' is-picked' : '')}
        disabled={disabled || resolved || !onChoose}
        onClick={() => choose('cancelled', block.cancelText)}>
        {resolution?.outcome === 'cancelled' && <IconClose size={15}/>}{block.cancelLabel}
      </button>
    </div>
    {resolved && <p className="qj-taglet-resolved-note" role="status">
      {resolution!.outcome === 'cancelled' ? '已取消' : '已确认'}：{resolution!.choice}
    </p>}
  </div>
}

/**
 * 一段助手回复 → 正文（renderText 决定私聊 Markdown / 群聊表情贴纸）+ 卡片。
 * streaming 时未闭合卡片只显示克制占位，半截 JSON 不上屏。
 */
export const TagletMessageText = memo(function TagletMessageText({ text, streaming, resolutions, disabled, onChoose, renderText }: {
  text: string
  streaming?: boolean
  resolutions?: TagletResolutions
  disabled?: boolean
  onChoose?: TagletChoose
  renderText: (text: string) => ReactNode
}) {
  const blocks = useMemo(() => parseTagletBlocks(text, { streaming }), [text, streaming])
  // 连续追问胶囊排成一行，其余块顺序渲染。
  const rows: Array<TagletBlock | Array<Extract<TagletBlock, { kind: 'action'; actionType: 'prompt' }>>> = []
  for (const block of blocks) {
    if (block.kind === 'text' && !block.text.trim()) continue // 卡间空白不拆胶囊行
    const last = rows[rows.length - 1]
    if (block.kind === 'action' && block.actionType === 'prompt') {
      if (Array.isArray(last)) last.push(block)
      else rows.push([block])
    } else rows.push(block)
  }
  return <>{rows.map((row, index) => {
    if (Array.isArray(row)) {
      return <div key={index} className="qj-taglet-pills" role="group" aria-label="快捷回复">
        {row.map(block => {
          const resolution = tagletResolutionFor(blocks, resolutions, block)
          const picked = resolutions?.[block.blockKey]?.choice === block.sendText
          return <button key={block.blockKey} type="button"
            className={'qj-taglet-pill' + (picked ? ' is-picked' : '')}
            disabled={disabled || Boolean(resolution) || !onChoose} aria-pressed={picked}
            onClick={() => onChoose?.(block.blockKey,
              { choice: block.sendText, at: new Date().toISOString() }, block.sendText)}>
            {picked && <IconCheck size={14}/>}<span>{block.title}</span>
          </button>
        })}
      </div>
    }
    if (row.kind === 'text') return <Fragment key={index}>{renderText(row.text)}</Fragment>
    if (row.kind === 'pending')
      return <p key={index} className="qj-taglet-pending" role="status">
        {row.cardKind === 'option' ? '正在生成选项…' : '正在生成快捷回复…'}
      </p>
    const resolution = tagletResolutionFor(blocks, resolutions, row)
    if (row.kind === 'option')
      return <OptionCard key={index} block={row} resolution={resolution} disabled={disabled} onChoose={onChoose}/>
    if (row.kind === 'action' && row.actionType === 'confirm')
      return <ConfirmCard key={index} block={row} resolution={resolution} disabled={disabled} onChoose={onChoose}/>
    return null
  })}</>
})
