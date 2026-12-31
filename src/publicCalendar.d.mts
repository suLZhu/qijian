export const PUBLIC_CALENDAR_KEY:string
export const PUBLIC_CALENDAR_EVENT:string
export type PublicTodo={id:string;day:string;text:string;done:boolean}
export function readCalendarRows(storage?:Storage):Array<PublicTodo&{assistantId?:string}>
export function readPublicCalendar(storage?:Storage):PublicTodo[]
export function updatePublicCalendar(transform:(rows:PublicTodo[])=>PublicTodo[],storage?:Storage):PublicTodo[]
export function publicCalendarToolSchema():{type:'function';function:{name:string;description:string;parameters:Record<string,unknown>}}
export function runPublicCalendarTool(args:Record<string,unknown>,storage?:Storage):Record<string,unknown>
