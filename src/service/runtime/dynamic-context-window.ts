import { readIsolatedTagData_ACU } from '../../data/repositories/chat-message-data-repo';
import { SillyTavern_API_ACU } from '../../shared/host-api';
import {
    normalizeRecentExcludeExpression_ACU,
    parseRecentExcludeRule_ACU,
} from '../../shared/recent-exclude-expression';
import { logDebug_ACU, logWarn_ACU } from '../../shared/utils';
import { getChatArray_ACU, saveChatMetadataToHost_ACU } from '../chat/chat-service';
import { isV2TagData_ACU } from '../table/storage-strategy-resolver';
import { isDeltaTagData_ACU } from '../table/table-delta';
import { getCurrentVectorMemoryConfig_ACU } from '../vector/vector-memory-config';
import {
    currentChatFileIdentifier_ACU,
    getCurrentIsolationKey_ACU,
    isQuietLikeGeneration_ACU,
    settings_ACU,
} from './state-manager';

const DYNAMIC_WINDOW_CHAT_FIELD_ACU = 'TavernDB_ACU_DynamicWindowChatId';
const DYNAMIC_WINDOW_START_INDEX_FIELD_ACU = 'TavernDB_ACU_DynamicWindowPromptStartIndex';
const DYNAMIC_WINDOW_TOUCH_FIELD_ACU = 'TavernDB_ACU_DynamicWindowLastTouchAt';
const RECENT_PRE_GEN_DEDUPE_TTL_MS_ACU = 1500;
const PROMPT_MASK_FAILSAFE_TIMEOUT_MS_ACU = 60_000;

const promptStartIndexByChat_ACU = new Map<string, number>();
const lastTouchAtByChat_ACU = new Map<string, number>();
let lastPreGenPassStamp_ACU: { chatKey: string; completedEndIndex: number; at: number } | null = null;

let activePromptMask_ACU: {
    chatRef: any[];
    maskedIndices: number[];
    maskedSet: Set<number>;
    timerId: ReturnType<typeof setTimeout> | null;
} | null = null;

export interface ActiveContextWindowStats_ACU {
    completedEndIndex: number;
    promptStartIndex: number;
    promptExcludedFloorCount: number;
    activeFloorIndices: number[];
    activeFloorCount: number;
    activeAiIndices: number[];
    activeAiRounds: number;
    hiddenFloorCount: number;
    totalCompletedFloors: number;
}

export interface ResolvedRecentExcludeCount_ACU {
    count: number;
    mode: 'static' | 'dynamic';
    expression: string;
    activeAiRounds: number;
}

export interface DynamicContextWindowShrinkPlan_ACU {
    shouldShrink: boolean;
    reason: 'none' | 'max_floors' | 'idle_timeout' | 'manual';
    keepStartIndex: number;
    newlyExcludedCount: number;
    stats: ActiveContextWindowStats_ACU;
}

export interface DynamicContextWindowRecalcPlan_ACU {
    totalAiRounds: number;
    targetActiveAiRounds: number;
    targetPromptStartIndex: number;
    boundaryStartIndex: number;
}

export interface DynamicContextWindowApplyResult_ACU {
    applied: boolean;
    skipped?: boolean;
    reason: string;
    hiddenCount: number;
    promptStartIndex: number;
    activeAiRoundsBefore: number;
    activeAiRoundsAfter: number;
}

export function __resetDynamicContextWindowStateForTests_ACU(): void {
    disarmPromptOnlyDynamicContextWindowMask_ACU('test_reset');
    promptStartIndexByChat_ACU.clear();
    lastTouchAtByChat_ACU.clear();
    lastPreGenPassStamp_ACU = null;
}

/**
 * 判定消息是否为可计入对话轮次的 AI 正式回复楼层（与纪要表 1:1 对应）。
 */
export function isCountableAiMessage_ACU(msg: any): boolean {
    return Boolean(msg && !msg.is_user && !msg._qrf_from_planning && msg?.extra?.type !== 'narrator');
}

function getResolvedChatKey_ACU(chatKey?: string): string {
    if (typeof chatKey === 'string' && chatKey.trim()) {
        return chatKey.trim();
    }
    const apiChatId = String((SillyTavern_API_ACU as any)?.chatId ?? '').trim();
    if (apiChatId && apiChatId !== 'null') {
        return apiChatId;
    }
    const runtimeChatId = String(currentChatFileIdentifier_ACU || '').trim();
    return runtimeChatId || '__default_chat__';
}

function isMessageUserManuallyHidden_ACU(chat: any[], index: number, msg: any): boolean {
    if (msg?.is_system !== true) {
        return false;
    }
    if (activePromptMask_ACU && activePromptMask_ACU.chatRef === chat && activePromptMask_ACU.maskedSet.has(index)) {
        return false;
    }
    return true;
}

/**
 * 检查当前聊天是否已经持久化过动态上下文窗口裁剪锚点（含显式保存的 0）。
 */
export function hasStoredDynamicContextWindowAnchor_ACU(chatKey?: string): boolean {
    const resolvedKey = getResolvedChatKey_ACU(chatKey);
    if (promptStartIndexByChat_ACU.has(resolvedKey)) {
        return true;
    }

    const metadata = (SillyTavern_API_ACU as any)?.chatMetadata;
    if (metadata && typeof metadata === 'object') {
        const storedChatId = String(metadata[DYNAMIC_WINDOW_CHAT_FIELD_ACU] ?? '').trim();
        const rawStoredIdx = metadata[DYNAMIC_WINDOW_START_INDEX_FIELD_ACU];
        const storedIdx = typeof rawStoredIdx === 'number' || typeof rawStoredIdx === 'string'
            ? Number(rawStoredIdx)
            : Number.NaN;
        const sameChat = !storedChatId || storedChatId === resolvedKey || resolvedKey === '__default_chat__';
        if (sameChat && rawStoredIdx !== '' && rawStoredIdx !== null && rawStoredIdx !== undefined && Number.isFinite(storedIdx)) {
            return true;
        }
    }

    return false;
}

