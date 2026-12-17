type UsageCounts = {
  promptTokens?: number
  completionTokens?: number
  cachedTokens?: number
  cacheReadTokens?: number
  reasoningTokens?: number
}
export declare function mergeStreamUsageSnapshot(round: UsageCounts, usage: unknown): boolean
export declare function summarizeUsageRounds(rounds: readonly UsageCounts[]): Required<UsageCounts>
