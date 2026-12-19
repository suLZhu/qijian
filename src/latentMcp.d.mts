export const LATENT_PEOPLE: string[]
export const LATENT_CONNECTION_NAME: string
export const isLatentReadTool: (name: string) => boolean
export const isLatentWriteTool: (name: string) => boolean
export const isLatentAllowedTool: (name: string) => boolean
export const isLatentToolAllowedInContext: (name: string, context?: string) => boolean
export function sanitizeLatentArguments(args: unknown, context?: string): Record<string, unknown>
export function normalizeLatentUrl(raw: string): string
export const latentTokenFor: (connection: unknown, person: string) => string
export function publicMcpConnection<T extends Record<string, unknown>>(row: T): Omit<T, 'token' | 'headers' | 'assistantTokens'>
export function sanitizeLatentCatalogForBackup(value: string): string

export const LATENT_USE_GUIDANCE: string
export function isPlainChatAcknowledgment(text: unknown): boolean
export function latentRecallWanted(text: unknown): boolean
export function latentAppendProblem(args: unknown): string
