export const WORKFLOW_RETIRED_NOTE:string
export function workflowInstruction(workflow:any):string
export function planWorkflowMigration(workflows:any[],now?:number):any[]
export function migrateWorkflowsToLifeWorkflows(workflows:any[],options?:any):Promise<{plan:any[];migrated:any[];already:any[];unmigrated:any[];skipped:any[]}>
export const migrateWorkflowsToAlarms:typeof migrateWorkflowsToLifeWorkflows
