import { getChatArray_ACU, saveChatMetadataToHost_ACU } from '../chat/chat-service';
import {
    type ExternalWorldbookCachePositionKey_ACU,
    getCurrentVectorMemoryConfig_ACU,
} from '../vector/vector-memory-config';
import { SillyTavern_API_ACU } from '../../shared/host-api';
import { logDebug_ACU, logWarn_ACU } from '../../shared/utils';
import { getDynamicContextWindowPromptStartIndex_ACU } from './dynamic-context-window';
import {
    currentChatFileIdentifier_ACU,
    isQuietLikeGeneration_ACU,
} from './state-manager';

export const EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU = 'TavernDB_ACU_ExternalWorldbookCacheState';
const EXTERNAL_WORLDBOOK_CACHE_STATE_VERSION_ACU = 1;
const PROMPT_PASS_FAILSAFE_TIMEOUT_MS_ACU = 60_000;
const PENDING_PASS_CONTEXT_TTL_MS_ACU = 60_000;

const ST_POSITION_CODE_TO_KEY_ACU: Record<number, ExternalWorldbookCachePositionKey_ACU> = {
    0: 'before',
    1: 'after',
    2: 'ANTop',
    3: 'ANBottom',
    4: 'atDepth',
    5: 'EMTop',
    6: 'EMBottom',
    7: 'outlet',
};

const STRING_POSITION_TO_KEY_ACU: Record<string, ExternalWorldbookCachePositionKey_ACU> = {
    before: 'before',
    before_char: 'before',
    before_character_definition: 'before',
    after: 'after',
    after_char: 'after',
    after_character_definition: 'after',
    ANTop: 'ANTop',
    an_top: 'ANTop',
    before_author_note: 'ANTop',
    ANBottom: 'ANBottom',
    an_bottom: 'ANBottom',
    after_author_note: 'ANBottom',
    atDepth: 'atDepth',
    at_depth: 'atDepth',
    at_depth_as_system: 'atDepth',
    at_depth_as_user: 'atDepth',
    at_depth_as_assistant: 'atDepth',
    EMTop: 'EMTop',
    em_top: 'EMTop',
    before_example_messages: 'EMTop',
    EMBottom: 'EMBottom',
    em_bottom: 'EMBottom',
    after_example_messages: 'EMBottom',
    outlet: 'outlet',
};

const POSITION_SORT_RANK_ACU: Record<ExternalWorldbookCachePositionKey_ACU, number> = {
    before: 0,
    after: 1,
    EMTop: 2,
    EMBottom: 3,
    ANTop: 4,
    ANBottom: 5,
    atDepth: 6,
    outlet: 7,
};

const POSITION_LABEL_MAP_ACU: Record<ExternalWorldbookCachePositionKey_ACU, string> = {
    before: '角色定义前',
    after: '角色定义后',
    EMTop: '示例消息前',
    EMBottom: '示例消息后',
    ANTop: '作者注释前',
    ANBottom: '作者注释后',
    atDepth: '@D',
    outlet: '出口',
};

export interface LatchedExternalWorldbookEntry_ACU {
    entryKey: string;
    world: string;
    uid: number;
    comment: string;
    position: number;
    depth: number;
    role: number | null;
    order: number;
    displayIndex?: number;
    constant: boolean;
    content: string;
    outletName?: string;
    rawSnapshot: Record<string, any>;
}

export interface ExternalWorldbookRecallEntrySummary_ACU {
    entryKey: string;
    world: string;
    uid: number;
    comment: string;
}

export interface ExternalWorldbookFloorRecall_ACU {
    floorIndex: number;
    messageStamp: string;
    entryKeys: string[];
    entrySummaries: ExternalWorldbookRecallEntrySummary_ACU[];
    renderedText: string;
    createdAt: number;
}

export interface ExternalWorldbookCacheEpochState_ACU {
    version: number;
    chatKey: string;
    anchorPromptStartIndex: number;
    scopeSignature: string;
    latchedEntries: Record<string, LatchedExternalWorldbookEntry_ACU>;
    floorRecalls: Record<string, ExternalWorldbookFloorRecall_ACU>;
    createdAt: number;
}

export interface ExternalWorldbookCacheStats_ACU {
    active: boolean;
    dynamicWindowEnabled: boolean;
    featureEnabled: boolean;
    managedPositionCount: number;
    initialized: boolean;
    anchorPromptStartIndex: number;
    latchedEntryCount: number;
    floorRecallCount: number;
    recalledEntryCount: number;
    latchedEntryPreviews: Array<{
        entryKey: string;
        world: string;
        uid: number;
        comment: string;
        positionLabel: string;
    }>;
    floorRecallPreviews: Array<{
        floorIndex: number;
        entryCount: number;
        entries: ExternalWorldbookRecallEntrySummary_ACU[];
    }>;
}

interface ArmedExternalWorldbookPass_ACU {
    timerId: ReturnType<typeof setTimeout> | null;
    type: string;
    params: any;
    dryRun: boolean;
    hasUserGenerationTrigger: boolean;
    userInput?: string;
    handledInThisPass: boolean;
}

interface PendingExternalWorldbookPassContext_ACU {
    type?: any;
    params?: any;
    dryRun?: boolean;
    hasUserGenerationTrigger?: boolean;
    userInput?: string;
    at: number;
}

