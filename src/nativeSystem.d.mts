export type SystemHandler = {
  onOpen?: (payload: unknown) => void
  onStatusChanged?: () => void
}

export declare function systemBridgeAvailable(): boolean
export declare function readSystemCapabilities(): unknown
export declare function openSystemSetting(id: string, ok?: boolean, sdk?: number): boolean
export declare function setGenerationForeground(payload: unknown): boolean
export declare function nativeTextZoomAvailable(): boolean
export declare function setAppTextZoom(scalePercent: number): boolean
export declare function showSystemNotification(payload: unknown): boolean
export declare function clearConversationNotifications(person: string, conversationId?: string): boolean
export declare function syncSystemChannels(channels: unknown[]): boolean
export declare function consumePendingOpen(): unknown
export declare function readNativeDelivered(): string[]
export declare function registerSystemHandlers(handler: SystemHandler): () => void

export declare const BACKUP_CHUNK_CHARS: number
export declare const BACKUP_LEGACY_MAX_CHARS: number
export declare function backupFilesAvailable(): boolean
export declare function saveBackupFile(name: string, content: string): { ok: boolean; name?: string; path?: string; error?: string; errorCode?: string; collision?: boolean; cleanupHandled?: boolean } | null
export declare function listBackupFiles(): { name: string; size: number; modifiedAt: number }[]
export declare function listBackupFilesStrict(): { name: string; size: number; modifiedAt: number }[]
export declare function readBackupFile(name: string): { ok: boolean; name?: string; content?: string; error?: string; errorCode?: string } | null
export declare function deleteBackupFile(name: string): boolean
export declare function utf8ByteLength(text: string): number
export declare function poolFilesAvailable(): boolean
export declare function listPoolFiles(): { name: string; size: number; modifiedAt: number }[]
export declare function listPoolFilesStrict(): { name: string; size: number; modifiedAt: number }[]
export declare function ensurePoolNomedia(): any
export declare function savePoolFile(name: string, bytes: Uint8Array, mime: string): Promise<any>
export declare function readPoolFile(name: string): Promise<any>
export declare function deletePoolFile(name: string): boolean
export declare function nativePoolOps(): any


export declare function openWidgetBrowser(url: string): boolean
export declare function openExternalUrl(url: string): boolean

export declare function nativeHttpStreamAvailable(): boolean
export declare function directModelFetch(url: string, options?: RequestInit): Promise<Response>
export declare function publicWebFetch(url: string, options?: RequestInit): Promise<Response>
export declare function publicWebFetchAvailable(): boolean
export declare function subscriptionModelFetch(url: string, options?: RequestInit): Promise<Response>

export declare function openNativeWebView(url: string, title?: string): boolean

export declare function readClipboardText(): Promise<string>
export declare function writeClipboardText(value:string):Promise<boolean>

export declare function appVersion(): string
export declare function appVersionCode(): number

export declare function requestWebCacheClear(): boolean
export declare function nativeResolveHostAvailable(): boolean
export declare function resolveHostNative(host: string): Promise<string[]>
