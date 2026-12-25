export function sanitizeInlineStyle(style: string): string
export function normalizeRichText(text: string): string
export function markdownToHtml(text: string, options?: {softWrap?: boolean}): string
export function highlightedCode(text:string,language:unknown):string
export function partitionHtmlPreviews(text:string):Array<{kind:'markdown'|'preview';text:string}>
export function extractMath(text:string):{text:string;maths:Array<{tex:string;display:boolean}>}
export function markdownWithMath(text:string,options?:{softWrap?:boolean}):{html:string;maths:Array<{tex:string;display:boolean}>}
