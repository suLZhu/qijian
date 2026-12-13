export const WORKFLOW_RETIRED_NOTE:string
export function workflowInstruction(workflow:any):string
export function planWorkflowMigration(workflows:any[],now?:number):any[]
export function migrateWorkflowsToAlarms(workflows:any[],options?:any):{plan:any[];migrated:any[];skipped:any[]}
