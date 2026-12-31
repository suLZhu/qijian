import {createContext} from 'react'

// Only explicit user-interface surfaces may provide a scope: which
// assistant's bubble this is, plus the message anchor so a favorite
// saved from a code/HTML block can jump back to the original chat.
// 身份（assistantId）与收藏可见性解耦：流式中/L3/糖罐里同一张卡
// 身份不变（状态桶同一份、context 同口径），只是 canFavorite 关掉
// 收藏按钮；private 标 L3 来源，收藏进用户罐但普通搜索不命中。
export type SugarJarScope={
  assistantId:string
  conversationId?:string
  messageId?:string
  authorName?:string
  source?:'group'
  canFavorite?:boolean
  private?:boolean
}
export const SugarJarScopeContext=createContext<SugarJarScope|null>(null)
