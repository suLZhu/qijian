import { useState } from 'react'
import { memorySourceWindow, type MemorySourceConversation } from './memorySource.mjs'
import type { MemoryRecord } from './memoryGovernance'
import { QjChevron } from './icons'

export function MemorySourceDetails({ record, person, conversations }: {
  record: MemoryRecord
  person: string
  conversations: MemorySourceConversation[]
}) {
  const [before, setBefore] = useState(2)
  const [after, setAfter] = useState(2)
  const [limit, setLimit] = useState(12)
  if (!record.sourceConversationId && !record.source?.coreQuote) return null
  const source = memorySourceWindow(record, person, conversations, before, after, limit)
  return <details>
    <summary><span className="qj-disclosure-label">来源原文</span><QjChevron/></summary>
    {source ? <>
      {source.at && <time dateTime={source.at}>{new Date(source.at).toLocaleString('zh-CN')}</time>}
      {source.moreBefore && <button type="button" onClick={() => { setBefore(before + 5); setLimit(limit + 10) }}>向前展开<QjChevron open/></button>}
      {source.messages.map((message, index) => <p className="memory-sheet-content" key={message.id || index}>
        {message.role === 'user' ? '用户' : '助手'}：{message.content}
      </p>)}
      {!!source.omitted && <button type="button" onClick={() => setLimit(limit + 20)}>展开锚点之间的消息<QjChevron/></button>}
      {source.moreAfter && <button type="button" onClick={() => { setAfter(after + 5); setLimit(limit + 10) }}>向后展开<QjChevron/></button>}
    </> : record.source?.coreQuote ? <p>{record.source.coreQuote}</p> : <p>当前设备找不到这条记忆对应的原文。</p>}
  </details>
}
