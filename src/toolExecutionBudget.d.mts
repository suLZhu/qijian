export interface ToolExecutionBudget {
  readonly roundLimit: number
  readonly turnRoundLimit: number
  readonly maxCalls: number
  readonly executedCalls: number
  tryStartTool(): boolean
  extendForMetadataRound(progress: boolean): boolean
  isLastRound(roundIndex: number): boolean
}
export function createToolExecutionBudget(options?: { roundLimit?: number; maxCalls?: number }): ToolExecutionBudget
export function ownTimeRoundLimit(pref?: number): number
