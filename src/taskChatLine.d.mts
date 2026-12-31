export function routineTaskDetails(routines?: Array<{ time?: string; name?: string; instruction?: string }>): string
export function checkpointTaskDetails(checkpoint?: { reason?: string; goal?: string; state?: string } | null): string
export function trialTaskDetails(row?: { kind?: string; time?: string; name?: string; reason?: string; goal?: string } | null): string
export function hasChatTaskLine(message?: { id?: string; taskRunId?: string; taskDetails?: string; contextNote?: string } | null): boolean
export function isWorkflowTriggerMessage(message?: { taskRunId?: string; taskDetails?: string; contextNote?: string } | null): boolean
export function workflowTriggerCaption(...details: Array<string | undefined | null>): string
