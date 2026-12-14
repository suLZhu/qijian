export type EmotionTag = '悸动' | '渴慕' | '撩拨' | '沉溺' | '偏爱' | '妒意' | '委屈' | '嗔怒' | '戏谑' | '雀跃' | '思念' | '平淡' | '害羞' | '无奈' | '疑惑' | '坏笑' | '困倦'
export interface EmotionState {
  primaryEmotion: EmotionTag
  secondaryEmotion?: EmotionTag
  emotionIntensity: 1 | 2 | 3 | 4 | 5
  confidence?: number
  innerPhrase: string
}
export type EmotionRequest = {stream:false;temperature:number;messages:{role:string;content:string}[]}
export const EMOTION_TAGS: readonly EmotionTag[]
export const EMOTION_FACES: Readonly<Record<EmotionTag,string>>
export function cleanInnerPhrase(value:unknown):string
export function normalizeEmotionState(value:unknown):EmotionState|null
export function parseEmotionResponse(value:unknown):EmotionState|null
export function buildEmotionRequest(userText:string,assistantText:string):EmotionRequest
export function classifyTurnEmotion(input:{userText:string;assistantText:string;request:(body:EmotionRequest,signal?:AbortSignal)=>Promise<Response>;signal?:AbortSignal}):Promise<EmotionState|null>

export function classifyLocalTurnEmotion(assistantText: unknown): ReturnType<typeof normalizeEmotionState>
export const EMOTION_DECAY_MS:number
export function decayedEmotion(state:EmotionState|null,turnOrder:number,now?:number):EmotionState|null
export function nextEmotionForReply(assistantText:unknown,streak?:number):{state:EmotionState|null;streak:number}
