export declare function clipContextText(value: unknown, maxChars?: number): string
export declare function compactToolSchema(schema: unknown, maxChars?: number): Record<string, unknown>
export declare function takeWithinBudget(items: unknown[], maxChars?: number, perItemChars?: number): string[]
export declare function guardRequestBudget(messages: any[], maxChars?: number): { messages: any[]; total: number; trimmed: number }