/**
 * 收缩/重算后的窗口起点直接落在最老一条保留的 AI 回复楼层上，
 * 避免在其前方残留下无上文 AI 配对的孤立用户输入（与第 0 楼开场白保持一致的 AI 起步结构，
 * 防止工具化防截断脚本把孤立用户输入并入 scope="init" 的 get_context 返回值中）。
 */
function findKeepStartIndexForAiFloor_ACU(_chat: any[], aiIndex: number, lowerBound: number): number {
    return Math.max(lowerBound, aiIndex);
}

function getSafeIsolationKeyForWindow_ACU(isolationKey?: string): string {
    if (typeof isolationKey === 'string') return isolationKey;
    try {
        if (typeof getCurrentIsolationKey_ACU === 'function') {
            return String(getCurrentIsolationKey_ACU() || '');
        }
    } catch (_) {}
    return '';
}

function getSafeAutoUpdateFrequencyForWindow_ACU(): number {
    try {
        const raw = Number((settings_ACU as any)?.autoUpdateFrequency);
        return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 2;
    } catch (_) {
        return 2;
    }
}

/**
 * 判断某条 AI 楼层是否是“已完成一次填表提交”的填表边界楼层。
 * 用于在多楼层合填（如每 2 层填一次）时，将动态上下文窗口锚点对齐到最近的填表落点，
 * 避免窗口外遗漏未填表的孤立楼层，同时也避免窗口内刚出现的新楼层提前泄露进锁存快照。
 */
export function isTableFillBoundaryMessage_ACU(msg: any, isolationKey?: string): boolean {
    if (!msg || typeof msg !== 'object' || msg.is_user === true) return false;
    const resolvedIso = getSafeIsolationKeyForWindow_ACU(isolationKey);
    const tagData = readIsolatedTagData_ACU(msg, resolvedIso) as any;
    if (!tagData || typeof tagData !== 'object') return false;

    if (isV2TagData_ACU(tagData)) {
        const frame = tagData.storageFrame;
        const logEntries = Array.isArray(frame?.logEntries) ? frame.logEntries : [];
        for (const entry of logEntries) {
            if (!entry || typeof entry !== 'object') continue;
            if (Array.isArray(entry.filledSheetKeys) && entry.filledSheetKeys.length > 0) return true;
            if (entry.source === 'auto_fill' || entry.source === 'manual_fill' || entry.source === 'group_fill') return true;
        }
        const ckpt = frame?.checkpoint;
        if (ckpt && ckpt.kind === 'full') {
            if (Array.isArray(ckpt.event?.filledSheetKeys) && ckpt.event.filledSheetKeys.length > 0) return true;
            if (ckpt.reason && ckpt.reason !== 'init' && ckpt.reason !== 'schema_change') return true;
        }
        const perSheet = frame?.perSheetCheckpoints;
        if (perSheet && typeof perSheet === 'object') {
            for (const sc of Object.values(perSheet) as any[]) {
                if (Array.isArray(sc?.event?.filledSheetKeys) && sc.event.filledSheetKeys.length > 0) return true;
            }
        }
        return false;
    }

    if (isDeltaTagData_ACU(tagData)) return true;
    if (Array.isArray(tagData.modifiedKeys) && tagData.modifiedKeys.length > 0) return true;
    if (Array.isArray(tagData.updateGroupKeys) && tagData.updateGroupKeys.length > 0) return true;
    return false;
}

/**
 * 将候选窗口起点（anchorPromptStartIndex）对齐到已完成的填表边界，处理多楼层合填跨界情况：
 * - 若紧邻窗口前的最后一条被省略 AI 楼层本身已是填表落点，则无需偏移；
 * - 否则优先向前回退到上一次填表落点之后的下一条 AI 楼层（多保留 1~(F-1) 轮，确保窗口外零遗漏、窗口内零提前剧透）；
 * - 仅当向前回退会突破 maxAiRounds 空间上限（如 N=6、M=5）时，兜底向前推进到最近一次填表落点之后。
 */
