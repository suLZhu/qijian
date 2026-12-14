export type ChatDisplayPrefs = {
  toolsEnabled: boolean
  toolMountMode: 'adaptive' | 'full'
  historyMode: 'lean' | 'standard'
  streamOutput: boolean
  timeEnabled: boolean
  weatherCity: string
  lastChatEnabled: boolean
  locationEnabled: boolean
  locationLabel: string
  fontSize: number
  avatarSize: number
  avatarShape: 'circle' | 'square'
  assistantAvatar: boolean
  userAvatar: boolean
  assistantName: boolean
  userName: boolean
  time: boolean
  timePos: 'above' | 'below'
  token: boolean
  showReasoning: boolean
  autoTranslateReasoning: boolean
  showReasoningDuration: boolean
  showToolCalls: boolean
  toolRoundLimit: 5 | 10 | 15 | 20 | 30
}

export const CHAT_DISPLAY_KEY: string
export const CHAT_DISPLAY_EVENT: string
export const DEFAULT_CHAT_DISPLAY: ChatDisplayPrefs
export function normalizeChatDisplay(raw: unknown): ChatDisplayPrefs
export function loadChatDisplay(): ChatDisplayPrefs
export function saveChatDisplay(next: Partial<ChatDisplayPrefs>): ChatDisplayPrefs
export function formatMessageTime(msg: { at?: string; usage?: { at?: string } }): string

export function messageDate(msg?: { at?: string; usage?: { at?: string } }): Date | null
export function messageDetailTime(date: Date | null, now?: Date): string
export function chatTimeDivider(date: Date | null, previous: Date | null, now?: Date): string
