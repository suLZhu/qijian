export function linkAbortSignals(signals: Array<AbortSignal | null | undefined>): { signal: AbortSignal; dispose: () => void }
export function requestDeadline(parent: AbortSignal, timeoutMs: number): { signal: AbortSignal; dispose: () => void }