export function alignPromptStartIndexToFillBoundary_ACU(
    chat: any[],
    rawKeepStartIndex: number,
    options: {
        lowerBound: number;
        completedEndIndex: number;
        maxAiRounds: number;
        keepAiRounds: number;
        allowEqualMax?: boolean;
        isolationKey?: string;
    },
): { promptStartIndex: number; aligned: boolean; direction: 'none' | 'backward' | 'forward' } {
    const lowerBound = Math.max(0, Math.floor(options.lowerBound));
    const clampedRaw = Math.max(lowerBound, Math.floor(rawKeepStartIndex));
    if (clampedRaw <= 0 || !Array.isArray(chat) || chat.length === 0) {
        return { promptStartIndex: clampedRaw, aligned: false, direction: 'none' };
    }

    const endIdx = Math.min(chat.length - 1, Math.floor(options.completedEndIndex));
    const allAiIndices: number[] = [];
    for (let i = 0; i <= endIdx; i += 1) {
        const msg = chat[i];
        if (!msg || isMessageUserManuallyHidden_ACU(chat, i, msg)) continue;
        if (isCountableAiMessage_ACU(msg)) {
            allAiIndices.push(i);
        }
    }

    const rawPos = allAiIndices.findIndex((idx) => idx >= clampedRaw);
    if (rawPos <= 0) {
        return { promptStartIndex: clampedRaw, aligned: false, direction: 'none' };
    }

    const resolvedIso = getSafeIsolationKeyForWindow_ACU(options.isolationKey);
    const prevAiIndex = allAiIndices[rawPos - 1];
    if (isTableFillBoundaryMessage_ACU(chat[prevAiIndex], resolvedIso)) {
        return { promptStartIndex: clampedRaw, aligned: false, direction: 'none' };
    }

    let lastFillPos = -1;
    for (let p = rawPos - 2; p >= 0; p -= 1) {
        if (isTableFillBoundaryMessage_ACU(chat[allAiIndices[p]], resolvedIso)) {
            lastFillPos = p;
            break;
        }
    }

    let nextFillPos = -1;
    for (let p = rawPos; p < allAiIndices.length; p += 1) {
        if (isTableFillBoundaryMessage_ACU(chat[allAiIndices[p]], resolvedIso)) {
            nextFillPos = p;
            break;
        }
    }

    if (lastFillPos < 0 && nextFillPos < 0) {
        return { promptStartIndex: clampedRaw, aligned: false, direction: 'none' };
    }

    const maxAllowedActive = options.allowEqualMax
        ? options.maxAiRounds
        : Math.max(options.keepAiRounds, options.maxAiRounds - 1);
    const autoFreqGap = Math.max(1, getSafeAutoUpdateFrequencyForWindow_ACU() - 1);

    // 优先向前回退（多保留跨界的 1~(F-1) 轮），保证不低于 keepAiRounds 且窗口外 0 遗漏、窗口内 0 提前泄露
    if (lastFillPos >= 0) {
        const alignedBackPos = lastFillPos + 1;
        const alignedBackIndex = allAiIndices[alignedBackPos];
        const clampedBackIndex = Math.max(lowerBound, alignedBackIndex);
        const activeAfterBack = allAiIndices.filter((idx) => idx >= clampedBackIndex).length;
        const extraRounds = rawPos - alignedBackPos;
        const hasCrossBoundaryBatch = nextFillPos >= rawPos;
        const batchSpan = hasCrossBoundaryBatch ? (nextFillPos - lastFillPos) : 0;
        const withinBatchPolicy = hasCrossBoundaryBatch
            ? (batchSpan <= options.maxAiRounds)
            : (extraRounds <= autoFreqGap);

        if (clampedBackIndex < clampedRaw && withinBatchPolicy && activeAfterBack <= maxAllowedActive) {
            return {
                promptStartIndex: clampedBackIndex,
                aligned: true,
                direction: 'backward',
            };
        }
    }

    // 兜底：若向前回退无空间（如 N=6、M=5 或此前无填表记录），且前方近期有填表落点，向前对齐到该落点之后
    if (nextFillPos >= rawPos && nextFillPos < allAiIndices.length - 1) {
        const alignedForwardPos = nextFillPos + 1;
        const forwardDrop = alignedForwardPos - rawPos;
        const activeAfterForward = allAiIndices.length - alignedForwardPos;
        if (forwardDrop <= autoFreqGap && activeAfterForward >= 1) {
            return {
                promptStartIndex: Math.max(lowerBound, allAiIndices[alignedForwardPos]),
                aligned: true,
                direction: 'forward',
            };
        }
    }

    return { promptStartIndex: clampedRaw, aligned: false, direction: 'none' };
}

/**
 * 纯函数：按照「满 N 截回 M」的正常运行锯齿周期，从当前总 AI 轮数反推此时理应活跃的轮数与起点锚点。
 * 不读取既有 promptStartIndex，避免在删楼越界自动重算时产生递归。
 */
export function computeDynamicContextWindowRecalcAnchor_ACU(
    chat: any[],
    options: {
        maxAiRounds: number;
        keepAiRounds: number;
        excludeTrailingUserMessage?: boolean;
    }
): DynamicContextWindowRecalcPlan_ACU {
    const safeChat = Array.isArray(chat) ? chat : [];
    const maxAiRounds = Math.max(2, Math.floor(Number(options.maxAiRounds) || 15));
    const keepAiRounds = Math.min(maxAiRounds - 1, Math.max(1, Math.floor(Number(options.keepAiRounds) || 5)));
    const excludeTrailingUserMessage = options.excludeTrailingUserMessage !== false;

    let completedEndIndex = safeChat.length - 1;
    if (excludeTrailingUserMessage && completedEndIndex >= 0 && safeChat[completedEndIndex]?.is_user === true) {
        completedEndIndex -= 1;
    }

    if (completedEndIndex < 0) {
        return {
            totalAiRounds: 0,
            targetActiveAiRounds: 0,
            targetPromptStartIndex: 0,
            boundaryStartIndex: 0,
        };
    }

    let boundaryStartIndex = 0;
    const eligibleAiIndices: number[] = [];
    for (let i = completedEndIndex; i >= 0; i -= 1) {
        const msg = safeChat[i];
        if (!msg) continue;
        if (isMessageUserManuallyHidden_ACU(safeChat, i, msg)) {
            boundaryStartIndex = i + 1;
            break;
        }
        if (isCountableAiMessage_ACU(msg)) {
            eligibleAiIndices.push(i);
        }
    }
    eligibleAiIndices.reverse();

    const totalAiRounds = eligibleAiIndices.length;
    if (totalAiRounds <= maxAiRounds) {
        return {
            totalAiRounds,
            targetActiveAiRounds: totalAiRounds,
            targetPromptStartIndex: 0,
            boundaryStartIndex,
        };
    }

    const step = maxAiRounds - keepAiRounds + 1;
    const rawTargetActiveAiRounds = keepAiRounds + ((totalAiRounds - maxAiRounds - 1) % step);
    const oldestKeptAiIndex = eligibleAiIndices[totalAiRounds - rawTargetActiveAiRounds];
    const rawPromptStartIndex = findKeepStartIndexForAiFloor_ACU(safeChat, oldestKeptAiIndex, boundaryStartIndex);
    const aligned = alignPromptStartIndexToFillBoundary_ACU(safeChat, rawPromptStartIndex, {
        lowerBound: boundaryStartIndex,
        completedEndIndex,
        maxAiRounds,
        keepAiRounds,
        allowEqualMax: true,
    });
    const targetPromptStartIndex = aligned.promptStartIndex;
    const targetActiveAiRounds = eligibleAiIndices.filter((idx) => idx >= targetPromptStartIndex).length;

    return {
        totalAiRounds,
        targetActiveAiRounds,
        targetPromptStartIndex,
        boundaryStartIndex,
    };
}

/**
 * 获取当前聊天持久化的提示词裁剪起点锚点（0 表示未省略任何旧楼层）。
 * 锚点仅保存在 chatMetadata + 内存 Map 中，绝不修改楼层在聊天 UI 中的显示状态。
 */
