export declare const OPEN_WEB_PAGE_EVENT: string
export declare function isOpenableWebUrl(value: unknown): boolean
export declare function openInAppBrowser(url: string, title?: string, options?: { publicOnly?: boolean }): 'native' | 'inapp' | 'external' | ''