const epochStateByChat_ACU = new Map<string, ExternalWorldbookCacheEpochState_ACU>();
let activeExternalWbPass_ACU: ArmedExternalWorldbookPass_ACU | null = null;
let pendingPassContext_ACU: PendingExternalWorldbookPassContext_ACU | null = null;

function getLiveChatMetadata_ACU(): Record<string, any> | null {
    const api = SillyTavern_API_ACU as any;
    let liveCtx: any = null;
    try {
        if (typeof api?.getContext === 'function') {
            liveCtx = api.getContext();
        }
    } catch (_) {
        liveCtx = null;
    }
    const metadata = liveCtx?.chatMetadata ?? api?.chatMetadata;
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null;
}

function isMapLike_ACU(value: any): value is Map<string, any> {
    return Boolean(
        value
        && typeof value === 'object'
        && typeof value.entries === 'function'
        && typeof value.get === 'function'
        && typeof value.set === 'function'
        && typeof value.has === 'function'
        && typeof value.delete === 'function',
    );
}

function getResolvedChatKey_ACU(chatKey?: string): string {
    if (typeof chatKey === 'string' && chatKey.trim()) {
        return chatKey.trim();
    }
    const api = SillyTavern_API_ACU as any;
    try {
        if (typeof api?.getCurrentChatId === 'function') {
            const currentId = String(api.getCurrentChatId() ?? '').trim();
            if (currentId && currentId !== 'null') {
                return currentId;
            }
        }
        if (typeof api?.getContext === 'function') {
            const ctxId = String(api.getContext()?.chatId ?? '').trim();
            if (ctxId && ctxId !== 'null') {
                return ctxId;
            }
        }
    } catch (_) {}
    const apiChatId = String(api?.chatId ?? '').trim();
    if (apiChatId && apiChatId !== 'null') {
        return apiChatId;
    }
    const runtimeChatId = String(currentChatFileIdentifier_ACU || '').trim();
    return runtimeChatId || '__default_chat__';
}

function buildMessageStamp_ACU(text: string): string {
    const normalized = String(text || '').trim();
    return `${normalized.length}::${normalized.slice(0, 128)}::${normalized.slice(-64)}`;
}

export function resolveExternalEntryPositionKey_ACU(position: any): ExternalWorldbookCachePositionKey_ACU | null {
    if (typeof position === 'number' && Number.isInteger(position)) {
        return ST_POSITION_CODE_TO_KEY_ACU[position] ?? null;
    }
    if (typeof position === 'string') {
        const trimmed = position.trim();
        if (/^\d+$/.test(trimmed)) {
            return ST_POSITION_CODE_TO_KEY_ACU[Number(trimmed)] ?? null;
        }
        return STRING_POSITION_TO_KEY_ACU[trimmed] ?? null;
    }
    return null;
}

export function isAcuGeneratedWorldbookEntry_ACU(entry: any): boolean {
    if (!entry || typeof entry !== 'object') return false;
    const comment = String(entry.comment ?? '').trim();
    if (comment) {
        if (comment.includes('TavernDB-ACU-')) return true;
        if (
            comment.startsWith('重要人物条目')
            || comment.startsWith('总结条目')
            || comment.startsWith('小总结条目')
        ) {
            return true;
        }
    }
    const keyLists = [entry.key, entry.keys];
    for (const list of keyLists) {
        if (Array.isArray(list) && list.some((k) => String(k ?? '').includes('TavernDB-ACU-'))) {
            return true;
        }
    }
    return false;
}

const VALID_POSITION_KEY_SET_ACU = new Set<string>([
    'before',
    'after',
    'EMTop',
    'EMBottom',
    'ANTop',
    'ANBottom',
    'atDepth',
    'outlet',
]);

function normalizeManagedPositionsLocal_ACU(value: any): ExternalWorldbookCachePositionKey_ACU[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<ExternalWorldbookCachePositionKey_ACU>();
    const result: ExternalWorldbookCachePositionKey_ACU[] = [];
    for (const item of value) {
        const key = String(item ?? '').trim();
        if (VALID_POSITION_KEY_SET_ACU.has(key)) {
            const typed = key as ExternalWorldbookCachePositionKey_ACU;
            if (!seen.has(typed)) {
                seen.add(typed);
                result.push(typed);
            }
        }
    }
    return result;
}

export function isExternalWorldbookCacheActive_ACU(configInput?: any): boolean {
    const cfg = configInput ?? getCurrentVectorMemoryConfig_ACU();
    return cfg?.dynamicContextWindowEnabled === true
        && cfg?.externalWorldbookCacheEnabled === true
        && normalizeManagedPositionsLocal_ACU(cfg?.externalWorldbookCacheManagedPositions).length > 0;
}