export function getDynamicContextWindowPromptStartIndex_ACU(chatInput?: any[], chatKey?: string): number {
    const chat = Array.isArray(chatInput) ? chatInput : getChatArray_ACU();
    if (!Array.isArray(chat) || chat.length === 0) {
        return 0;
    }

    const resolvedKey = getResolvedChatKey_ACU(chatKey);
    let stored = promptStartIndexByChat_ACU.get(resolvedKey);

    if (typeof stored !== 'number' || !Number.isFinite(stored)) {
        const metadata = (SillyTavern_API_ACU as any)?.chatMetadata;
        if (metadata && typeof metadata === 'object') {
            const storedChatId = String(metadata[DYNAMIC_WINDOW_CHAT_FIELD_ACU] ?? '').trim();
            const rawStoredIdx = metadata[DYNAMIC_WINDOW_START_INDEX_FIELD_ACU];
            const storedIdx = typeof rawStoredIdx === 'number' || typeof rawStoredIdx === 'string'
                ? Number(rawStoredIdx)
                : Number.NaN;
            const sameChat = !storedChatId || storedChatId === resolvedKey || resolvedKey === '__default_chat__';
            if (sameChat && rawStoredIdx !== '' && rawStoredIdx !== null && rawStoredIdx !== undefined && Number.isFinite(storedIdx)) {
                stored = storedIdx;
            }
        }
    }

    const normalized = typeof stored === 'number' && Number.isFinite(stored) ? Math.floor(stored) : 0;
    if (normalized <= 0) {
        return 0;
    }

    const effectiveUpperBound = chat[chat.length - 1]?.is_user === true ? chat.length - 1 : chat.length;
    // 若用户删楼回档导致原锚点越界，按照当前配置与历史总轮数动态重算窗口锚点
    if (normalized >= chat.length || (effectiveUpperBound > 0 && normalized >= effectiveUpperBound)) {
        const config = getCurrentVectorMemoryConfig_ACU() as any;
        const recalc = computeDynamicContextWindowRecalcAnchor_ACU(chat, {
            maxAiRounds: config?.dynamicContextWindowMaxAiRounds,
            keepAiRounds: config?.dynamicContextWindowKeepAiRounds,
        });
        promptStartIndexByChat_ACU.set(resolvedKey, recalc.targetPromptStartIndex);
        const metadata = (SillyTavern_API_ACU as any)?.chatMetadata;
        if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
            metadata[DYNAMIC_WINDOW_CHAT_FIELD_ACU] = resolvedKey;
            metadata[DYNAMIC_WINDOW_START_INDEX_FIELD_ACU] = recalc.targetPromptStartIndex;
        }
        return recalc.targetPromptStartIndex;
    }

    return normalized;
}

export async function setDynamicContextWindowPromptStartIndex_ACU(startIndex: number, chatKey?: string): Promise<void> {
    const next = Math.max(0, Math.floor(Number(startIndex) || 0));
    const resolvedKey = getResolvedChatKey_ACU(chatKey);
    promptStartIndexByChat_ACU.set(resolvedKey, next);

    const metadata = (SillyTavern_API_ACU as any)?.chatMetadata;
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        metadata[DYNAMIC_WINDOW_CHAT_FIELD_ACU] = resolvedKey;
        metadata[DYNAMIC_WINDOW_START_INDEX_FIELD_ACU] = next;
    }

    await saveChatMetadataToHost_ACU();
}

/**
 * 统计当前提示词有效上下文窗口（[promptStartIndex .. completedEndIndex]，遇到用户手动隐藏的楼层即止）。
 */
export function getActiveContextWindowStats_ACU(
    chatInput?: any[],
    options?: { excludeTrailingUserMessage?: boolean }
): ActiveContextWindowStats_ACU {
    const chat = Array.isArray(chatInput) ? chatInput : getChatArray_ACU();
    const excludeTrailingUserMessage = options?.excludeTrailingUserMessage !== false;

    let completedEndIndex = chat.length - 1;
    if (excludeTrailingUserMessage && completedEndIndex >= 0 && chat[completedEndIndex]?.is_user === true) {
        completedEndIndex -= 1;
    }

    const totalCompletedFloors = Math.max(0, completedEndIndex + 1);
    const rawPromptStartIndex = getDynamicContextWindowPromptStartIndex_ACU(chat);
    const promptStartIndex = Math.min(rawPromptStartIndex, totalCompletedFloors);

    const activeFloorIndices: number[] = [];
    const activeAiIndices: number[] = [];

    for (let i = completedEndIndex; i >= promptStartIndex; i -= 1) {
        const msg = chat[i];
        if (!msg) continue;
        if (isMessageUserManuallyHidden_ACU(chat, i, msg)) {
            break;
        }
        activeFloorIndices.push(i);
        if (isCountableAiMessage_ACU(msg)) {
            activeAiIndices.push(i);
        }
    }

    activeFloorIndices.reverse();
    activeAiIndices.reverse();

    return {
        completedEndIndex,
        promptStartIndex,
        promptExcludedFloorCount: promptStartIndex,
        activeFloorIndices,
        activeFloorCount: activeFloorIndices.length,
        activeAiIndices,
        activeAiRounds: activeAiIndices.length,
        hiddenFloorCount: promptStartIndex,
        totalCompletedFloors,
    };
}

/**
 * 解析当前轮次真正生效的「排除最新 N 条纪要」数量。
 * 当配置为含 X 的四则运算表达式时，根据当前提示词窗口内的活跃 AI 回复轮数动态求值（向下取整且不小于 0）。
 */
