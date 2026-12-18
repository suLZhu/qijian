export type RepeatedTopic = {phrase:string;mentions:number;windows:number;days:number;anchors:unknown[];firstAt:string;lastAt:string;quote:string}
export type RepeatedCleanup = {rejected:number;labelsStripped:number;activeLegacy:{id:string;title:string}[]}
export function isNoisePhrase(phrase: string): boolean
export function isRepeatedMentionLegacy(row: unknown): boolean
export function repeatWeightFor(mentions: number): number
export function detectRepeatedMentions(conversations: unknown[], options?: { allow?: (conv: unknown, msg: unknown) => boolean; minMentions?: number; limit?: number }): RepeatedTopic[]
export function cleanupRepeatedMentions(person: string, options?: { db?: unknown; now?: number }): Promise<RepeatedCleanup>
export function listRepeatedMentionActiveLegacy(person: string, db?: unknown): Promise<{id:string;title:string;content:string;createdAt:string}[]>
export function applyRepeatedMentionWeights(person: string, conversations: unknown[], options?: { allow?: (conv: unknown, msg: unknown) => boolean; db?: unknown; now?: number; minMentions?: number; limit?: number }): Promise<{ created: number; topics: string[]; weighted: number } & RepeatedCleanup>
export function proposeRepeatedMentionCandidates(person: string, conversations: unknown[], options?: { allow?: (conv: unknown, msg: unknown) => boolean; db?: unknown; now?: number; minMentions?: number; limit?: number }): Promise<{ created: number; topics: string[]; weighted: number } & RepeatedCleanup>
export function listRepeatedMentionCandidates(person?: string, db?: unknown): Promise<unknown[]>
export function decideRepeatedMentionCandidate(person: string, id: string, accept: boolean, options?: { db?: unknown; now?: number; content?: string }): Promise<{ status: string; id?: string; lifecycle?: string }>
export function formatRepeatedMentionPush(candidates?: unknown[]): string
export function repeatedBlockedControl(phrase: string): string