export function buildExternalWorldbookScopeSignature_ACU(configInput?: any): string {
    const cfg = configInput ?? getCurrentVectorMemoryConfig_ACU();
    const positions = normalizeManagedPositionsLocal_ACU(cfg?.externalWorldbookCacheManagedPositions).sort();
    const atDepthMin = Math.max(0, Math.floor(Number(cfg?.externalWorldbookCacheAtDepthMin ?? 1000) || 0));
    const excludedWorlds = Array.isArray(cfg?.externalWorldbookCacheExcludedWorlds)
        ? [...new Set(cfg.externalWorldbookCacheExcludedWorlds.map((w: any) => String(w ?? '').trim()).filter(Boolean))].sort()
        : [];
    return JSON.stringify({
        positions,
        atDepthMin: positions.includes('atDepth') ? atDepthMin : null,
        excludedWorlds,
    });
}

export function isExternalWorldbookEntryManaged_ACU(entry: any, configInput?: any): boolean {
    if (!entry || typeof entry !== 'object') return false;
    if (isAcuGeneratedWorldbookEntry_ACU(entry)) return false;

    const cfg = configInput ?? getCurrentVectorMemoryConfig_ACU();
    const managedPositions = normalizeManagedPositionsLocal_ACU(cfg?.externalWorldbookCacheManagedPositions);
    if (managedPositions.length === 0) return false;

    const excludedWorlds = Array.isArray(cfg?.externalWorldbookCacheExcludedWorlds)
        ? cfg.externalWorldbookCacheExcludedWorlds.map((w: any) => String(w ?? '').trim()).filter(Boolean)
        : [];
    const worldName = String(entry.world ?? '').trim();
    if (worldName && excludedWorlds.includes(worldName)) {
        return false;
    }

    const posKey = resolveExternalEntryPositionKey_ACU(entry.position);
    if (!posKey || !managedPositions.includes(posKey)) {
        return false;
    }

    if (posKey === 'atDepth') {
        const atDepthMin = Math.max(0, Math.floor(Number(cfg?.externalWorldbookCacheAtDepthMin ?? 1000) || 0));
        const rawDepth = entry.depth;
        const depth = rawDepth === null || rawDepth === undefined || rawDepth === ''
            ? 4
            : Number(rawDepth);
        if (!Number.isFinite(depth)) return false;
        return depth >= atDepthMin;
    }

    return true;
}

function buildExternalEntryKey_ACU(entry: any, fallbackMapKey?: string): string {
    const world = String(entry?.world ?? '').trim();
    const uid = entry?.uid;
    if (world && (typeof uid === 'number' || (typeof uid === 'string' && uid.trim() !== ''))) {
        return `${world}.${uid}`;
    }
    if (typeof fallbackMapKey === 'string' && fallbackMapKey.trim()) {
        return fallbackMapKey.trim();
    }
    return `${world || 'unknown'}.${String(uid ?? '0')}`;
}

function cloneJsonSafe_ACU<T>(value: T): T {
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        if (value && typeof value === 'object') {
            return { ...(value as any) };
        }
        return value;
    }
}

function snapshotEntryForLatch_ACU(entry: any, entryKey: string): LatchedExternalWorldbookEntry_ACU {
    const rawSnapshot = cloneJsonSafe_ACU(entry && typeof entry === 'object' ? entry : {});
    const rawPos = Number(entry?.position);
    const position = Number.isInteger(rawPos) ? rawPos : 0;
    const rawDepth = entry?.depth;
    const depth = rawDepth === null || rawDepth === undefined || rawDepth === ''
        ? 4
        : (Number.isFinite(Number(rawDepth)) ? Number(rawDepth) : 4);
    const rawRole = entry?.role;
    const role = rawRole === null || rawRole === undefined ? null : (Number.isFinite(Number(rawRole)) ? Number(rawRole) : 0);
    const order = Number.isFinite(Number(entry?.order)) ? Number(entry.order) : 100;
    const uid = Number.isFinite(Number(entry?.uid)) ? Number(entry.uid) : 0;
    return {
        entryKey,
        world: String(entry?.world ?? ''),
        uid,
        comment: String(entry?.comment ?? ''),
        position,
        depth,
        role,
        order,
        displayIndex: Number.isFinite(Number(entry?.displayIndex)) ? Number(entry.displayIndex) : undefined,
        constant: entry?.constant === true,
        content: String(entry?.content ?? ''),
        outletName: typeof entry?.outletName === 'string' ? entry.outletName : undefined,
        rawSnapshot,
    };
}

function cloneLatchedEntryForSt_ACU(latched: LatchedExternalWorldbookEntry_ACU): Record<string, any> {
    const cloned = cloneJsonSafe_ACU(latched.rawSnapshot || {});
    cloned.world = latched.world;
    cloned.uid = latched.uid;
    cloned.comment = latched.comment;
    cloned.position = latched.position;
    cloned.depth = latched.depth;
    cloned.role = latched.role;
    cloned.order = latched.order;
    cloned.constant = latched.constant;
    cloned.content = latched.content;
    if (latched.displayIndex !== undefined) {
        cloned.displayIndex = latched.displayIndex;
    }
    if (latched.outletName !== undefined) {
        cloned.outletName = latched.outletName;
    }
    return cloned;
}

function formatPositionLabel_ACU(position: number, depth: number): string {
    const posKey = resolveExternalEntryPositionKey_ACU(position);
    if (!posKey) return `位置 ${position}`;
    if (posKey === 'atDepth') return `@D${depth}`;
    return POSITION_LABEL_MAP_ACU[posKey];
}

