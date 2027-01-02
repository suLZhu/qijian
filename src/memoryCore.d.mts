export type IdentityCard={fields:Record<string,string>,bannedCallNames:string[],history:any[],proposals:any[]}
export type MemoryState={records:any[],unresolved:any[],threads:any[],notes:any[],tombstones:any[],surfaced:Record<string,number>}
export declare function blankIdentityCard():IdentityCard
export declare function normalizeIdentityCard(raw:unknown):IdentityCard
export declare function migrateIdentityFromUserSettings(perAssistant:any,roomName?:string):{card:IdentityCard,conflicts:any[]}
export declare function setIdentityField(card:any,field:string,value:string,opts?:any):any
export declare function banCallName(card:any,name:string,opts?:any):any
export declare function revertIdentityField(card:any,field:string):any
export declare function proposeIdentity(card:any,field:string,value:string,opts?:any):any
export declare function decideProposal(card:any,id:string,accept:boolean):any
export declare function identityContext(card:any):string
export declare function parseIdentityCorrection(text:string):any
export declare function applyIdentityCorrection(card:any,text:string,opts?:any):any
export declare function scanCorrectionSources(opts:any):any[]
export declare function blankMemoryState():MemoryState
export declare function normalizeMemoryState(raw:unknown,options?:{preserveLegacyCandidates?:boolean}):MemoryState
export declare function appendRecord(state:any,opts:any):any
export declare function supersedeRecord(state:any,id:string,opts:any):any
export declare function correctRecord(state:any,id:string,opts:any):any
export declare function cleanupRecord(state:any,id:string,opts?:any):any
export declare function restoreRecord(state:any,id:string,opts?:any):any
export declare function archiveRecord(state:MemoryState,id:string,opts?:{at?:number;restore?:boolean}):{state:MemoryState;record:any}
export declare function unresolvedOp(state:any,opts:any):any
export declare function threadClose(state:any,opts:any):any
export declare function addNote(state:any,opts:any):any
export declare function replyNote(state:any,id:string,opts:any):any
export declare function memoryTextMatches(query:string,text:string):boolean
export declare function searchRecords(state:any,opts?:any):any[]
export declare function markSurfacedRecords(state:any,hits:any[],at?:number):{state:MemoryState;changed:boolean}
export declare function surfaceRecords(state:any,opts?:any):any
export declare function sessionStart(state:any,opts?:any):any
export declare function sessionStartContext(state:any,opts?:any):string
export declare function migrateLegacyToCore(opts?:any):any
export const MEMORY_TOOLS:any[]
export declare function runMemoryTool(state:any,name:string,args?:any,ctx?:any):any
export const IDENTITY_FIELDS:string[]
export declare function levelOfLegacy(e?:any):string
export declare function anchorOfLegacy(e?:any):any
export declare function scrubDestroyed(state:any):any
export declare function enforceCoreCaps(state:any):any
export declare function mergeCoreStates(a:any,b:any):any
export declare function mergeIdentityCards(a:any,b:any):any
export declare function coreHistoryAllowed(state:any,message:any,opts?:any):boolean
export declare function coreHistoryEpoch(state:any):string
export declare function parseLatentHarvest(results:any):any[]
export declare function isLatentNoiseLine(text:string):boolean
export declare function countLatentLanded(parsedRecords:any[],coreState:any):number
export declare function assessLatentExport(raw:any):{complete:boolean,reasons:string[],extracted:number,total:number|null}
export declare function parseMaybeJson(v:any):any
export declare function fingerprint(text:string):string
export const CORE_CAPS:any
export declare function summariesFromLegacyMidTerm(value:any):any[]
export declare function traitsFromLegacyProfile(value:any):any[]
export declare function mergeTombstones(list:any):any[]
export declare function canonicalTombstones(value:any):any[]
export declare function canonicalStringList(value:any):string[]
export declare function pickRecordState(aState:string,aTime:number,bState:string,bTime:number):string
export declare function textMatchesDestroyedPrints(text:string,prints:Set<string>):boolean
export declare function destroyedPrintsForTexts(texts:string[]):string[]
export declare function collectLegacyMemoryEntries(value:any,opts?:any):{entries:{person:string,row:any}[],warnings:string[],unresolved:boolean}
export declare function parseStructuredJsonText(text:any):any
export declare function normalizeAnchor(anchor:any):any
export declare function isDestroyedText(state:any,text:string):boolean
export declare function createCoreHistoryFilter(state:any,opts?:any):(message:any)=>boolean
export const SESSION_CAPS:any

export function detachCoreConversationSource(state:any,sessionId:string,options?:{at?:number}):{state:any;changed:number}