export function resolveEffectiveRecentExcludeCount_ACU(
    configInput?: Record<string, any> | null,
    chatInput?: any[],
    options?: { excludeTrailingUserMessage?: boolean }
): ResolvedRecentExcludeCount_ACU {
    const expr = normalizeRecentExcludeExpression_ACU(configInput?.recentFixedExcludeExpression);
    if (expr) {
        const parsed = parseRecentExcludeRule_ACU(expr);
        if (parsed.valid && parsed.mode === 'dynamic') {
            const stats = getActiveContextWindowStats_ACU(chatInput, options);
            return {
                count: parsed.evaluate(stats.activeAiRounds),
                mode: 'dynamic',
                expression: parsed.normalizedText,
                activeAiRounds: stats.activeAiRounds,
            };
        }
    }

    const staticCount = Math.max(
        0,
        Math.floor(Number(configInput?.recentFixedExcludeCount ?? configInput?.summaryIndexRecentFixedExcludeCount) || 0)
    );
    return {
        count: staticCount,
        mode: 'static',
        expression: '',
        activeAiRounds: 0,
    };
}

export function getDynamicContextWindowLastTouchAt_ACU(chatKey?: string): number {
    const resolvedKey = getResolvedChatKey_ACU(chatKey);
    const inMemory = lastTouchAtByChat_ACU.get(resolvedKey);
    if (typeof inMemory === 'number' && Number.isFinite(inMemory) && inMemory > 0) {
        return inMemory;
    }

    const metadata = (SillyTavern_API_ACU as any)?.chatMetadata;
    if (metadata && typeof metadata === 'object') {
        const storedChatId = String(metadata[DYNAMIC_WINDOW_CHAT_FIELD_ACU] ?? '').trim();
        const storedTs = Number(metadata[DYNAMIC_WINDOW_TOUCH_FIELD_ACU]);
        const sameChat = !storedChatId || storedChatId === resolvedKey || resolvedKey === '__default_chat__';
        if (sameChat && Number.isFinite(storedTs) && storedTs > 0) {
            return storedTs;
        }
    }
    return 0;
}

export function touchDynamicContextWindowActivity_ACU(chatKey?: string, now = Date.now()): void {
    if (!Number.isFinite(now) || now <= 0) return;
    const resolvedKey = getResolvedChatKey_ACU(chatKey);
    lastTouchAtByChat_ACU.set(resolvedKey, now);

    const metadata = (SillyTavern_API_ACU as any)?.chatMetadata;
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        metadata[DYNAMIC_WINDOW_CHAT_FIELD_ACU] = resolvedKey;
        metadata[DYNAMIC_WINDOW_TOUCH_FIELD_ACU] = now;
    }
}

/**
 * 纯规划函数：计算是否需要推进提示词裁剪起点锚点（包含第 0 楼开场白）。
 */
export function computeDynamicContextWindowShrinkPlan_ACU(
    chat: any[],
    options: {
        maxAiRounds: number;
        keepAiRounds: number;
        idleShrinkMinutes: number;
        lastTouchAt: number;
        now?: number;
        force?: boolean;
        excludeTrailingUserMessage?: boolean;
    }
): DynamicContextWindowShrinkPlan_ACU {
    const safeChat = Array.isArray(chat) ? chat : [];
    const maxAiRounds = Math.max(2, Math.floor(Number(options.maxAiRounds) || 15));
    const keepAiRounds = Math.min(maxAiRounds - 1, Math.max(1, Math.floor(Number(options.keepAiRounds) || 5)));
    const idleShrinkMinutes = Math.max(0, Math.floor(Number(options.idleShrinkMinutes) || 0));
    const lastTouchAt = Number(options.lastTouchAt) || 0;
    const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();

    const stats = getActiveContextWindowStats_ACU(safeChat, {
        excludeTrailingUserMessage: options.excludeTrailingUserMessage,
    });

    const hasLeadingNonAiBeforeFirstKept =
        stats.promptStartIndex > 0
        && stats.activeAiRounds === keepAiRounds
        && stats.activeAiIndices.length === keepAiRounds
        && stats.activeAiIndices[0] > stats.promptStartIndex;
    const manualTriggered = options.force === true && (stats.activeAiRounds > keepAiRounds || hasLeadingNonAiBeforeFirstKept);
    const exceededMax = stats.activeAiRounds > maxAiRounds;
    const elapsedMs = lastTouchAt > 0 ? Math.max(0, now - lastTouchAt) : 0;
    const idleTriggered =
        !manualTriggered
        && !exceededMax
        && idleShrinkMinutes > 0
        && lastTouchAt > 0
        && elapsedMs >= idleShrinkMinutes * 60_000
        && stats.activeAiRounds > keepAiRounds;

    if (
        (!manualTriggered && !exceededMax && !idleTriggered)
        || stats.activeAiIndices.length < keepAiRounds
        || (!hasLeadingNonAiBeforeFirstKept && stats.activeAiIndices.length <= keepAiRounds)
    ) {
        return {
            shouldShrink: false,
            reason: 'none',
            keepStartIndex: stats.promptStartIndex,
            newlyExcludedCount: 0,
            stats,
        };
    }

    const oldestKeptAiIndex = stats.activeAiIndices[stats.activeAiIndices.length - keepAiRounds];
    const rawKeepStartIndex = findKeepStartIndexForAiFloor_ACU(safeChat, oldestKeptAiIndex, stats.promptStartIndex);
    const aligned = alignPromptStartIndexToFillBoundary_ACU(safeChat, rawKeepStartIndex, {
        lowerBound: stats.promptStartIndex,
        completedEndIndex: stats.completedEndIndex,
        maxAiRounds,
        keepAiRounds,
        allowEqualMax: false,
    });
    const keepStartIndex = aligned.promptStartIndex;

    const newlyExcludedCount = Math.max(0, keepStartIndex - stats.promptStartIndex);
    const reason: DynamicContextWindowShrinkPlan_ACU['reason'] = manualTriggered
        ? 'manual'
        : exceededMax
          ? 'max_floors'
          : 'idle_timeout';

    return {
        shouldShrink: newlyExcludedCount > 0,
        reason,
        keepStartIndex,
        newlyExcludedCount,
        stats,
    };
}