function compareExternalEntriesForRecall_ACU(a: any, b: any): number {
    const posA = resolveExternalEntryPositionKey_ACU(a?.position);
    const posB = resolveExternalEntryPositionKey_ACU(b?.position);
    const rankA = posA ? POSITION_SORT_RANK_ACU[posA] : 99;
    const rankB = posB ? POSITION_SORT_RANK_ACU[posB] : 99;
    if (rankA !== rankB) return rankA - rankB;

    if (posA === 'atDepth') {
        const depthA = Number.isFinite(Number(a?.depth)) ? Number(a.depth) : 4;
        const depthB = Number.isFinite(Number(b?.depth)) ? Number(b.depth) : 4;
        if (depthA !== depthB) return depthB - depthA;
    }

    const orderA = Number.isFinite(Number(a?.order)) ? Number(a.order) : 100;
    const orderB = Number.isFinite(Number(b?.order)) ? Number(b.order) : 100;
    if (orderA !== orderB) return orderA - orderB;

    const worldDiff = String(a?.world ?? '').localeCompare(String(b?.world ?? ''));
    if (worldDiff !== 0) return worldDiff;

    return Number(a?.uid ?? 0) - Number(b?.uid ?? 0);
}

function loadEpochStateFromMetadata_ACU(chatKey: string): ExternalWorldbookCacheEpochState_ACU | null {
    const cached = epochStateByChat_ACU.get(chatKey);
    if (cached) {
        return cached;
    }

    const metadata = getLiveChatMetadata_ACU();
    const raw = metadata ? metadata[EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU] : null;
    if (!raw || typeof raw !== 'object' || raw.version !== EXTERNAL_WORLDBOOK_CACHE_STATE_VERSION_ACU) {
        return null;
    }
    const storedChatKey = String(raw.chatKey || '').trim();
    if (storedChatKey && storedChatKey !== chatKey && chatKey !== '__default_chat__') {
        return null;
    }
    const normalized: ExternalWorldbookCacheEpochState_ACU = {
        version: EXTERNAL_WORLDBOOK_CACHE_STATE_VERSION_ACU,
        chatKey: storedChatKey || chatKey,
        anchorPromptStartIndex: Number.isFinite(Number(raw.anchorPromptStartIndex))
            ? Math.max(0, Math.floor(Number(raw.anchorPromptStartIndex)))
            : 0,
        scopeSignature: typeof raw.scopeSignature === 'string' ? raw.scopeSignature : '',
        latchedEntries: raw.latchedEntries && typeof raw.latchedEntries === 'object' ? { ...raw.latchedEntries } : {},
        floorRecalls: raw.floorRecalls && typeof raw.floorRecalls === 'object' ? { ...raw.floorRecalls } : {},
        createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    };
    epochStateByChat_ACU.set(chatKey, normalized);
    return normalized;
}

async function persistEpochState_ACU(state: ExternalWorldbookCacheEpochState_ACU): Promise<void> {
    epochStateByChat_ACU.set(state.chatKey, state);

    const metadata = getLiveChatMetadata_ACU();
    if (metadata) {
        metadata[EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU] = state;
        try {
            await saveChatMetadataToHost_ACU();
        } catch (error) {
            logWarn_ACU('[世界书缓存] 保存 chatMetadata 失败，已保留内存状态:', error);
        }
    }
}

export function __resetExternalWorldbookCacheStateForTests_ACU(): void {
    disarmExternalWorldbookPromptPass_ACU('test_reset');
    pendingPassContext_ACU = null;
    epochStateByChat_ACU.clear();
}

export function clearExternalWorldbookCacheMemoryState_ACU(): void {
    disarmExternalWorldbookPromptPass_ACU('chat_changed');
    pendingPassContext_ACU = null;
    epochStateByChat_ACU.clear();
}

export function prepareExternalWorldbookPassContext_ACU(options?: {
    type?: any;
    params?: any;
    dryRun?: any;
    hasUserGenerationTrigger?: boolean;
    userInput?: string;
}): void {
    if (!isExternalWorldbookCacheActive_ACU()) {
        pendingPassContext_ACU = null;
        return;
    }
    if (options?.params?._acu_plot_aborted === true) {
        pendingPassContext_ACU = null;
        return;
    }
    pendingPassContext_ACU = {
        type: options?.type,
        params: options?.params,
        dryRun: options?.dryRun === true || options?.params?.dryRun === true || options?.params?.dry_run === true,
        hasUserGenerationTrigger: options?.hasUserGenerationTrigger,
        userInput: options?.userInput,
        at: Date.now(),
    };
}

