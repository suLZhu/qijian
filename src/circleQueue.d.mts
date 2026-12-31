export type CircleQueueJob = {
  id:string;userMessageId:string;targetIds:string[];fishRoundId?:string
  status:'pending'|'running'|'needs_review';createdAt:number
}
export const CIRCLE_QUEUE_KEY:string
export function circleQueueKey(groupKey:string):string
export function loadCircleQueue(storage:Storage,groupKey:string):CircleQueueJob[]
export function saveCircleQueue(storage:Storage,groupKey:string,jobs:CircleQueueJob[]):CircleQueueJob[]
export function enqueueCircleJob(jobs:CircleQueueJob[],job:Omit<CircleQueueJob,'status'>):CircleQueueJob[]
export function patchCircleJob(jobs:CircleQueueJob[],id:string,status:CircleQueueJob['status']):CircleQueueJob[]
export function removeCircleJob(jobs:CircleQueueJob[],id:string):CircleQueueJob[]
export function recoverCircleQueue(jobs:CircleQueueJob[],rows:{id:string}[]):
  {jobs:CircleQueueJob[];run:CircleQueueJob[];review:CircleQueueJob[]}
export function takeCircleBatch(jobs:CircleQueueJob[]):
  {jobs:CircleQueueJob[];userMessageIds:string[];targetIds:string[];blockedByReview:boolean}
export function patchCircleJobs(jobs:CircleQueueJob[],ids:string[],status:CircleQueueJob['status']):CircleQueueJob[]
export function removeCircleJobs(jobs:CircleQueueJob[],ids:string[]):CircleQueueJob[]
export function persistCircleBatchForDispatch(storage:Storage,groupKey:string,jobs:CircleQueueJob[],ids:string[]):{ok:boolean;jobs:CircleQueueJob[];error:unknown}
export function reconcileCircleQueueAfterRestore(jobs:CircleQueueJob[],rows:{id:string}[]):{jobs:CircleQueueJob[];kept:number;dropped:number;isolated:number}
