export function detectRepeatedMentions(conversations: unknown[], options?: { allow?: (conv: unknown, msg: unknown) => boolean; minMentions?: number; limit?: number }): unknown[]
export function proposeRepeatedMentionCandidates(person: string, conversations: unknown[], options?: { allow?: (conv: unknown, msg: unknown) => boolean; db?: unknown; now?: number; minMentions?: number; limit?: number }): Promise<{ created: number; topics: string[] }>
export function listRepeatedMentionCandidates(person: string, db?: unknown): Promise<unknown[]>
export function decideRepeatedMentionCandidate(person: string, id: string, accept: boolean, options?: { db?: unknown; now?: number; content?: string }): Promise<{ status: string; id?: string; lifecycle?: string }>
export function formatRepeatedMentionPush(candidates: unknown[]): string
