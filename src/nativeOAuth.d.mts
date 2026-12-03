export type OAuthLoginConfig = {
  channelId: string
  url: string
  callbackPrefixes: string[]
  state: string
  tokenUrl: string
  tokenBody: Record<string, string>
  tokenHeaders: Record<string, string>
  targetAccountId?: string
}
export type NativeLoginResult = { token: string; refreshToken: string; expiresIn: number; idToken?: string }
export type NativeOAuthAttempt = {
  channelId: string
  state: string
  targetAccountId: string
  url: string
  expiresAt: number
  status: 'pending' | 'exchanging' | 'success' | 'error'
  callbackAvailable: boolean
}
export function nativeOAuthAvailable(): boolean
export function startOAuthLogin(config: OAuthLoginConfig, signal?: AbortSignal): Promise<NativeLoginResult>
export function resumeOAuthLogin(): NativeOAuthAttempt | null
export function waitForOAuthLogin(state: string, signal?: AbortSignal): Promise<NativeLoginResult>
export function submitOAuthCallback(state: string, raw: string): void
export function reopenOAuthLogin(state: string): void
export function completeOAuthLogin(state: string): void
export function cancelOAuthLogin(state: string): void
export function openDeviceAuthorization(url: string, userCode: string): Promise<void>
