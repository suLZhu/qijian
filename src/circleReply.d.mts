export class CircleReplyError extends Error {}
export function circleReplyHint(error: unknown): string
export function circleReplyHttpHint(status: number, detail?: unknown): string
export function readCircleReply(response: Response): Promise<string>
export function circleReplyText(data: unknown): string
