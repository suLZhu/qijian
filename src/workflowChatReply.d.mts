import type { Workflow,WorkflowStep } from './workflows.mjs'
export declare const NATURAL_WORKFLOW_REQUEST:string
export declare function looksLikeWorkflowInstructions(value:unknown):boolean
export declare function workflowStepForReply(workflow:Workflow,step:WorkflowStep):WorkflowStep
export declare function workflowConversation<T extends {id:string;archived?:boolean;messages?:ReadonlyArray<{role:string;id?:string;at?:string;taskRunId?:string;nonFactual?:boolean;pending?:boolean;streaming?:boolean}>}>(conversations:ReadonlyArray<T>,activeId?:string,now?:number):T|undefined
export declare function workflowChatHistory(history:ReadonlyArray<{role?:string;content?:string;at?:string;taskRunId?:string;nonFactual?:boolean;privacyLevel?:string;streaming?:boolean;pending?:boolean}>,now?:number):{timing:string;transcript:Array<{说话人:string;内容:string}>}
export declare function workflowReplyText(raw:unknown,prompt?:string):string
