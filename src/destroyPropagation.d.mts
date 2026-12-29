export const DESTROYED_INTERCEPT_KEY:string
export const DESTROYED_INTERCEPT_NOTICE:string
export declare function destroyedPhrases(record:any):string[]
export declare function textMatchesDestroyed(text:string,phrases:string[]):boolean
export declare function scrubDestroyedSentences(text:string,phrases:string[]):string
export declare function destroyedFingerprints(record:any):string[]
export declare function textMatchesFingerprints(text:string,fingerprints:Set<string>):boolean
export declare function readDestroyedIntercept(person:string,storage?:any):Set<string>
export declare function destroyedSourceMatches(fingerprints:Set<string>,sessionId:string,messageId:string):boolean
export declare function scrubDestroyedEvidence(text:string,fingerprints:Set<string>,sessionId?:string,messageId?:string):string
export declare function rememberDestroyedIntercept(person:string,record:any,storage?:any):number
export declare function interceptDestroyedText(text:string,fingerprints:Set<string>):{text:string,hit:boolean}
export declare function interceptDestroyedResult(result:any,fingerprints:Set<string>):{result:any,hit:boolean}
export declare function discoverCorePersons(storage?:any):string[]
export declare function propagateDestroy(person:string,record:any,opts?:any):Promise<{failures:string[],persons:string[]}>

export function detachConversationSource(person:string,sessionId:string,options?:any):Promise<{changed:string[];removedVectors:number}>