export function armExternalWorldbookPromptPass_ACU(options?: {
    type?: any;
    params?: any;
    dryRun?: any;
    hasUserGenerationTrigger?: boolean;
    userInput?: string;
}): boolean {
    disarmExternalWorldbookPromptPass_ACU('rearm');
    if (!isExternalWorldbookCacheActive_ACU()) {
        pendingPassContext_ACU = null;
        return false;
    }
    if (options?.params?._acu_plot_aborted === true) {
        pendingPassContext_ACU = null;
        return false;
    }
    if (isQuietLikeGeneration_ACU(options?.type, options?.params)) {
        pendingPassContext_ACU = null;
        return false;
    }
    if (options?.params?.automatic_trigger) {
        pendingPassContext_ACU = null;
        return false;
    }

    const recentCtx = pendingPassContext_ACU && (Date.now() - pendingPassContext_ACU.at) < PENDING_PASS_CONTEXT_TTL_MS_ACU
        ? pendingPassContext_ACU
        : null;
    pendingPassContext_ACU = null;

    const timerId = setTimeout(() => {
        disarmExternalWorldbookPromptPass_ACU('timeout');
    }, PROMPT_PASS_FAILSAFE_TIMEOUT_MS_ACU);
    if (typeof (timerId as any)?.unref === 'function') {
        (timerId as any).unref();
    }

    const dryRun = options?.dryRun === true
        || options?.params?.dryRun === true
        || options?.params?.dry_run === true
        || recentCtx?.dryRun === true;

    const hasUserGenerationTrigger = options?.hasUserGenerationTrigger !== undefined
        ? options.hasUserGenerationTrigger
        : (recentCtx?.hasUserGenerationTrigger !== undefined ? recentCtx.hasUserGenerationTrigger : true);

    activeExternalWbPass_ACU = {
        timerId,
        type: String(options?.type ?? recentCtx?.type ?? 'normal'),
        params: options?.params ?? recentCtx?.params,
        dryRun,
        hasUserGenerationTrigger,
        userInput: options?.userInput !== undefined ? options.userInput : recentCtx?.userInput,
        handledInThisPass: false,
    };
    return true;
}

export function disarmExternalWorldbookPromptPass_ACU(reason = 'unknown'): boolean {
    if (!activeExternalWbPass_ACU) {
        return false;
    }
    if (activeExternalWbPass_ACU.timerId !== null) {
        clearTimeout(activeExternalWbPass_ACU.timerId);
    }
    activeExternalWbPass_ACU = null;
    if (reason !== 'test_reset' && reason !== 'rearm') {
        logDebug_ACU(`[世界书缓存] 已解除本轮世界书扫描门控 (reason=${reason})`);
    }
    return true;
}

export async function invalidateExternalWorldbookCacheEpoch_ACU(options?: {
    chatKey?: string;
}): Promise<boolean> {
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const removedMemory = epochStateByChat_ACU.delete(chatKey);

    let removedMetadata = false;
    const metadata = getLiveChatMetadata_ACU();
    if (metadata) {
        if (Object.prototype.hasOwnProperty.call(metadata, EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU)) {
            delete metadata[EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU];
            removedMetadata = true;
            try {
                await saveChatMetadataToHost_ACU();
            } catch (error) {
                logWarn_ACU('[世界书缓存] 清理 chatMetadata 锁存状态失败，已清理内存状态:', error);
            }
        }
    }

    if (removedMemory || removedMetadata) {
        logDebug_ACU(`[世界书缓存] 已作废旧 Epoch 外部世界书锁存状态，将在下次生成时重建 (chat=${chatKey})`);
    }
    return removedMemory || removedMetadata;
}

export async function pruneExternalWorldbookRecallsForChat_ACU(options?: {
    chatInput?: any[];
    chatKey?: string;
}): Promise<number> {
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const epochState = loadEpochStateFromMetadata_ACU(chatKey);
    if (!epochState) return 0;

    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);
    if (epochState.anchorPromptStartIndex !== currentAnchor) {
        await invalidateExternalWorldbookCacheEpoch_ACU({ chatKey });
        return Object.keys(epochState.floorRecalls).length;
    }

    let removedCount = 0;
    const nextFloorRecalls: Record<string, ExternalWorldbookFloorRecall_ACU> = {};
    for (const [key, entry] of Object.entries(epochState.floorRecalls)) {
        const idx = Number(entry?.floorIndex);
        const msg = Number.isInteger(idx) && idx >= currentAnchor && idx < chat.length ? chat[idx] : null;
        if (!msg || !msg.is_user) {
            removedCount += 1;
            continue;
        }
        const stamp = buildMessageStamp_ACU(String(msg.mes || ''));
        if (entry.messageStamp && entry.messageStamp !== stamp) {
            removedCount += 1;
            continue;
        }
        nextFloorRecalls[key] = entry;
    }

    if (removedCount > 0) {
        await persistEpochState_ACU({ ...epochState, floorRecalls: nextFloorRecalls });
        logDebug_ACU(`[世界书缓存] 已随删楼/重滑清理 ${removedCount} 条失效外部世界书楼层召回记录`);
    }
    return removedCount;
}

function resolveTargetFloorForPass_ACU(
    chat: any[],
    currentAnchor: number,
    passType: string,
    params: any,
    explicitUserInput?: string,
): { targetFloorIndex: number; userInputText: string; hasTargetFloor: boolean } {
    if (passType === 'regenerate') {
        for (let i = chat.length - 1; i >= currentAnchor; i -= 1) {
            const msg = chat[i];
            if (msg && msg.is_user === true && msg.is_system !== true) {
                return {
                    targetFloorIndex: i,
                    userInputText: String(msg.mes || ''),
                    hasTargetFloor: true,
                };
            }
        }
        return { targetFloorIndex: chat.length, userInputText: '', hasTargetFloor: false };
    }

    const lastMsg = chat.length > 0 ? chat[chat.length - 1] : null;
    const hasTrailingUserMsg = Boolean(lastMsg && lastMsg.is_user === true);
    const targetFloorIndex = hasTrailingUserMsg ? chat.length - 1 : chat.length;
    const userInputText = hasTrailingUserMsg
        ? String(lastMsg.mes || explicitUserInput || '')
        : String(explicitUserInput || params?.prompt || '');
    return { targetFloorIndex, userInputText, hasTargetFloor: true };
}

