export class CircleReplyError extends Error {}
export function circleReplyHint(error: unknown): string
export function circleReplyHttpHint(status: number): string
export function readCircleReply(response: Response): Promise<string>
