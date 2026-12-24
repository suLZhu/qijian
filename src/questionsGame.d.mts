export const QUESTIONS_KEY:string
export const QUESTIONS_EVENT:string
export const PRACTICE_QUESTIONS:readonly string[]
export type QuestionsSource='practice'|'personal'|'custom'|'assistant'
export type QuestionsHuman={text:string;skipped:boolean;at:number}
export type QuestionsAssistant={assistantId:string;text:string;skipped:boolean;at:number}
export type QuestionsRound={human:QuestionsHuman|null;assistants:QuestionsAssistant[];revealed:boolean}
export type QuestionsSession={id:string;players:string[];source:QuestionsSource;questionAuthor?:string;questions:string[];rounds:QuestionsRound[];index:number;startedAt:number}
export type QuestionsState={version:1;pack:string[]|null;sessions:QuestionsSession[]}
export function validQuestionsState(state:unknown):state is QuestionsState
export function questionsStorageNotice():string
export function readQuestionsState(storage?:Storage):QuestionsState
export function importQuestionsPack(raw:unknown,storage?:Storage,mode?:'replace'|'merge'):QuestionsState
export function clearQuestionsPack(storage?:Storage):QuestionsState
export function skipQuestionsAssistant(id:string,index:number,assistantId:string,storage?:Storage,now?:number):QuestionsState
export function startQuestionsSession(input:{players:string[];source:QuestionsSource;question?:string;questionAuthor?:string},storage?:Storage,now?:number):{state:QuestionsState;sessionId:string}
export function submitQuestionsHuman(id:string,index:number,answer:{text?:string;skipped?:boolean},storage?:Storage,now?:number):QuestionsState
export function questionsRequest(question:string):{kind:'questions';useRecent:true;prompt:string}
export function askQuestionsAssistant(input:{sessionId:string;index:number;assistantId:string;onReply:(assistantId:string,request:ReturnType<typeof questionsRequest>,signal:AbortSignal)=>Promise<string>;signal:AbortSignal},storage?:Storage):Promise<QuestionsState>
export function revealQuestions(id:string,index:number,storage?:Storage):QuestionsState
export function advanceQuestions(id:string,index:number,storage?:Storage):QuestionsState
export function deleteQuestionsSession(id:string,storage?:Storage):QuestionsState
export function visibleQuestionAnswers(session:QuestionsSession,index:number):{human:QuestionsHuman;assistants:QuestionsAssistant[]}|null

import type {GameReply} from './gameModuleTypes'
export function questionGenerationRequest(previous?:string[]):{kind:'questions';purpose:'question';useRecent:false;prompt:string}
export function generateQuestionsSession(input:{players:string[];assistantId:string;onReply:GameReply;signal:AbortSignal},storage?:Storage):Promise<{state:QuestionsState;sessionId:string}>
export function nextGeneratedQuestion(input:{sessionId:string;index:number;onReply:GameReply;signal:AbortSignal},storage?:Storage):Promise<QuestionsState>
