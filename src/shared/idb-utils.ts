/**
 * 通用 IndexedDB 工具函数
 */

import { topLevelWindow_ACU } from './env';

export function isIndexedDbAvailable_ACU(): boolean {
    return !!(topLevelWindow_ACU && (topLevelWindow_ACU as any).indexedDB);
}

export function idbRequestToPromise_ACU(req: any): Promise<any> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
    });
}