export function shouldRunDynamicContextWindowForGeneration_ACU(type: any, params: any, dryRun: any): boolean {
    const config = getCurrentVectorMemoryConfig_ACU();
    if (config?.dynamicContextWindowEnabled !== true) {
        return false;
    }
    if (dryRun) {
        return false;
    }
    if (isQuietLikeGeneration_ACU(type, params)) {
        return false;
    }
    if (params?.automatic_trigger) {
        return false;
    }
    if (type === 'regenerate' || type === 'swipe' || type === 'impersonate') {
        return false;
    }
    return true;
}

/**
 * 仅在提示词组装窗口期间，在内存中临时将 [0 .. promptStartIndex - 1] 标记为 is_system=true；
 * 随后会在提示词组装完成事件或超时兜底时立即恢复原值，确保聊天 UI 完全不隐藏、不持久化。
 */
export function armPromptOnlyDynamicContextWindowMask_ACU(options?: {
    type?: any;
    params?: any;
    dryRun?: any;
}): { armed: boolean; maskedCount: number; promptStartIndex: number } {
    disarmPromptOnlyDynamicContextWindowMask_ACU('rearm');

    const config = getCurrentVectorMemoryConfig_ACU();
    if (config?.dynamicContextWindowEnabled !== true) {
        return { armed: false, maskedCount: 0, promptStartIndex: 0 };
    }
    if (options?.params?._acu_plot_aborted === true) {
        return { armed: false, maskedCount: 0, promptStartIndex: 0 };
    }
    if (isQuietLikeGeneration_ACU(options?.type, options?.params)) {
        return { armed: false, maskedCount: 0, promptStartIndex: 0 };
    }
    if (options?.params?.automatic_trigger) {
        return { armed: false, maskedCount: 0, promptStartIndex: 0 };
    }

    const chat = getChatArray_ACU();
    const promptStartIndex = getDynamicContextWindowPromptStartIndex_ACU(chat);
    if (promptStartIndex <= 0) {
        return { armed: false, maskedCount: 0, promptStartIndex: 0 };
    }

    const upperBound = Math.min(promptStartIndex, chat.length);
    const maskedIndices: number[] = [];
    for (let i = 0; i < upperBound; i += 1) {
        const msg = chat[i];
        if (msg && typeof msg === 'object' && msg.is_system !== true) {
            msg.is_system = true;
            maskedIndices.push(i);
        }
    }

    if (maskedIndices.length === 0) {
        return { armed: false, maskedCount: 0, promptStartIndex };
    }

    const timerId = setTimeout(() => {
        disarmPromptOnlyDynamicContextWindowMask_ACU('timeout');
    }, PROMPT_MASK_FAILSAFE_TIMEOUT_MS_ACU);
    if (typeof (timerId as any)?.unref === 'function') {
        (timerId as any).unref();
    }

    activePromptMask_ACU = {
        chatRef: chat,
        maskedIndices,
        maskedSet: new Set(maskedIndices),
        timerId,
    };

    logDebug_ACU(`[动态上下文窗口] 提示词组装期临时屏蔽前 ${maskedIndices.length} 层（promptStartIndex=${promptStartIndex}，UI 保持完整显示）`);
    return {
        armed: true,
        maskedCount: maskedIndices.length,
        promptStartIndex,
    };
}

/**
 * 立即撤除内存中的提示词临时屏蔽标记，恢复 chat[i].is_system = false。
 */
export function disarmPromptOnlyDynamicContextWindowMask_ACU(reason = 'unknown'): number {
    if (!activePromptMask_ACU) {
        return 0;
    }

    const { chatRef, maskedIndices, timerId } = activePromptMask_ACU;
    activePromptMask_ACU = null;

    if (timerId !== null) {
        clearTimeout(timerId);
    }

    let restoredCount = 0;
    for (const idx of maskedIndices) {
        const msg = chatRef?.[idx];
        if (msg && typeof msg === 'object') {
            msg.is_system = false;
            restoredCount += 1;
        }
    }

    if (restoredCount > 0 && reason !== 'test_reset') {
        logDebug_ACU(`[动态上下文窗口] 已恢复 ${restoredCount} 层内存标记（reason=${reason}）`);
    }
    return restoredCount;
}

/**
 * 在请求发送前执行动态上下文窗口检查：
 * - 未超限且未空闲超时：保持提示词锚点不变，纯尾部追加以锁定前缀缓存；
 * - 超限或空闲超时：推进持久化锚点 promptStartIndex，仅在提示词组装时省略旧楼层（含第 0 楼），UI 不隐藏。
 */
