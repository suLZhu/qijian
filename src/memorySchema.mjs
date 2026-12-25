// 共库 IDB 分区/scope 基础设施（相册/情绪/夜梦共用）。
// 旧记忆记录 normalize/revise/merge 已随旧管线删除；记忆唯一源是 memoryCore。
export const MEMORY_PARTITION = Object.freeze({workspaceId:'local', userId:'local', personaVersion:'1'})
export const MEMORY_SCOPE = ['workspaceId','userId','assistantId','personaVersion']
export const memoryScope = (assistantId, partition = MEMORY_PARTITION) =>
  [partition.workspaceId, partition.userId, assistantId, partition.personaVersion]
export function inMemoryPartition(value,partition=MEMORY_PARTITION) {
  return Object.keys(MEMORY_PARTITION).every(key=>(value?.[key] ?? MEMORY_PARTITION[key])===partition[key])
}
export const memoryKey = record => [...MEMORY_SCOPE.map(key => record[key]), record.id]
export function memoryIdempotencyKey(sessionId, assistantMessageId, taskType) {
  if (![sessionId, assistantMessageId, taskType].every(value => typeof value === 'string' && value)) return undefined
  return JSON.stringify([sessionId, assistantMessageId, taskType])
}
