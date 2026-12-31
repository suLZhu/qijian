export function compactToolSchemaPreserving(schema: unknown, maxChars?: number): any
export function repairKnownToolSchema(name: string, schema: unknown): any
export function normalizeMcpInputSchema(schema: unknown): any
export const MAX_TOOL_SCHEMA_CHARS: number
export function summarizeToolDescription(description: unknown, options?: { mountedNames?: string[]; toolName?: string; maxChars?: number }): string
export function normalizeToolArguments(args: unknown, schema: unknown): { args: Record<string, any>; notes: Array<{ path: string; action: string; kept?: string }> }
export function requiredArgumentProblem(args: unknown, schema: unknown, toolName?: string): string
export function classifyToolFailure(message: unknown, status?: number, toolName?: string): string
export function isWriteToolName(name: string): boolean
export function toolFailurePolicy(input: { kind: string; toolName?: string; validationFailures?: number; transientFailures?: number }): { retry: string; stopTool: boolean; note: string }
export function toolCallSignature(name: string, args: unknown): string
export const TOOL_USE_GUIDANCE: string