export async function applyDynamicContextWindowBeforeGeneration_ACU(options?: {
    type?: any;
    params?: any;
    dryRun?: any;
    source?: string;
    now?: number;
}): Promise<DynamicContextWindowApplyResult_ACU> {
    const params = options?.params;
    if (params && typeof params === 'object' && params._acu_dynamic_window_processed) {
        return {
            applied: false,
            skipped: true,
            reason: 'already_processed',
            hiddenCount: 0,
            promptStartIndex: getDynamicContextWindowPromptStartIndex_ACU(),
            activeAiRoundsBefore: 0,
            activeAiRoundsAfter: 0,
        };
    }

    if (!shouldRunDynamicContextWindowForGeneration_ACU(options?.type, params, options?.dryRun)) {
        return {
            applied: false,
            skipped: true,
            reason: 'gated_out',
            hiddenCount: 0,
            promptStartIndex: getDynamicContextWindowPromptStartIndex_ACU(),
            activeAiRoundsBefore: 0,
            activeAiRoundsAfter: 0,
        };
    }

    const chat = getChatArray_ACU();
    const chatKey = getResolvedChatKey_ACU();
    const now = Number.isFinite(options?.now) ? Number(options?.now) : Date.now();
    const hadStoredAnchor = hasStoredDynamicContextWindowAnchor_ACU(chatKey);
    const statsBefore = getActiveContextWindowStats_ACU(chat);

    if (
        lastPreGenPassStamp_ACU
        && lastPreGenPassStamp_ACU.chatKey === chatKey
        && lastPreGenPassStamp_ACU.completedEndIndex === statsBefore.completedEndIndex
        && now - lastPreGenPassStamp_ACU.at <= RECENT_PRE_GEN_DEDUPE_TTL_MS_ACU
    ) {
        if (params && typeof params === 'object') {
            params._acu_dynamic_window_processed = true;
        }
        return {
            applied: false,
            skipped: true,
            reason: 'deduped_pre_gen',
            hiddenCount: 0,
            promptStartIndex: statsBefore.promptStartIndex,
            activeAiRoundsBefore: statsBefore.activeAiRounds,
            activeAiRoundsAfter: statsBefore.activeAiRounds,
        };
    }

    if (params && typeof params === 'object') {
        params._acu_dynamic_window_processed = true;
    }
    lastPreGenPassStamp_ACU = {
        chatKey,
        completedEndIndex: statsBefore.completedEndIndex,
        at: now,
    };

    const config = getCurrentVectorMemoryConfig_ACU();
    const maxAiRounds = Math.max(2, Math.floor(Number(config.dynamicContextWindowMaxAiRounds) || 15));
    const keepAiRounds = Math.min(maxAiRounds - 1, Math.max(1, Math.floor(Number(config.dynamicContextWindowKeepAiRounds) || 5)));

    // 首次对已有长对话启用且尚未持久化锚点时，按 N/M 锯齿周期反推应活跃轮数（而非直接从 0 截回 M）
    if (!hadStoredAnchor && statsBefore.activeAiRounds > maxAiRounds) {
        const recalc = computeDynamicContextWindowRecalcAnchor_ACU(chat, {
            maxAiRounds,
            keepAiRounds,
        });
        if (recalc.targetPromptStartIndex > 0 && recalc.targetActiveAiRounds !== keepAiRounds) {
            try {
                await setDynamicContextWindowPromptStartIndex_ACU(recalc.targetPromptStartIndex, chatKey);
                const statsAfter = getActiveContextWindowStats_ACU(chat);
                logDebug_ACU(
                    `[动态上下文窗口] 首次对长对话初始化按周期重算锚点（source=${options?.source || 'unknown'}）：`
                    + `promptStartIndex 0 -> ${recalc.targetPromptStartIndex}（省略 ${recalc.targetPromptStartIndex} 层），`
                    + `活跃 AI 轮次 ${statsBefore.activeAiRounds} -> ${statsAfter.activeAiRounds}（UI 不隐藏）`
                );
                touchDynamicContextWindowActivity_ACU(chatKey, now);
                return {
                    applied: true,
                    reason: 'initial_recalc',
                    hiddenCount: recalc.targetPromptStartIndex,
                    promptStartIndex: recalc.targetPromptStartIndex,
                    activeAiRoundsBefore: statsBefore.activeAiRounds,
                    activeAiRoundsAfter: statsAfter.activeAiRounds,
                };
            } catch (error) {
                logWarn_ACU('[动态上下文窗口] 初始化重算提示词锚点失败，本轮保持原样继续生成:', error);
                touchDynamicContextWindowActivity_ACU(chatKey, now);
                return {
                    applied: false,
                    reason: 'anchor_update_failed',
                    hiddenCount: 0,
                    promptStartIndex: statsBefore.promptStartIndex,
                    activeAiRoundsBefore: statsBefore.activeAiRounds,
                    activeAiRoundsAfter: statsBefore.activeAiRounds,
                };
            }
        }
    }

    const lastTouchAt = getDynamicContextWindowLastTouchAt_ACU(chatKey);
    const plan = computeDynamicContextWindowShrinkPlan_ACU(chat, {
        maxAiRounds: config.dynamicContextWindowMaxAiRounds,
        keepAiRounds: config.dynamicContextWindowKeepAiRounds,
        idleShrinkMinutes: config.dynamicContextWindowIdleShrinkMinutes,
        lastTouchAt,
        now,
    });

    if (plan.shouldShrink) {
        try {
            await setDynamicContextWindowPromptStartIndex_ACU(plan.keepStartIndex, chatKey);
            const statsAfter = getActiveContextWindowStats_ACU(chat);
            logDebug_ACU(
                `[动态上下文窗口] 推进提示词裁剪锚点（source=${options?.source || 'unknown'}, reason=${plan.reason}）：`
                + `promptStartIndex ${plan.stats.promptStartIndex} -> ${plan.keepStartIndex}（新增省略 ${plan.newlyExcludedCount} 层），`
                + `活跃 AI 轮次 ${plan.stats.activeAiRounds} -> ${statsAfter.activeAiRounds}（UI 不隐藏）`
            );
            touchDynamicContextWindowActivity_ACU(chatKey, now);
            return {
                applied: true,
                reason: plan.reason,
                hiddenCount: plan.newlyExcludedCount,
                promptStartIndex: plan.keepStartIndex,
                activeAiRoundsBefore: plan.stats.activeAiRounds,
                activeAiRoundsAfter: statsAfter.activeAiRounds,
            };
        } catch (error) {
            logWarn_ACU('[动态上下文窗口] 推进提示词锚点失败，本轮保持原样继续生成:', error);
            touchDynamicContextWindowActivity_ACU(chatKey, now);
            return {
                applied: false,
                reason: 'anchor_update_failed',
                hiddenCount: 0,
                promptStartIndex: plan.stats.promptStartIndex,
                activeAiRoundsBefore: plan.stats.activeAiRounds,
                activeAiRoundsAfter: plan.stats.activeAiRounds,
            };
        }
    }

    touchDynamicContextWindowActivity_ACU(chatKey, now);
    return {
        applied: false,
        reason: 'within_window',
        hiddenCount: 0,
        promptStartIndex: plan.stats.promptStartIndex,
        activeAiRoundsBefore: plan.stats.activeAiRounds,
        activeAiRoundsAfter: plan.stats.activeAiRounds,
    };
}

/**
 * 手动立即将提示词窗口收缩到 M 轮（不受总开关与空闲时间限制，不影响界面显示）。
 */
