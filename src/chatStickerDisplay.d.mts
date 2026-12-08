type Markup={src?:string|null;alt?:string|null;title?:string|null}
type Guide={title?:string;content?:string;boundCharacters?:string[]}
export function chatStickerSource(value:unknown):string
export function isChatStickerMarkup(markup:Markup,known?:ReadonlySet<string>):boolean
export function collectWorldbookStickerSources(entries:readonly Guide[]):Map<string,Set<string>>
export function groupStickerParts(text:string,known?:ReadonlySet<string>):Array<string|{src:string;alt:string}>