export interface HandleExternalWorldbookScanDoneResult_ACU {
    action: 'skipped' | 'preview_pending' | 'latched' | 'enforced';
    reason?: string;
    latchedCount: number;
    restoredCount: number;
    strippedCount: number;
    addedRecallCount: number;
    floorIndex?: number;
}

export async function handleExternalWorldbookScanDone_ACU(
    args: {
        state?: { next?: number; current?: number; loopCount?: number };
        activated?: { entries?: Map<string, any>; text?: string };
    } | null | undefined,
    options?: {
        chatInput?: any[];
        chatKey?: string;
        configInput?: any;
        bypassArmCheck?: boolean;
        dryRun?: boolean;
        type?: string;
        params?: any;
        hasUserGenerationTrigger?: boolean;
        userInput?: string;
    },
): Promise<HandleExternalWorldbookScanDoneResult_ACU> {
    const config = options?.configInput ?? getCurrentVectorMemoryConfig_ACU();
    if (!isExternalWorldbookCacheActive_ACU(config)) {
        return { action: 'skipped', reason: 'mode_disabled', latchedCount: 0, restoredCount: 0, strippedCount: 0, addedRecallCount: 0 };
    }
    if (!args || args.state?.next !== 0) {
        return { action: 'skipped', reason: 'scan_not_finished', latchedCount: 0, restoredCount: 0, strippedCount: 0, addedRecallCount: 0 };
    }
    const entriesMap = args.activated?.entries;
    if (!isMapLike_ACU(entriesMap)) {
        logWarn_ACU('[世界书缓存] WORLDINFO_SCAN_DONE 的 activated.entries 不是有效的 Map 结构，已跳过本轮锁存/召回');
        return { action: 'skipped', reason: 'invalid_entries_map', latchedCount: 0, restoredCount: 0, strippedCount: 0, addedRecallCount: 0 };
    }

    const armed = activeExternalWbPass_ACU;
    if (!armed && !options?.bypassArmCheck) {
        logDebug_ACU('[世界书缓存] WORLDINFO_SCAN_DONE 触发但本轮扫描门控未就绪（not_armed），已跳过');
        return { action: 'skipped', reason: 'not_armed', latchedCount: 0, restoredCount: 0, strippedCount: 0, addedRecallCount: 0 };
    }
    if (armed && armed.handledInThisPass && !options?.bypassArmCheck) {
        return { action: 'skipped', reason: 'already_handled_in_pass', latchedCount: 0, restoredCount: 0, strippedCount: 0, addedRecallCount: 0 };
    }
    if (armed) {
        armed.handledInThisPass = true;
    }

    const passType = String(options?.type ?? armed?.type ?? 'normal');
    const passParams = options?.params ?? armed?.params;
    const isDryRun = options?.dryRun === true || armed?.dryRun === true;
    const hasUserGenerationTrigger = options?.hasUserGenerationTrigger !== undefined
        ? options.hasUserGenerationTrigger
        : (armed ? armed.hasUserGenerationTrigger : true);
    const explicitUserInput = options?.userInput !== undefined ? options.userInput : armed?.userInput;

    const isRegenerate = passType === 'regenerate';
    const isSwipe = passType === 'swipe';
    const isExplicitNonSend = isRegenerate || isSwipe || passType === 'continue';
    const isRealMutationAllowed = !isDryRun && (hasUserGenerationTrigger || isExplicitNonSend);

    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);
    const scopeSignature = buildExternalWorldbookScopeSignature_ACU(config);

    let epochState = loadEpochStateFromMetadata_ACU(chatKey);
    const isNewEpoch = !epochState
        || epochState.anchorPromptStartIndex !== currentAnchor
        || epochState.scopeSignature !== scopeSignature;

    if (isNewEpoch) {
        if (!isRealMutationAllowed) {
            return {
                action: 'preview_pending',
                reason: isDryRun ? 'dry_run_pending' : 'no_user_trigger_pending',
                latchedCount: 0,
                restoredCount: 0,
                strippedCount: 0,
                addedRecallCount: 0,
            };
        }

        const latchedEntries: Record<string, LatchedExternalWorldbookEntry_ACU> = {};
        for (const [mapKey, entry] of entriesMap.entries()) {
            if (!isExternalWorldbookEntryManaged_ACU(entry, config)) continue;
            if (!String(entry?.content ?? '').trim()) continue;
            const entryKey = buildExternalEntryKey_ACU(entry, mapKey);
            latchedEntries[entryKey] = snapshotEntryForLatch_ACU(entry, entryKey);
        }

        const nextState: ExternalWorldbookCacheEpochState_ACU = {
            version: EXTERNAL_WORLDBOOK_CACHE_STATE_VERSION_ACU,
            chatKey,
            anchorPromptStartIndex: currentAnchor,
            scopeSignature,
            latchedEntries,
            floorRecalls: {},
            createdAt: Date.now(),
        };
        epochStateByChat_ACU.set(chatKey, nextState);
        await persistEpochState_ACU(nextState);
        const latchedCount = Object.keys(latchedEntries).length;
        logDebug_ACU(`[世界书缓存] 已锁存新 Epoch 外部世界书快照: anchor=${currentAnchor}, latchedEntries=${latchedCount}`);
        return {
            action: 'latched',
            reason: 'epoch_latched',
            latchedCount,
            restoredCount: 0,
            strippedCount: 0,
            addedRecallCount: 0,
        };
    }

    if (!epochState) {
        return { action: 'skipped', reason: 'no_epoch_state', latchedCount: 0, restoredCount: 0, strippedCount: 0, addedRecallCount: 0 };
    }

    const { targetFloorIndex, userInputText, hasTargetFloor } = resolveTargetFloorForPass_ACU(
        chat,
        currentAnchor,
        passType,
        passParams,
        explicitUserInput,
    );
    const messageStamp = buildMessageStamp_ACU(userInputText);

    // 清理越界楼层召回
    let prunedChanged = false;
    const nextFloorRecalls: Record<string, ExternalWorldbookFloorRecall_ACU> = {};
    for (const [key, entry] of Object.entries(epochState.floorRecalls)) {
        const idx = Number(entry?.floorIndex);
        if (Number.isInteger(idx) && idx >= currentAnchor && idx <= targetFloorIndex) {
            nextFloorRecalls[key] = entry;
        } else {
            prunedChanged = true;
        }
    }

    const existingForFloor = nextFloorRecalls[String(targetFloorIndex)];
    const rerollPreserve = isSwipe
        || (isRegenerate && (!hasTargetFloor || (Boolean(existingForFloor) && existingForFloor.messageStamp === messageStamp)));
    const floorAlreadyCollected = !isRegenerate
        && Boolean(existingForFloor)
        && existingForFloor.messageStamp === messageStamp;

    if (isRealMutationAllowed && existingForFloor && !rerollPreserve && !floorAlreadyCollected) {
        delete nextFloorRecalls[String(targetFloorIndex)];
        prunedChanged = true;
    }

    const alreadyRecalledKeys = new Set<string>();
    for (const entry of Object.values(nextFloorRecalls)) {
        if (entry.floorIndex < targetFloorIndex || ((rerollPreserve || floorAlreadyCollected) && entry.floorIndex === targetFloorIndex)) {
            for (const ek of entry.entryKeys || []) {
                alreadyRecalledKeys.add(ek);
            }
        }
    }

    let restoredCount = 0;
    let strippedCount = 0;
    const newlyRecalledRaw: Array<{ entryKey: string; entry: any }> = [];
    const seenLatchedKeys = new Set<string>();

    // Step 1: 同步修改 entriesMap —— 锁存条目强制还原为旧快照，未锁存的纳管条目剥离前缀并收集增量召回
    for (const [mapKey, entry] of Array.from(entriesMap.entries())) {
        const entryKey = buildExternalEntryKey_ACU(entry, mapKey);
        const latched = epochState.latchedEntries[entryKey];
        if (latched) {
            entriesMap.set(mapKey, cloneLatchedEntryForSt_ACU(latched));
            seenLatchedKeys.add(entryKey);
            restoredCount += 1;
            continue;
        }

        if (!isExternalWorldbookEntryManaged_ACU(entry, config)) {
            continue;
        }

        // 未锁存但处于纳管范围的条目（角色卡条件触发旧绿灯、或同人增强插件新写入条目）：
        // 一律从前缀剥离，避免破坏前缀缓存；若本周期尚未召回过，则在当前楼层作为增量召回注入。
        entriesMap.delete(mapKey);
        strippedCount += 1;

        if (isRealMutationAllowed && !rerollPreserve && !floorAlreadyCollected && hasTargetFloor && !alreadyRecalledKeys.has(entryKey)) {
            const contentText = String(entry?.content ?? '').trim();
            if (contentText) {
                newlyRecalledRaw.push({ entryKey, entry });
                alreadyRecalledKeys.add(entryKey);
            }
        }
    }

    // Step 2: 补回在原世界书中被删除/禁用/不再触发的已锁存条目，保证前缀字节级恒定
    for (const [latchedKey, latchedEntry] of Object.entries(epochState.latchedEntries)) {
        if (!seenLatchedKeys.has(latchedKey) && !entriesMap.has(latchedKey)) {
            entriesMap.set(latchedKey, cloneLatchedEntryForSt_ACU(latchedEntry));
            restoredCount += 1;
        }
    }

    // Step 3: 持久化本轮新增的外部世界书增量召回（直接输出条目原文，不加额外包装）
    let addedRecallCount = 0;
    if (isRealMutationAllowed && !rerollPreserve && !floorAlreadyCollected && newlyRecalledRaw.length > 0) {
        newlyRecalledRaw.sort((a, b) => compareExternalEntriesForRecall_ACU(a.entry, b.entry));
        const renderedText = newlyRecalledRaw
            .map((item) => String(item.entry?.content ?? '').trim())
            .filter(Boolean)
            .join('\n\n')
            .trim();

        if (renderedText) {
            const entryKeys = newlyRecalledRaw.map((item) => item.entryKey);
            const entrySummaries: ExternalWorldbookRecallEntrySummary_ACU[] = newlyRecalledRaw.map((item) => ({
                entryKey: item.entryKey,
                world: String(item.entry?.world ?? ''),
                uid: Number.isFinite(Number(item.entry?.uid)) ? Number(item.entry.uid) : 0,
                comment: String(item.entry?.comment ?? ''),
            }));
            nextFloorRecalls[String(targetFloorIndex)] = {
                floorIndex: targetFloorIndex,
                messageStamp,
                entryKeys,
                entrySummaries,
                renderedText,
                createdAt: Date.now(),
            };
            addedRecallCount = entryKeys.length;
            epochState = { ...epochState, floorRecalls: nextFloorRecalls };
            await persistEpochState_ACU(epochState);
            logDebug_ACU(
                `[世界书缓存] 第 ${targetFloorIndex} 层新增外部世界书增量召回 ${addedRecallCount} 条 (restored=${restoredCount}, stripped=${strippedCount})`,
            );
        }
    } else if (isRealMutationAllowed && prunedChanged) {
        epochState = { ...epochState, floorRecalls: nextFloorRecalls };
        await persistEpochState_ACU(epochState);
    }

    return {
        action: 'enforced',
        reason: rerollPreserve ? 'reroll_preserve' : (floorAlreadyCollected ? 'floor_already_collected' : 'enforced'),
        latchedCount: Object.keys(epochState.latchedEntries).length,
        restoredCount,
        strippedCount,
        addedRecallCount,
        floorIndex: targetFloorIndex,
    };
}

