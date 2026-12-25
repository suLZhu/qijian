import {createContext} from 'react'

// Only explicit user-interface surfaces may provide a scope: which
// assistant's bubble this is, plus the message anchor so a favorite
// saved from a code/HTML block can jump back to the original chat.
export type SugarJarScope={
  assistantId:string
  conversationId?:string
  messageId?:string
  authorName?:string
  source?:'group'
}
export const SugarJarScopeContext=createContext<SugarJarScope|null>(null)
