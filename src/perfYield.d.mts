export function noteInteraction(): void
export function msSinceInteraction(): number
export function watchInteractions(): void
export function yieldToMain(): Promise<void>
export function waitForQuietIdle(options?: { quietMs?: number; pollMs?: number; signal?: AbortSignal; foregroundOnly?: boolean }): Promise<boolean>