export function getExternalWorldbookFloorRecallsForPrompt_ACU(options?: {
    chatKey?: string;
    anchorPromptStartIndex?: number;
    configInput?: any;
}): Record<string, ExternalWorldbookFloorRecall_ACU> {
    const config = options?.configInput ?? getCurrentVectorMemoryConfig_ACU();
    if (!isExternalWorldbookCacheActive_ACU(config)) {
        return {};
    }
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const epochState = loadEpochStateFromMetadata_ACU(chatKey);
    if (!epochState) return {};

    const expectedAnchor = options?.anchorPromptStartIndex !== undefined
        ? Math.max(0, Math.floor(Number(options.anchorPromptStartIndex) || 0))
        : getDynamicContextWindowPromptStartIndex_ACU(undefined, chatKey);
    const scopeSignature = buildExternalWorldbookScopeSignature_ACU(config);
    if (epochState.anchorPromptStartIndex !== expectedAnchor || epochState.scopeSignature !== scopeSignature) {
        return {};
    }
    return epochState.floorRecalls || {};
}

export function getExternalWorldbookCacheStats_ACU(options?: {
    chatKey?: string;
    configInput?: any;
}): ExternalWorldbookCacheStats_ACU {
    const config = options?.configInput ?? getCurrentVectorMemoryConfig_ACU();
    const dynamicWindowEnabled = config?.dynamicContextWindowEnabled === true;
    const featureEnabled = config?.externalWorldbookCacheEnabled === true;
    const managedPositions = normalizeManagedPositionsLocal_ACU(config?.externalWorldbookCacheManagedPositions);
    const active = isExternalWorldbookCacheActive_ACU(config);
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(undefined, chatKey);
    const scopeSignature = buildExternalWorldbookScopeSignature_ACU(config);
    const epochState = loadEpochStateFromMetadata_ACU(chatKey);

    if (
        !epochState
        || epochState.anchorPromptStartIndex !== currentAnchor
        || epochState.scopeSignature !== scopeSignature
    ) {
        return {
            active,
            dynamicWindowEnabled,
            featureEnabled,
            managedPositionCount: managedPositions.length,
            initialized: false,
            anchorPromptStartIndex: currentAnchor,
            latchedEntryCount: 0,
            floorRecallCount: 0,
            recalledEntryCount: 0,
            latchedEntryPreviews: [],
            floorRecallPreviews: [],
        };
    }

    const latchedValues = Object.values(epochState.latchedEntries || {});
    const floorRecallValues = Object.values(epochState.floorRecalls || {})
        .sort((a, b) => a.floorIndex - b.floorIndex);
    const recalledEntryCount = floorRecallValues.reduce((sum, item) => sum + (item.entryKeys?.length || 0), 0);

    return {
        active,
        dynamicWindowEnabled,
        featureEnabled,
        managedPositionCount: managedPositions.length,
        initialized: true,
        anchorPromptStartIndex: epochState.anchorPromptStartIndex,
        latchedEntryCount: latchedValues.length,
        floorRecallCount: floorRecallValues.length,
        recalledEntryCount,
        latchedEntryPreviews: latchedValues.map((e) => ({
            entryKey: e.entryKey,
            world: e.world,
            uid: e.uid,
            comment: e.comment,
            positionLabel: formatPositionLabel_ACU(e.position, e.depth),
        })),
        floorRecallPreviews: floorRecallValues.map((f) => ({
            floorIndex: f.floorIndex,
            entryCount: f.entryKeys?.length || 0,
            entries: Array.isArray(f.entrySummaries) ? f.entrySummaries : [],
        })),
    };
}
