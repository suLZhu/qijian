export function subscriptionNeedsRefresh(account:any,now?:number):boolean
export function refreshSubscriptionToken(account:any,post:any,signal?:AbortSignal):Promise<{token:string;refreshToken:string;tokenExpiresAt:string}>