export async function shrinkDynamicContextWindowNow_ACU(): Promise<{
    ok: boolean;
    hiddenCount: number;
    activeAiRoundsBefore: number;
    activeAiRoundsAfter: number;
}> {
    const chat = getChatArray_ACU();
    const config = getCurrentVectorMemoryConfig_ACU();
    const plan = computeDynamicContextWindowShrinkPlan_ACU(chat, {
        maxAiRounds: config.dynamicContextWindowMaxAiRounds,
        keepAiRounds: config.dynamicContextWindowKeepAiRounds,
        idleShrinkMinutes: config.dynamicContextWindowIdleShrinkMinutes,
        lastTouchAt: 0,
        force: true,
    });

    if (!plan.shouldShrink) {
        return {
            ok: true,
            hiddenCount: 0,
            activeAiRoundsBefore: plan.stats.activeAiRounds,
            activeAiRoundsAfter: plan.stats.activeAiRounds,
        };
    }

    await setDynamicContextWindowPromptStartIndex_ACU(plan.keepStartIndex);
    touchDynamicContextWindowActivity_ACU();
    const statsAfter = getActiveContextWindowStats_ACU(chat);
    return {
        ok: true,
        hiddenCount: plan.newlyExcludedCount,
        activeAiRoundsBefore: plan.stats.activeAiRounds,
        activeAiRoundsAfter: statsAfter.activeAiRounds,
    };
}

/**
 * 按照「满 N 截回 M」的正常运行规则，根据当前总 AI 轮数手动重算提示词窗口锚点（不影响界面显示）。
 */
export async function recalculateDynamicContextWindowAnchor_ACU(options?: {
    chatInput?: any[];
    chatKey?: string;
    excludeTrailingUserMessage?: boolean;
}): Promise<{
    ok: boolean;
    changed: boolean;
    prevPromptStartIndex: number;
    promptStartIndex: number;
    activeAiRoundsBefore: number;
    activeAiRoundsAfter: number;
    totalAiRounds: number;
}> {
    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const chatKey = options?.chatKey;
    const prevPromptStartIndex = getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);
    const statsBefore = getActiveContextWindowStats_ACU(chat, {
        excludeTrailingUserMessage: options?.excludeTrailingUserMessage,
    });
    const config = getCurrentVectorMemoryConfig_ACU();
    const recalc = computeDynamicContextWindowRecalcAnchor_ACU(chat, {
        maxAiRounds: config.dynamicContextWindowMaxAiRounds,
        keepAiRounds: config.dynamicContextWindowKeepAiRounds,
        excludeTrailingUserMessage: options?.excludeTrailingUserMessage,
    });

    disarmPromptOnlyDynamicContextWindowMask_ACU('manual_recalc');
    await setDynamicContextWindowPromptStartIndex_ACU(recalc.targetPromptStartIndex, chatKey);
    touchDynamicContextWindowActivity_ACU(chatKey);
    const statsAfter = getActiveContextWindowStats_ACU(chat, {
        excludeTrailingUserMessage: options?.excludeTrailingUserMessage,
    });

    return {
        ok: true,
        changed: prevPromptStartIndex !== recalc.targetPromptStartIndex,
        prevPromptStartIndex,
        promptStartIndex: recalc.targetPromptStartIndex,
        activeAiRoundsBefore: statsBefore.activeAiRounds,
        activeAiRoundsAfter: statsAfter.activeAiRounds,
        totalAiRounds: recalc.totalAiRounds,
    };
}

/**
 * 首次为尚未记录过锚点的已有长对话开启开关时，按「满 N 截回 M」规则初始化提示词窗口锚点。
 */
export async function initializeDynamicContextWindowIfNeeded_ACU(options?: {
    chatInput?: any[];
    chatKey?: string;
    now?: number;
}): Promise<{
    initialized: boolean;
    promptStartIndex: number;
    activeAiRoundsBefore: number;
    activeAiRoundsAfter: number;
    totalAiRounds: number;
}> {
    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const chatKey = options?.chatKey;
    if (hasStoredDynamicContextWindowAnchor_ACU(chatKey)) {
        return {
            initialized: false,
            promptStartIndex: getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey),
            activeAiRoundsBefore: 0,
            activeAiRoundsAfter: 0,
            totalAiRounds: 0,
        };
    }

    const config = getCurrentVectorMemoryConfig_ACU();
    const recalc = computeDynamicContextWindowRecalcAnchor_ACU(chat, {
        maxAiRounds: config.dynamicContextWindowMaxAiRounds,
        keepAiRounds: config.dynamicContextWindowKeepAiRounds,
    });
    if (recalc.targetPromptStartIndex <= 0) {
        return {
            initialized: false,
            promptStartIndex: 0,
            activeAiRoundsBefore: recalc.totalAiRounds,
            activeAiRoundsAfter: recalc.totalAiRounds,
            totalAiRounds: recalc.totalAiRounds,
        };
    }

    await setDynamicContextWindowPromptStartIndex_ACU(recalc.targetPromptStartIndex, chatKey);
    touchDynamicContextWindowActivity_ACU(chatKey, options?.now);
    const statsAfter = getActiveContextWindowStats_ACU(chat);
    return {
        initialized: true,
        promptStartIndex: recalc.targetPromptStartIndex,
        activeAiRoundsBefore: recalc.totalAiRounds,
        activeAiRoundsAfter: statsAfter.activeAiRounds,
        totalAiRounds: recalc.totalAiRounds,
    };
}

/**
 * 重置动态上下文窗口裁剪锚点到第 0 楼（提示词重新包含全量未隐藏历史）。
 */
export async function resetDynamicContextWindowAnchor_ACU(): Promise<{ ok: boolean; restoredCount: number }> {
    const chat = getChatArray_ACU();
    const prev = getDynamicContextWindowPromptStartIndex_ACU(chat);
    disarmPromptOnlyDynamicContextWindowMask_ACU('manual_reset');
    if (prev <= 0) {
        return { ok: true, restoredCount: 0 };
    }
    await setDynamicContextWindowPromptStartIndex_ACU(0);
    touchDynamicContextWindowActivity_ACU();
    return { ok: true, restoredCount: prev };
}

export const restoreAllHiddenFloors_ACU = resetDynamicContextWindowAnchor_ACU;
