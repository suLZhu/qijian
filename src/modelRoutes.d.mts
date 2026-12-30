export type ModelRoute = {
  id: string
  logicalId: string
  label: string
  source: 'api' | 'subscription'
  vendorId: string
  keyId: string
  apiKey: string
  baseUrl: string
  apiPath: string
  chatUrl: string
  model: string
  enabled: boolean
  primary: boolean
  priority: number
  createdAt: string
}

export type RouteRequestParams = {
  routeId: string
  label: string
  source: 'api' | 'subscription'
  vendorId?: string
  aggregate?: boolean
  cooldownMs?: number
  cooldownUntil?: number
  providerProtocol?: string
  endpoint: string
  chatUrl: string
  apiPath: string
  apiKeys: string[]
  model: string
  specExtras?: import('./modelSpecs.mjs').SpecExtras | null
}

export declare const ROUTES_STORAGE_KEY: string
export declare const MAX_ROUTE_ATTEMPTS: number
export declare const MAX_ROUTES_PER_MODEL: number

export declare function logicalModelId(value: unknown): string
export declare function blankRoute(logicalId: string, patch?: Partial<ModelRoute>, id?: string): ModelRoute
export declare function normalizeRoute(raw: unknown): ModelRoute | null
export declare function normalizeRoutes(raw: unknown): ModelRoute[]
export declare function routesForModel(routes: unknown, logicalId: string): ModelRoute[]
export declare function setPrimaryRoute(routes: ModelRoute[], logicalId: string, routeId: string): ModelRoute[]
export declare function planRouteOrder(routes: ModelRoute[], logicalId: string, options?: { fixedRouteId?: string; maxAttempts?: number }): ModelRoute[]
export declare function normalizedRouteEndpoint(value: unknown): string
export declare function routeVendorMatch(route: Partial<ModelRoute> | null, vendor: {id:string;endpoint?:string;keys?:{id:string;value?:string}[]} | null | undefined): string
export declare function routeInlineKeyVendor(route: Partial<ModelRoute> | null, vendors?: unknown): {id:string} | undefined
export declare function routeRequestParams(route: ModelRoute | null, vendors?: unknown, fallbackKeys?: string[]): RouteRequestParams | null
export declare function buildRoutePlan(args: {
  routes?: ModelRoute[]
  logicalId?: string
  vendors?: unknown
  subscriptions?: import('./subscriptionChannels.mjs').SubscriptionAccount[]
  fallbackKeys?: string[]
  binding?: { fixedRouteId?: string }
  maxAttempts?: number
}): RouteRequestParams[]

export function buildAggregatePlan(group:import('./routeState.mjs').RouteAggregate,logicalId:string,vendors?:import('./vendors.mjs').Vendor[],subscriptions?:import('./subscriptionChannels.mjs').SubscriptionAccount[],health?:Record<string,number>):RouteRequestParams[]
export function aggregateNodeIssues(group:import('./routeState.mjs').RouteAggregate,logicalId:string,vendors?:import('./vendors.mjs').Vendor[],subscriptions?:import('./subscriptionChannels.mjs').SubscriptionAccount[]):{label:string;reason:string}[]
export function aggregateUnavailableText(group:import('./routeState.mjs').RouteAggregate,logicalId:string,vendors?:import('./vendors.mjs').Vendor[],subscriptions?:import('./subscriptionChannels.mjs').SubscriptionAccount[]):string
