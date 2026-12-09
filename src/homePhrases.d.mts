export const HOME_PHRASE_REFRESH_DAYS: readonly [1,3,7,14,30]
export const HOME_PHRASE_ROTATION_MS: number
export const HOME_PHRASE_RETRY_MS: number
export type HomePhraseDeck={enabled:boolean;refreshDays:number;phrases:string[];authoredAt:number;retryAt:number}
export function parseHomePhrases(raw:unknown):string[]
export function normalizeHomePhrases(raw:unknown):HomePhraseDeck
export function nextHomePhraseRefresh(deck?:HomePhraseDeck):number
export function currentHomePhrase(deck:HomePhraseDeck|undefined,assistantId:string,now:number):string
