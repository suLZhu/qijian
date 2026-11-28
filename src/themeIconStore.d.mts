export function getThemeIcons(): Readonly<Record<string, string>>
export function subscribeThemeIcons(listener: () => void): () => void
export function setThemeIcons(next?: Record<string, string> | null): void
