import type { ReactNode } from 'react'
import './MessageBubbleMenu.css'

// 微信式浮起菜单：轻点/长按气泡浮起，两行网格，图标+小字，
// 浮在气泡上方不推开内容，点别处自动收（外层 outside 监听负责）。
// 私聊与群聊共用这一套，不再有第二套操作栏。
export type BubbleMenuItem = {
  id: string
  label: string
  icon: ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
}

export function MessageBubbleMenu({ items, mine }: { items: BubbleMenuItem[]; mine?: boolean }) {
  if (!items.length) return null
  return <div className={'qj-bubble-menu' + (mine ? ' is-mine' : '')} role="menu" aria-label="消息操作">
    {items.map(item => <button key={item.id} type="button" role="menuitem"
      className={'qj-bubble-menu-item' + (item.danger ? ' is-danger' : '')}
      aria-label={item.label} disabled={item.disabled}
      onClick={event => { event.stopPropagation(); item.onClick() }}>
      <span className="qj-bubble-menu-icon" aria-hidden="true">{item.icon}</span>
      <span className="qj-bubble-menu-label">{item.label}</span>
    </button>)}
  </div>
}
