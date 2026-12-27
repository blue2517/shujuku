import { readIsolatedTagData_ACU } from '../../data/repositories/chat-message-data-repo';
import { projectFlightModeHiddenChronicleRows_ACU } from '../flight-mode/flight-mode-hidden-rows';
import { getCurrentFlightModeState_ACU } from '../flight-mode/flight-mode-state';
import { getChatArray_ACU, saveChatMetadataToHost_ACU } from '../chat/chat-service';
import { loadTableStateFromFramesV2_ACU } from '../table/storage-frame-v2-replay';
import { isSqliteMode } from '../table/storage-mode';
import { isV2TagData_ACU } from '../table/storage-strategy-resolver';
import { getSortedSheetKeys_ACU } from '../template/chat-scope';
import { getLatestSummaryVectorRecallSnapshot_ACU } from '../vector/summary-vector-recall-cache';
import { getCurrentVectorMemoryConfig_ACU, isTableSnapshotCacheModeActive_ACU } from '../vector/vector-memory-config';
import {
    DEFAULT_ENTRY_PLACEMENT_ACU,
    DEFAULT_EXTRA_INDEX_PLACEMENT_ACU,
    applyGlobalWrapperTemplate_ACU,
    buildDefaultGlobalInjectionConfig_ACU,
    ensureExportConfigDefaults_ACU,
    ensureGlobalInjectionConfigDefaults_ACU,
    getFixedPlacementDefaultsForTable_ACU,
    isAtDepthLorebookPosition_ACU,
    normalizeKeywordScanScope_ACU,
    normalizePlacementConfig_ACU,
} from '../worldbook/injection-engine-config';
import { splitKeywordsByComma_ACU } from '../worldbook/injection-engine-entries';
import { getSheetColumnProjection_ACU } from '../../shared/ddl-utils';
import { SillyTavern_API_ACU } from '../../shared/host-api';
import type { KeywordScanScope_ACU } from '../../shared/models/table-data';
import { normalizeSummaryVectorIsolationKey_ACU } from '../../shared/summary-vector-index-scope';
import { logDebug_ACU, logWarn_ACU, parseTableTemplateJson_ACU } from '../../shared/utils';
import { getWorldbookBodyColumns_ACU } from '../../shared/worldbook-columns';
import { getDynamicContextWindowPromptStartIndex_ACU } from './dynamic-context-window';
import {
    getExternalWorldbookFloorRecallsForPrompt_ACU,
    isExternalWorldbookCacheActive_ACU,
} from './external-worldbook-cache';
import { applyPlotPresetContextTagFilters_ACU } from './helpers-context-tags';
import {
    currentChatFileIdentifier_ACU,
    currentJsonTableData_ACU,
    getCurrentIsolationKey_ACU,
    isQuietLikeGeneration_ACU,
    settings_ACU,
} from './state-manager';

export const TABLE_SNAPSHOT_METADATA_FIELD_ACU = 'TavernDB_ACU_TableSnapshotCacheState';
export const TABLE_SNAPSHOT_ANCHOR_RE_ACU = /<!--\s*acu_cache_snapshot\s*-->/i;
export const ACU_RECALL_START_TAG_ACU = '<!-- acu_recall_start -->';
export const ACU_RECALL_END_TAG_ACU = '<!-- acu_recall_end -->';
export const ACU_RECALL_MARKER_RE_ACU = /<!--\s*acu_recall_(?:start|end)\s*-->/i;
const TABLE_SNAPSHOT_STATE_VERSION_ACU = 5;
const DYNAMIC_CONTEXT_START_RE_ACU = /<!--\s*dynamic_context_start\s*-->/i;
const PROMPT_PASS_FAILSAFE_TIMEOUT_MS_ACU = 60_000;
const LEGACY_MEMORY_WRAPPER_START_ACU =
    '<过往记忆>\n\n以下是你回忆起的跟当前剧情有关的过往的记忆，你要特地注意该记忆所标注的时间，以及分析与当前剧情的相关性，完美地将其融入本轮的剧情编写中：';
const LEGACY_MEMORY_WRAPPER_END_ACU = '</过往记忆>';

export interface TableSnapshotFloorRecall_ACU {
    floorIndex: number;
    messageStamp: string;
    rowKeys: string[];
    renderedText: string;
    createdAt: number;
}

export interface TableSnapshotEpochState_ACU {
    version: number;
    chatKey: string;
    isolationKey: string;
    anchorPromptStartIndex: number;
    snapshotText: string;
    includedRowKeys: string[];
    recallableRowKeys: string[];
    floorRecalls: Record<string, TableSnapshotFloorRecall_ACU>;
    createdAt: number;
}

export interface TableSnapshotCacheStats_ACU {
    active: boolean;
    initialized: boolean;
    anchorPromptStartIndex: number;
    snapshotIncludedRowCount: number;
    floorRecallCount: number;
    snapshotCharLength: number;
}

type PreWindowSnapshotDataSource_ACU = 'pre_window_v2' | 'init_checkpoint' | 'empty_pre_window' | 'fallback_latest';

interface PreWindowBaselineCacheEntry_ACU {
    anchorPromptStartIndex: number;
    chatLength: number;
    data: Record<string, any> | null;
    source: PreWindowSnapshotDataSource_ACU;
}

const epochStateByScope_ACU = new Map<string, TableSnapshotEpochState_ACU>();
const preWindowBaselineCacheByScope_ACU = new Map<string, PreWindowBaselineCacheEntry_ACU>();
let activePromptPass_ACU: { timerId: ReturnType<typeof setTimeout> | null; dryRun: boolean } | null = null;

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

function getRawIsolationKey_ACU(isolationKey?: string): string {
    if (isolationKey !== undefined) {
        return String(isolationKey);
    }
    return String(getCurrentIsolationKey_ACU() || '');
}

function getResolvedIsolationKey_ACU(isolationKey?: string): string {
    return normalizeSummaryVectorIsolationKey_ACU(getRawIsolationKey_ACU(isolationKey));
}

function makeScopeKey_ACU(chatKey: string, isolationKey: string): string {
    return `${chatKey}::${isolationKey}`;
}

export function __resetTableSnapshotCacheStateForTests_ACU(): void {
    disarmTableSnapshotPromptPass_ACU('test_reset');
    epochStateByScope_ACU.clear();
    preWindowBaselineCacheByScope_ACU.clear();
}

export function clearTableSnapshotMemoryState_ACU(): void {
    disarmTableSnapshotPromptPass_ACU('chat_changed');
    epochStateByScope_ACU.clear();
    preWindowBaselineCacheByScope_ACU.clear();
}

function chatHasAnyV2Frames_ACU(chat: any[], rawIsolationKey: string): boolean {
    if (!Array.isArray(chat) || chat.length === 0) return false;
    for (let i = 0; i < chat.length; i += 1) {
        const msg = chat[i];
        if (!msg || msg.is_user === true) continue;
        const tagData = readIsolatedTagData_ACU(msg, rawIsolationKey);
        if (isV2TagData_ACU(tagData)) return true;
    }
    return false;
}

function extractInitCheckpointData_ACU(chat: any[], rawIsolationKey: string): Record<string, any> | null {
    if (!Array.isArray(chat) || chat.length === 0) return null;
    const firstAiIndex = chat.findIndex((m) => m && m.is_user !== true);
    if (firstAiIndex < 0) return null;
    const tagData = readIsolatedTagData_ACU(chat[firstAiIndex], rawIsolationKey) as any;
    if (!isV2TagData_ACU(tagData)) return null;
    const ckpt = tagData.storageFrame?.checkpoint;
    if (ckpt?.kind === 'full' && ckpt.reason === 'init' && ckpt.data && typeof ckpt.data === 'object') {
        return ckpt.data;
    }
    return null;
}

function hasNonInitFullCheckpointAtOrAfter_ACU(chat: any[], rawIsolationKey: string, minIndex: number): boolean {
    if (!Array.isArray(chat)) return false;
    const start = Math.max(0, Math.floor(minIndex));
    for (let i = start; i < chat.length; i += 1) {
        const msg = chat[i];
        if (!msg || msg.is_user === true) continue;
        const tagData = readIsolatedTagData_ACU(msg, rawIsolationKey) as any;
        if (!isV2TagData_ACU(tagData)) continue;
        const ckpt = tagData.storageFrame?.checkpoint;
        if (ckpt?.kind === 'full' && ckpt.reason !== 'init') {
            return true;
        }
    }
    return false;
}

/**
 * 保留窗口外历史快照的行数据（content），同时将最新表的呈现/导出配置（exportConfig、globalInjectionConfig、orderNo）
 * 同步到历史快照上，并剔除当前已被隐藏/删除的旧表，确保用户最新的导出设置始终生效且绝不引入窗口内新增行。
 */
function syncPreWindowConfigFromLatest_ACU(
    preWindowData: Record<string, any> | null | undefined,
    latestData: Record<string, any> | null | undefined,
): Record<string, any> | null {
    if (!preWindowData || typeof preWindowData !== 'object') return null;
    const cloned: Record<string, any> = JSON.parse(JSON.stringify(preWindowData));
    const hasLatestSheets = Boolean(
        latestData && typeof latestData === 'object'
        && Object.keys(latestData).some((k) => k.startsWith('sheet_')),
    );

    if (latestData && typeof latestData === 'object' && latestData.mate?.globalInjectionConfig) {
        cloned.mate = {
            ...(cloned.mate && typeof cloned.mate === 'object' ? cloned.mate : {}),
            globalInjectionConfig: JSON.parse(JSON.stringify(latestData.mate.globalInjectionConfig)),
        };
    }

    for (const key of Object.keys(cloned)) {
        if (!key.startsWith('sheet_')) continue;
        const sheet = cloned[key];
        if (!sheet || typeof sheet !== 'object') continue;
        if (Array.isArray(sheet.content) && Array.isArray(sheet.content[0]) && sheet.content[0][0] === null) {
            sheet.content[0][0] = 'row_id';
        }
        if (hasLatestSheets) {
            const latestSheet = latestData![key];
            if (!latestSheet || typeof latestSheet !== 'object') {
                delete cloned[key];
                continue;
            }
            if (latestSheet.exportConfig && typeof latestSheet.exportConfig === 'object') {
                sheet.exportConfig = JSON.parse(JSON.stringify(latestSheet.exportConfig));
            }
            if (Number.isFinite(latestSheet.orderNo)) {
                sheet.orderNo = latestSheet.orderNo;
            }
        }
    }

    return cloned;
}

/**
 * 解析严格窗口外边界（anchorPromptStartIndex - 1）的表格状态作为 Epoch 锁存快照基线：
 * - anchor === 0（所有楼层均在活跃窗口内）：仅保留开场白模板 init 基底（无则为空），窗口内新增条目不进快照也不进增量召回；
 * - anchor > 0（已省略 [0..anchor-1]）：只读回放 V2 历史帧至 maxMessageIndex = anchor - 1，严格衔接窗口原文起点；
 * - 非 V2 历史或被 compaction 折叠无法回放历史边界时，安全降级回 fallbackMergedData。
 */
async function resolvePreWindowSnapshotSourceData_ACU(options: {
    chat: any[];
    anchorPromptStartIndex: number;
    chatKey: string;
    rawIsolationKey: string;
    normalizedIsolationKey: string;
    fallbackMergedData: Record<string, any> | null | undefined;
}): Promise<{ data: Record<string, any> | null; source: PreWindowSnapshotDataSource_ACU }> {
    const {
        chat,
        anchorPromptStartIndex,
        chatKey,
        rawIsolationKey,
        normalizedIsolationKey,
        fallbackMergedData,
    } = options;
    const scopeKey = makeScopeKey_ACU(chatKey, normalizedIsolationKey);
    const cacheAndReturn = (
        data: Record<string, any> | null,
        source: PreWindowSnapshotDataSource_ACU,
    ): { data: Record<string, any> | null; source: PreWindowSnapshotDataSource_ACU } => {
        preWindowBaselineCacheByScope_ACU.set(scopeKey, {
            anchorPromptStartIndex,
            chatLength: Array.isArray(chat) ? chat.length : 0,
            data,
            source,
        });
        return { data, source };
    };

    if (!chatHasAnyV2Frames_ACU(chat, rawIsolationKey)) {
        return cacheAndReturn(fallbackMergedData ?? null, 'fallback_latest');
    }

    if (anchorPromptStartIndex <= 0) {
        const initData = extractInitCheckpointData_ACU(chat, rawIsolationKey);
        if (initData) {
            return cacheAndReturn(syncPreWindowConfigFromLatest_ACU(initData, fallbackMergedData), 'init_checkpoint');
        }
        return cacheAndReturn(null, 'empty_pre_window');
    }

    const boundaryIndex = anchorPromptStartIndex - 1;
    try {
        const preWindowData = await loadTableStateFromFramesV2_ACU(chat, rawIsolationKey, {
            maxMessageIndex: boundaryIndex,
            updateRuntimeState: false,
            allowTemporaryTemplateBaseline: false,
        });
        if (preWindowData && typeof preWindowData === 'object') {
            return cacheAndReturn(
                syncPreWindowConfigFromLatest_ACU(preWindowData as Record<string, any>, fallbackMergedData),
                'pre_window_v2',
            );
        }
    } catch (error) {
        logWarn_ACU(`[表格快照缓存] 回放窗口外历史边界 (maxMessageIndex=${boundaryIndex}) 失败，回退当前合并表:`, error);
        return cacheAndReturn(fallbackMergedData ?? null, 'fallback_latest');
    }

    // 若窗口内存在非 init full checkpoint（如历史 compaction / migration 折叠了旧基底），回退最新表避免丢历史；
    // 否则说明窗口外确实没有任何历史数据，返回空基线。
    if (hasNonInitFullCheckpointAtOrAfter_ACU(chat, rawIsolationKey, anchorPromptStartIndex)) {
        logDebug_ACU(`[表格快照缓存] 窗口外 [0..${boundaryIndex}] 无独立 V2 full checkpoint（已被后置 checkpoint 折叠），回退当前合并表`);
        return cacheAndReturn(fallbackMergedData ?? null, 'fallback_latest');
    }

    return cacheAndReturn(null, 'empty_pre_window');
}

function resolvePreWindowSnapshotSourceDataSync_ACU(options: {
    chat: any[];
    anchorPromptStartIndex: number;
    chatKey: string;
    rawIsolationKey: string;
    normalizedIsolationKey: string;
    fallbackMergedData: Record<string, any> | null | undefined;
}): Record<string, any> | null {
    const {
        chat,
        anchorPromptStartIndex,
        chatKey,
        rawIsolationKey,
        normalizedIsolationKey,
        fallbackMergedData,
    } = options;

    if (!chatHasAnyV2Frames_ACU(chat, rawIsolationKey)) {
        return fallbackMergedData ?? null;
    }

    if (anchorPromptStartIndex <= 0) {
        const initData = extractInitCheckpointData_ACU(chat, rawIsolationKey);
        return initData ? syncPreWindowConfigFromLatest_ACU(initData, fallbackMergedData) : null;
    }

    const scopeKey = makeScopeKey_ACU(chatKey, normalizedIsolationKey);
    const cached = preWindowBaselineCacheByScope_ACU.get(scopeKey);
    if (cached && cached.anchorPromptStartIndex === anchorPromptStartIndex) {
        return cached.data ? syncPreWindowConfigFromLatest_ACU(cached.data, fallbackMergedData) : null;
    }

    // 同步预览尚未预热时，后台异步预热供下次预览使用，本次先降级展示 fallbackMergedData
    void resolvePreWindowSnapshotSourceData_ACU(options).catch(() => {});
    return fallbackMergedData ?? null;
}

export function armTableSnapshotPromptPass_ACU(options?: {
    type?: any;
    params?: any;
    dryRun?: any;
}): boolean {
    disarmTableSnapshotPromptPass_ACU('rearm');
    if (!isTableSnapshotCacheModeActive_ACU() && !isExternalWorldbookCacheActive_ACU()) {
        return false;
    }
    if (options?.params?._acu_plot_aborted === true) {
        return false;
    }
    if (isQuietLikeGeneration_ACU(options?.type, options?.params)) {
        return false;
    }
    if (options?.params?.automatic_trigger) {
        return false;
    }

    const timerId = setTimeout(() => {
        disarmTableSnapshotPromptPass_ACU('timeout');
    }, PROMPT_PASS_FAILSAFE_TIMEOUT_MS_ACU);
    if (typeof (timerId as any)?.unref === 'function') {
        (timerId as any).unref();
    }
    activePromptPass_ACU = {
        timerId,
        dryRun: options?.dryRun === true || options?.params?.dryRun === true || options?.params?.dry_run === true,
    };
    return true;
}

export function disarmTableSnapshotPromptPass_ACU(reason = 'unknown'): boolean {
    if (!activePromptPass_ACU) {
        return false;
    }
    if (activePromptPass_ACU.timerId !== null) {
        clearTimeout(activePromptPass_ACU.timerId);
    }
    activePromptPass_ACU = null;
    if (reason !== 'test_reset' && reason !== 'rearm') {
        logDebug_ACU(`[表格快照缓存] 已解除本轮 Prompt 注入门控 (reason=${reason})`);
    }
    return true;
}

function loadEpochStateFromMetadata_ACU(
    chatKey: string,
    isolationKey: string,
): TableSnapshotEpochState_ACU | null {
    const scopeKey = makeScopeKey_ACU(chatKey, isolationKey);
    const cached = epochStateByScope_ACU.get(scopeKey);
    if (cached) {
        return cached;
    }

    const metadata = getLiveChatMetadata_ACU();
    const bag = metadata ? metadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU] : null;
    const raw = bag?.byIsolation && typeof bag.byIsolation === 'object'
        ? bag.byIsolation[isolationKey]
        : null;
    if (!raw || typeof raw !== 'object' || raw.version !== TABLE_SNAPSHOT_STATE_VERSION_ACU) {
        return null;
    }
    const storedChatKey = String(raw.chatKey || '').trim();
    if (storedChatKey && storedChatKey !== chatKey && chatKey !== '__default_chat__') {
        return null;
    }
    const normalized: TableSnapshotEpochState_ACU = {
        version: TABLE_SNAPSHOT_STATE_VERSION_ACU,
        chatKey: storedChatKey || chatKey,
        isolationKey,
        anchorPromptStartIndex: Number.isFinite(Number(raw.anchorPromptStartIndex))
            ? Math.max(0, Math.floor(Number(raw.anchorPromptStartIndex)))
            : 0,
        snapshotText: typeof raw.snapshotText === 'string' ? raw.snapshotText : '',
        includedRowKeys: Array.isArray(raw.includedRowKeys) ? raw.includedRowKeys.map(String) : [],
        recallableRowKeys: Array.isArray(raw.recallableRowKeys) ? raw.recallableRowKeys.map(String) : [],
        floorRecalls: raw.floorRecalls && typeof raw.floorRecalls === 'object' ? { ...raw.floorRecalls } : {},
        createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    };
    epochStateByScope_ACU.set(scopeKey, normalized);
    return normalized;
}

async function persistEpochState_ACU(state: TableSnapshotEpochState_ACU): Promise<void> {
    const scopeKey = makeScopeKey_ACU(state.chatKey, state.isolationKey);
    epochStateByScope_ACU.set(scopeKey, state);

    const metadata = getLiveChatMetadata_ACU();
    if (metadata) {
        const existingBag = metadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU];
        const prevByIsolation = (existingBag && typeof existingBag === 'object' && existingBag.byIsolation && typeof existingBag.byIsolation === 'object')
            ? existingBag.byIsolation
            : {};
        metadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU] = {
            version: TABLE_SNAPSHOT_STATE_VERSION_ACU,
            byIsolation: {
                ...prevByIsolation,
                [state.isolationKey]: state,
            },
        };
        try {
            await saveChatMetadataToHost_ACU();
        } catch (error) {
            logWarn_ACU('[表格快照缓存] 保存 chatMetadata 失败，已保留内存状态:', error);
        }
    }
}

export async function invalidateTableSnapshotEpoch_ACU(options?: {
    chatKey?: string;
    isolationKey?: string;
}): Promise<boolean> {
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const rawIsolationKey = getRawIsolationKey_ACU(options?.isolationKey);
    const isolationKey = normalizeSummaryVectorIsolationKey_ACU(rawIsolationKey);
    const scopeKey = makeScopeKey_ACU(chatKey, isolationKey);
    const removedMemory = epochStateByScope_ACU.delete(scopeKey);
    preWindowBaselineCacheByScope_ACU.delete(scopeKey);

    let removedMetadata = false;
    const metadata = getLiveChatMetadata_ACU();
    if (metadata) {
        const existingBag = metadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU];
        if (existingBag && typeof existingBag === 'object' && existingBag.byIsolation && typeof existingBag.byIsolation === 'object') {
            if (Object.prototype.hasOwnProperty.call(existingBag.byIsolation, isolationKey)) {
                const nextByIsolation = { ...existingBag.byIsolation };
                delete nextByIsolation[isolationKey];
                metadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU] = {
                    ...existingBag,
                    version: TABLE_SNAPSHOT_STATE_VERSION_ACU,
                    byIsolation: nextByIsolation,
                };
                removedMetadata = true;
                try {
                    await saveChatMetadataToHost_ACU();
                } catch (error) {
                    logWarn_ACU('[表格快照缓存] 清理 chatMetadata 快照失败，已清理内存状态:', error);
                }
            }
        }
    }

    if (removedMemory || removedMetadata) {
        logDebug_ACU(`[表格快照缓存] 已作废旧 Epoch 锁存快照，将在下次生成组装上下文时重建 (chat=${chatKey}, isolation=${isolationKey})`);
    }

    // 预热新锚点对应的窗口外基线缓存，便于用户在首次发送前通过提示词查看器直接预览准确快照
    try {
        const chat = getChatArray_ACU();
        const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);
        if (currentAnchor > 0 && chatHasAnyV2Frames_ACU(chat, rawIsolationKey)) {
            await resolvePreWindowSnapshotSourceData_ACU({
                chat,
                anchorPromptStartIndex: currentAnchor,
                chatKey,
                rawIsolationKey,
                normalizedIsolationKey: isolationKey,
                fallbackMergedData: currentJsonTableData_ACU,
            });
        }
    } catch (_) {}

    return removedMemory || removedMetadata;
}

function escapeCell_ACU(v: any): string {
    return v === null || v === undefined ? '' : String(v);
}

function buildMarkdownTable_ACU(headers: string[], rows: any[][]): string {
    if (!Array.isArray(headers) || headers.length === 0) return '';
    const lines: string[] = [];
    lines.push(`| ${headers.join(' | ')} |`);
    lines.push(`|${headers.map(() => '---').join('|')}|`);
    for (const row of Array.isArray(rows) ? rows : []) {
        const cells = headers.map((_, idx) => escapeCell_ACU(Array.isArray(row) ? row[idx] : ''));
        lines.push(`| ${cells.join(' | ')} |`);
    }
    return lines.join('\n');
}

function applyTemplateWithFallback_ACU(
    template: string | null | undefined,
    bodyMarkdown: string,
    defaultHeading: string,
): string {
    const trimmedBody = String(bodyMarkdown || '').trim();
    if (!trimmedBody) return '';
    const rawTpl = typeof template === 'string' ? template.trim() : '';
    const defaultSection = `# ${defaultHeading}\n\n${trimmedBody}`;
    if (rawTpl && rawTpl.includes('$1')) {
        return rawTpl.replace('$1', defaultSection).trim();
    }
    return defaultSection;
}

function applyExtraIndexTemplate_ACU(
    template: string | null | undefined,
    tableMarkdown: string,
    entryName: string,
): string {
    const trimmedTable = String(tableMarkdown || '').trim();
    if (!trimmedTable) return '';
    const rawTpl = typeof template === 'string' ? template.trim() : '';
    if (rawTpl && rawTpl.includes('$1')) {
        return rawTpl.replace('$1', trimmedTable).trim();
    }
    return `# ${entryName}\n\n${trimmedTable}`;
}

interface ParsedSplitRow_ACU {
    rowKey: string;
    indexCode: string;
    rawRow: any[];
    mainCells: any[];
    keywords: string[];
    rawIndex: number;
}

function buildCanonicalRowKey_ACU(
    sheetKey: string,
    rawRow: any[],
    visibleColumns: Array<{ header: string; sourceIndex: number }>,
    fallbackRowIdx: number,
): string {
    const rowIdCell = String(rawRow[0] ?? '').trim();
    if (rowIdCell) {
        return `${sheetKey}::id::${rowIdCell}`;
    }
    const fingerprint = visibleColumns
        .slice(0, 2)
        .map((col) => String(rawRow[col.sourceIndex] ?? '').trim())
        .join('|');
    return `${sheetKey}::r${fallbackRowIdx}::${fingerprint}`;
}

function extractRowKeywords_ACU(
    keywordsSpec: string,
    visibleColumns: Array<{ header: string; sourceIndex: number }>,
    rawRow: any[],
): string[] {
    const specList = splitKeywordsByComma_ACU(keywordsSpec || '');
    if (specList.length === 0) return [];
    const keys: string[] = [];
    for (const token of specList) {
        const matchedCol = visibleColumns.find((c) => c.header === token);
        if (matchedCol) {
            const cellValue = String(rawRow[matchedCol.sourceIndex] ?? '').trim();
            if (cellValue) {
                for (const part of splitKeywordsByComma_ACU(cellValue)) {
                    keys.push(part);
                    const bracketMatch = part.match(/^([^（(]+)[（(]/);
                    if (bracketMatch && bracketMatch[1]?.trim()) {
                        keys.push(bracketMatch[1].trim());
                    }
                }
            }
        } else {
            keys.push(token);
        }
    }
    return [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
}

interface SnapshotPlacement_ACU {
    position: string;
    depth: number;
    order: number;
}

interface PositionedSnapshotSection_ACU {
    content: string;
    placement: SnapshotPlacement_ACU;
    sheetIndex: number;
    subOrder: number; // 0 = extraIndex / global readable, 1 = main entry
}

const POSITION_SORT_RANK_MAP_ACU: Record<string, number> = {
    before_character_definition: 0,
    after_character_definition: 1,
    before_example_messages: 2,
    after_example_messages: 3,
    before_author_note: 4,
    after_author_note: 5,
};

function getPositionSortRank_ACU(position: string): number {
    return Object.prototype.hasOwnProperty.call(POSITION_SORT_RANK_MAP_ACU, position)
        ? POSITION_SORT_RANK_MAP_ACU[position]
        : 6;
}

function comparePositionedSections_ACU(a: PositionedSnapshotSection_ACU, b: PositionedSnapshotSection_ACU): number {
    const rankDiff = getPositionSortRank_ACU(a.placement.position) - getPositionSortRank_ACU(b.placement.position);
    if (rankDiff !== 0) return rankDiff;

    // 仅 @D 指定深度条目按 depth 降序排列（深度越大在提示词中越靠前）；非 @D 条目忽略残留 depth 字段
    if (isAtDepthLorebookPosition_ACU(a.placement.position)) {
        const depthDiff = b.placement.depth - a.placement.depth;
        if (depthDiff !== 0) return depthDiff;
    }

    const orderDiff = a.placement.order - b.placement.order;
    if (orderDiff !== 0) return orderDiff;

    const sheetDiff = a.sheetIndex - b.sheetIndex;
    if (sheetDiff !== 0) return sheetDiff;

    return a.subOrder - b.subOrder;
}

function resolveGlobalInjectionConfig_ACU(mergedData: Record<string, any> | null | undefined) {
    let templateGlobalCfg: any = null;
    try {
        templateGlobalCfg = parseTableTemplateJson_ACU({ stripSeedRows: false })?.mate?.globalInjectionConfig;
    } catch {
        templateGlobalCfg = null;
    }
    const globalCfgRaw =
        mergedData?.mate?.globalInjectionConfig
        ?? currentJsonTableData_ACU?.mate?.globalInjectionConfig
        ?? templateGlobalCfg;
    return ensureGlobalInjectionConfigDefaults_ACU(globalCfgRaw);
}

function resolveGlobalReadablePlacement_ACU(mergedData: Record<string, any> | null | undefined): SnapshotPlacement_ACU {
    const globalCfg = resolveGlobalInjectionConfig_ACU(mergedData);
    const defaults = buildDefaultGlobalInjectionConfig_ACU();
    const readablePlacement = normalizePlacementConfig_ACU(globalCfg?.readableEntryPlacement, defaults.readableEntryPlacement);
    const wrapperPlacement = normalizePlacementConfig_ACU(globalCfg?.wrapperPlacement, defaults.wrapperPlacement);

    const isSameSlot =
        readablePlacement.position === wrapperPlacement.position
        && (!isAtDepthLorebookPosition_ACU(readablePlacement.position) || readablePlacement.depth === wrapperPlacement.depth);
    if (isSameSlot) {
        return {
            ...readablePlacement,
            order: wrapperPlacement.order,
        };
    }
    return readablePlacement;
}

interface SheetPlan_ACU {
    sheetKey: string;
    tableName: string;
    table: any;
    config: Record<string, any>;
    isCustomExport: boolean;
    isLegacyOutline: boolean;
    isLegacySummary: boolean;
    isLegacyImportantPersons: boolean;
    isGlobalReadableTable: boolean;
    isSplitKeyword: boolean;
    mainEntryDisabled: boolean;
    entryPlacement: SnapshotPlacement_ACU;
    extraIndexPlacement: SnapshotPlacement_ACU;
    sqlInjectionTemplate: string;
    visibleColumns: Array<{ header: string; sourceIndex: number }>;
    bodyColumns: Array<{ header: string; sourceIndex: number }>;
    effectiveSourceRows: any[][];
    extraIndexSpec: {
        entryName: string;
        indexCols: string[];
        indexRows: string[][];
        mainCols: string[];
        mainColIndices: number[];
    } | null;
    keywordsSpec: string;
    parsedRows: ParsedSplitRow_ACU[];
}

function prepareSheetPlan_ACU(sheetKey: string, table: any): SheetPlan_ACU | null {
    if (!table || !table.name || !Array.isArray(table.content)) return null;
    const tableName = String(table.name).trim();
    const rawExportCfg = table.exportConfig || {};

    if (!rawExportCfg.enabled && rawExportCfg.injectIntoWorldbook === false) {
        return null;
    }

    const config = ensureExportConfigDefaults_ACU(table.exportConfig, tableName || sheetKey);
    const isCustomExport = config.enabled === true;
    const isLegacyOutline = !isCustomExport && tableName === '总体大纲';
    const isLegacySummary = !isCustomExport && tableName === '总结表';
    const isLegacyImportantPersons = !isCustomExport && tableName === '重要人物表';

    const mainEntryDisabled = rawExportCfg.injectIntoWorldbook === false;
    const hasExtraIndexEnabled = config.extraIndexEnabled === true;
    if (isCustomExport && mainEntryDisabled && !hasExtraIndexEnabled) {
        return null;
    }

    const visibleColumns = getSheetColumnProjection_ACU(table).visibleColumns.filter((c) => c.sourceIndex > 0);
    const bodyColumns = getWorldbookBodyColumns_ACU(table);
    const allRows: any[][] = table.content.slice(1);
    const effectiveSourceRows: any[][] = allRows.filter((row: any) =>
        Array.isArray(row) && visibleColumns.some((col) => String(row[col.sourceIndex] ?? '').trim() !== ''),
    );

    const sqlInjectionTemplate = isSqliteMode() && typeof config.sqlInjectionTemplate === 'string'
        ? config.sqlInjectionTemplate.trim()
        : '';

    if (effectiveSourceRows.length === 0 && !sqlInjectionTemplate) {
        return null;
    }

    const bodyHeaders = bodyColumns.map((c) => c.header);
    const effectiveBodyRows: any[][] = effectiveSourceRows.map((row: any[]) => bodyColumns.map((col) => row[col.sourceIndex]));

    let extraIndexSpec: SheetPlan_ACU['extraIndexSpec'] = null;
    if (isCustomExport && hasExtraIndexEnabled && bodyHeaders.length > 0) {
        const selectedRaw: any[] = Array.isArray(config.extraIndexColumns) ? config.extraIndexColumns : [];
        const selectedCols: string[] = [...new Set(selectedRaw.filter((col): col is string => typeof col === 'string' && bodyHeaders.includes(col)))];
        if (selectedCols.length > 0) {
            const modeMap = (config.extraIndexColumnModes && typeof config.extraIndexColumnModes === 'object')
                ? config.extraIndexColumnModes
                : {};
            const selectedMeta = selectedCols
                .map((col: string) => ({
                    name: col,
                    idx: bodyHeaders.indexOf(col),
                    mode: (modeMap as Record<string, string>)[col] === 'index_only' ? 'index_only' : 'both',
                }))
                .filter((m) => m.idx >= 0);
            if (selectedMeta.length > 0) {
                const indexOnlySet = new Set(selectedMeta.filter((m) => m.mode === 'index_only').map((m) => m.idx));
                const mainColIndices = bodyHeaders.map((_, idx) => idx).filter((idx) => !indexOnlySet.has(idx));
                const indexColIndices = selectedMeta.map((m) => m.idx);
                extraIndexSpec = {
                    entryName: String(config.extraIndexEntryName || `${config.entryName || tableName}-索引`).trim() || `${config.entryName || tableName}-索引`,
                    indexCols: selectedMeta.map((m) => m.name),
                    indexRows: effectiveBodyRows.map((r: any[]) => indexColIndices.map((i) => escapeCell_ACU(r[i]))),
                    mainCols: mainColIndices.map((idx) => bodyHeaders[idx]),
                    mainColIndices,
                };
            }
        }
    }

    const isLegacySpecialSplit = !isCustomExport
        && (tableName === '总结表' || tableName === '纪要表' || tableName === '重要人物表');
    const isExplicitSplitKeyword = isCustomExport
        && config.splitByRow === true
        && config.entryType === 'keyword';
    const isSplitKeyword = isExplicitSplitKeyword || isLegacySpecialSplit;
    const isGlobalReadableTable = !isCustomExport
        && !isLegacyOutline
        && !isLegacySummary
        && !isLegacyImportantPersons
        && !isSplitKeyword;

    const fixedDefaults = getFixedPlacementDefaultsForTable_ACU(tableName);
    const isLegacySpecialTable = isLegacyOutline || isLegacySummary || isLegacyImportantPersons;
    const entryPlacement = isCustomExport
        ? normalizePlacementConfig_ACU(config.entryPlacement, DEFAULT_ENTRY_PLACEMENT_ACU)
        : isLegacySpecialTable
            ? normalizePlacementConfig_ACU(config.fixedEntryPlacement, fixedDefaults.entry)
            : normalizePlacementConfig_ACU(config.entryPlacement, DEFAULT_ENTRY_PLACEMENT_ACU);
    const extraIndexPlacement = isCustomExport
        ? normalizePlacementConfig_ACU(config.extraIndexPlacement, DEFAULT_EXTRA_INDEX_PLACEMENT_ACU)
        : isLegacySpecialTable
            ? normalizePlacementConfig_ACU(config.fixedIndexPlacement, fixedDefaults.index)
            : normalizePlacementConfig_ACU(config.extraIndexPlacement, DEFAULT_EXTRA_INDEX_PLACEMENT_ACU);

    let keywordsSpec = typeof config.keywords === 'string' ? config.keywords : '';
    if (!keywordsSpec && isLegacySpecialSplit) {
        keywordsSpec = (tableName === '重要人物表') ? '姓名,角色名' : '编码索引';
    }

    const mainColIndices = extraIndexSpec ? extraIndexSpec.mainColIndices : bodyHeaders.map((_, idx) => idx);
    const codeCol = visibleColumns.find((col) => col.header === '编码索引');

    const parsedRows: ParsedSplitRow_ACU[] = effectiveSourceRows.map((rawRow, idx) => {
        const bodyRow = effectiveBodyRows[idx];
        const mainCells = mainColIndices.map((ci) => bodyRow[ci]);
        const rowKey = buildCanonicalRowKey_ACU(sheetKey, rawRow, visibleColumns, idx);
        const indexCode = codeCol ? String(rawRow[codeCol.sourceIndex] ?? '').trim() : '';
        const keywords = isSplitKeyword ? extractRowKeywords_ACU(keywordsSpec, visibleColumns, rawRow) : [];
        return {
            rowKey,
            indexCode,
            rawRow,
            mainCells,
            keywords,
            rawIndex: idx,
        };
    });

    return {
        sheetKey,
        tableName,
        table,
        config,
        isCustomExport,
        isLegacyOutline,
        isLegacySummary,
        isLegacyImportantPersons,
        isGlobalReadableTable,
        isSplitKeyword,
        mainEntryDisabled,
        entryPlacement,
        extraIndexPlacement,
        sqlInjectionTemplate,
        visibleColumns,
        bodyColumns,
        effectiveSourceRows,
        extraIndexSpec,
        keywordsSpec,
        parsedRows,
    };
}

function getProjectedData_ACU(mergedData: Record<string, any> | null | undefined): Record<string, any> | null {
    if (!mergedData || typeof mergedData !== 'object') return null;
    const flightMode = getCurrentFlightModeState_ACU();
    if (flightMode.enabled && flightMode.hiddenRowIds.length > 0) {
        try {
            return projectFlightModeHiddenChronicleRows_ACU(mergedData, flightMode);
        } catch (error) {
            logWarn_ACU('[表格快照缓存] FlightMode 投影失败，回退原始表数据:', error);
        }
    }
    return mergedData;
}

export interface BuildTableEpochSnapshotSeedOptions_ACU {
    completedEndIndex?: number;
    extraScanText?: string;
    vectorIndexCodes?: Iterable<string>;
    vectorRowKeys?: Iterable<string>;
    plotSettings?: Record<string, any> | null;
}

function buildActiveWindowCompletedScanTexts_ACU(
    chat: any[],
    anchorPromptStartIndex: number,
    completedEndIndex?: number,
    plotSettings?: Record<string, any> | null,
): Record<KeywordScanScope_ACU, string> {
    if (!Array.isArray(chat) || chat.length === 0) {
        return { raw: '', filtered: '', user_only: '' };
    }
    const start = Math.max(0, Math.floor(anchorPromptStartIndex));
    const defaultEnd = chat[chat.length - 1]?.is_user === true ? chat.length - 2 : chat.length - 1;
    const end = completedEndIndex !== undefined
        ? Math.min(chat.length - 1, Math.floor(completedEndIndex))
        : defaultEnd;
    if (end < start) {
        return { raw: '', filtered: '', user_only: '' };
    }
    const rawParts: string[] = [];
    const filteredParts: string[] = [];
    const userOnlyParts: string[] = [];
    for (let i = start; i <= end; i += 1) {
        const msg = chat[i];
        if (!msg || msg.is_system === true || msg._qrf_from_planning || msg?.extra?.type === 'narrator') {
            continue;
        }
        const mes = String(msg.mes || '').trim();
        if (!mes) continue;
        rawParts.push(mes);
        if (msg.is_user === true) {
            filteredParts.push(mes);
            userOnlyParts.push(mes);
        } else {
            const cleaned = applyPlotPresetContextTagFilters_ACU(mes, plotSettings).trim();
            if (cleaned) filteredParts.push(cleaned);
        }
    }
    return {
        raw: rawParts.join('\n').toLowerCase(),
        filtered: filteredParts.join('\n').toLowerCase(),
        user_only: userOnlyParts.join('\n').toLowerCase(),
    };
}

export function buildTableEpochSnapshot_ACU(
    mergedData: Record<string, any> | null | undefined,
    chat: any[],
    anchorPromptStartIndex: number,
    seedOptions?: BuildTableEpochSnapshotSeedOptions_ACU,
): { snapshotText: string; includedRowKeys: string[]; recallableRowKeys: string[] } {
    const projected = getProjectedData_ACU(mergedData);
    if (!projected) {
        return { snapshotText: '', includedRowKeys: [], recallableRowKeys: [] };
    }

    const effectivePlotSettings = seedOptions?.plotSettings !== undefined
        ? seedOptions.plotSettings
        : settings_ACU?.plotSettings;
    const baseWindowScans = buildActiveWindowCompletedScanTexts_ACU(
        chat,
        anchorPromptStartIndex,
        seedOptions?.completedEndIndex,
        effectivePlotSettings,
    );
    const extraScanLower = String(seedOptions?.extraScanText || '').trim().toLowerCase();
    const activeWindowScanByScope: Record<KeywordScanScope_ACU, string> = {
        raw: [baseWindowScans.raw, extraScanLower].filter(Boolean).join('\n'),
        filtered: [baseWindowScans.filtered, extraScanLower].filter(Boolean).join('\n'),
        user_only: [baseWindowScans.user_only, extraScanLower].filter(Boolean).join('\n'),
    };
    const vectorIndexCodes = new Set(
        Array.from(seedOptions?.vectorIndexCodes || []).map((c) => String(c || '').trim()).filter(Boolean),
    );
    const vectorRowKeys = new Set(
        Array.from(seedOptions?.vectorRowKeys || []).map((k) => String(k || '').trim()).filter(Boolean),
    );

    const sheetKeys = getSortedSheetKeys_ACU(projected);
    const globalReadableParts: string[] = [];
    let firstReadableSheetIndex = -1;
    const positionedSections: PositionedSnapshotSection_ACU[] = [];
    const includedRowKeys = new Set<string>();
    const recallableRowKeys = new Set<string>();

    const collectSeededSplitRows = (plan: SheetPlan_ACU): ParsedSplitRow_ACU[] => {
        const { config, parsedRows, visibleColumns } = plan;
        const filterColName = config.dynamicWindowEnabled === true
            ? String(config.dynamicWindowFilterColumn || '').trim()
            : '';
        const filterVal = config.dynamicWindowEnabled === true
            ? String(config.dynamicWindowFilterValue ?? '').trim()
            : '';
        const filterCol = filterColName ? visibleColumns.find((c) => c.header === filterColName) : undefined;
        const isSummaryOrChronicle = plan.tableName === '纪要表' || plan.tableName === '总结表';
        const scanScope = normalizeKeywordScanScope_ACU(config.keywordScanScope, plan.tableName, config);
        const activeWindowScanLower = activeWindowScanByScope[scanScope];

        const seededRows: ParsedSplitRow_ACU[] = [];
        for (const r of parsedRows) {
            const inSceneMatched = Boolean(
                filterCol && filterVal !== '' && String(r.rawRow[filterCol.sourceIndex] ?? '').trim() === filterVal,
            );
            const keywordMatched = activeWindowScanLower.length > 0
                && r.keywords.some((kw) => kw.length > 0 && activeWindowScanLower.includes(kw.toLowerCase()));
            const vectorMatched = isSummaryOrChronicle && (
                (r.indexCode && vectorIndexCodes.has(r.indexCode))
                || vectorRowKeys.has(r.rowKey)
                || (String(r.rawRow[0] ?? '').trim() !== '' && vectorRowKeys.has(String(r.rawRow[0]).trim()))
            );
            if (inSceneMatched || keywordMatched || vectorMatched) {
                seededRows.push(r);
                includedRowKeys.add(r.rowKey);
            } else {
                recallableRowKeys.add(r.rowKey);
            }
        }
        return seededRows;
    };

    for (let sheetIndex = 0; sheetIndex < sheetKeys.length; sheetIndex += 1) {
        const sheetKey = sheetKeys[sheetIndex];
        const plan = prepareSheetPlan_ACU(sheetKey, projected[sheetKey]);
        if (!plan) continue;

        const {
            tableName,
            config,
            isLegacyOutline,
            isLegacySummary,
            isLegacyImportantPersons,
            isGlobalReadableTable,
            isSplitKeyword,
            mainEntryDisabled,
            entryPlacement,
            extraIndexPlacement,
            sqlInjectionTemplate,
            extraIndexSpec,
            parsedRows,
            visibleColumns,
            bodyColumns,
        } = plan;

        // 0. 普通非自定义导出常驻表：合并进统一的 <最新数据与记录> 包裹条目，按全局注入配置排序
        if (isGlobalReadableTable) {
            if (mainEntryDisabled) continue;
            if (firstReadableSheetIndex < 0) {
                firstReadableSheetIndex = sheetIndex;
            }
            if (sqlInjectionTemplate) {
                globalReadableParts.push(sqlInjectionTemplate);
            } else {
                const bodyHeaders = bodyColumns.map((c) => c.header);
                if (bodyHeaders.length > 0 && parsedRows.length > 0) {
                    const tableMd = buildMarkdownTable_ACU(bodyHeaders, parsedRows.map((r) => r.mainCells));
                    globalReadableParts.push(`# ${tableName}\n\n${tableMd}`);
                }
            }
            for (const r of parsedRows) {
                includedRowKeys.add(r.rowKey);
            }
            continue;
        }

        // 0.5 旧版 总体大纲：保留 <剧情大纲编码索引> 包裹并按 fixedEntryPlacement 排序
        if (isLegacyOutline) {
            if (mainEntryDisabled) continue;
            if (sqlInjectionTemplate) {
                positionedSections.push({
                    content: sqlInjectionTemplate,
                    placement: entryPlacement,
                    sheetIndex,
                    subOrder: 1,
                });
            } else {
                const bodyHeaders = bodyColumns.map((c) => c.header);
                if (bodyHeaders.length > 0 && parsedRows.length > 0) {
                    const tableMd = buildMarkdownTable_ACU(bodyHeaders, parsedRows.map((r) => r.mainCells));
                    positionedSections.push({
                        content: `<剧情大纲编码索引>\n\n# ${tableName}\n\n${tableMd}\n\n</剧情大纲编码索引>`,
                        placement: entryPlacement,
                        sheetIndex,
                        subOrder: 1,
                    });
                }
            }
            for (const r of parsedRows) {
                includedRowKeys.add(r.rowKey);
            }
            continue;
        }

        // 0.6 旧版 重要人物表：全量姓名索引走 fixedIndexPlacement，活跃窗口内人物详情走 fixedEntryPlacement
        if (isLegacyImportantPersons) {
            const nameCol = visibleColumns.find((c) => c.header === '姓名') ?? visibleColumns.find((c) => c.header === '角色名');
            if (nameCol && parsedRows.length > 0) {
                const personNames = parsedRows
                    .map((r) => String(r.rawRow[nameCol.sourceIndex] ?? '').trim())
                    .filter(Boolean);
                if (personNames.length > 0) {
                    const idxTableMd = buildMarkdownTable_ACU([nameCol.header], personNames.map((n) => [n]));
                    positionedSections.push({
                        content: `# 以下是之前剧情中登场过的角色\n\n${idxTableMd}`,
                        placement: extraIndexPlacement,
                        sheetIndex,
                        subOrder: 0,
                    });
                }
            }
            if (!mainEntryDisabled) {
                const mainHeaders = bodyColumns.map((c) => c.header);
                if (mainHeaders.length > 0) {
                    const seededRows = collectSeededSplitRows(plan);
                    if (seededRows.length > 0) {
                        const tableMd = buildMarkdownTable_ACU(mainHeaders, seededRows.map((r) => r.mainCells));
                        positionedSections.push({
                            content: `# ${tableName}\n\n${tableMd}`,
                            placement: entryPlacement,
                            sheetIndex,
                            subOrder: 1,
                        });
                    }
                }
            }
            continue;
        }

        // 1. 附加索引表：整表全量进入锁存快照（如 重要人物表-索引、纪要索引），按 extraIndexPlacement 排序
        if (extraIndexSpec && extraIndexSpec.indexCols.length > 0 && extraIndexSpec.indexRows.length > 0) {
            const idxTableMd = buildMarkdownTable_ACU(extraIndexSpec.indexCols, extraIndexSpec.indexRows);
            const idxSection = applyExtraIndexTemplate_ACU(
                config.extraIndexInjectionTemplate,
                idxTableMd,
                extraIndexSpec.entryName,
            );
            if (idxSection) {
                positionedSections.push({
                    content: idxSection,
                    placement: extraIndexPlacement,
                    sheetIndex,
                    subOrder: 0,
                });
            }
        }

        if (mainEntryDisabled) continue;

        if (sqlInjectionTemplate) {
            positionedSections.push({
                content: sqlInjectionTemplate,
                placement: entryPlacement,
                sheetIndex,
                subOrder: 1,
            });
            continue;
        }

        const mainHeaders = extraIndexSpec ? extraIndexSpec.mainCols : bodyColumns.map((c) => c.header);
        if (mainHeaders.length === 0) continue;

        if (!isSplitKeyword) {
            // 自定义整表导出（如自定义常驻表）
            const rows = parsedRows.map((r) => r.mainCells);
            const tableMd = buildMarkdownTable_ACU(mainHeaders, rows);
            const section = applyTemplateWithFallback_ACU(config.injectionTemplate, tableMd, tableName);
            if (section) {
                positionedSections.push({
                    content: section,
                    placement: entryPlacement,
                    sheetIndex,
                    subOrder: 1,
                });
            }
            for (const r of parsedRows) {
                includedRowKeys.add(r.rowKey);
            }
            continue;
        }

        // 按行拆分 + 关键词表（重要角色表、纪要表、组织势力表、旧版总结表等）：
        // 压缩保留 M 轮内已提及/在场的行进入锁存快照；其余行留给后续轮次纯新增召回
        const seededRows = collectSeededSplitRows(plan);
        if (seededRows.length > 0) {
            const tableMd = buildMarkdownTable_ACU(mainHeaders, seededRows.map((r) => r.mainCells));
            const section = isLegacySummary
                ? `${LEGACY_MEMORY_WRAPPER_START_ACU}\n\n# ${tableName}\n\n${tableMd}\n\n${LEGACY_MEMORY_WRAPPER_END_ACU}`
                : applyTemplateWithFallback_ACU(config.injectionTemplate, tableMd, tableName);
            if (section) {
                positionedSections.push({
                    content: section,
                    placement: entryPlacement,
                    sheetIndex,
                    subOrder: 1,
                });
            }
        }
    }

    if (globalReadableParts.length > 0) {
        const globalCfg = resolveGlobalInjectionConfig_ACU(projected);
        const wrappedReadable = applyGlobalWrapperTemplate_ACU(
            globalCfg.wrapperTemplate,
            globalReadableParts.join('\n\n'),
        );
        if (wrappedReadable) {
            positionedSections.push({
                content: wrappedReadable,
                placement: resolveGlobalReadablePlacement_ACU(projected),
                sheetIndex: firstReadableSheetIndex >= 0 ? firstReadableSheetIndex : 0,
                subOrder: 0,
            });
        }
    }

    positionedSections.sort(comparePositionedSections_ACU);

    return {
        snapshotText: positionedSections.map((s) => s.content).join('\n\n').trim(),
        includedRowKeys: [...includedRowKeys],
        recallableRowKeys: [...recallableRowKeys].filter((key) => !includedRowKeys.has(key)),
    };
}

export async function refreshTableSnapshotEpoch_ACU(options?: {
    mergedData?: Record<string, any> | null;
    chatInput?: any[];
    chatKey?: string;
    isolationKey?: string;
    anchorPromptStartIndex?: number;
    completedEndIndex?: number;
    extraScanText?: string;
    vectorIndexCodes?: Iterable<string>;
    vectorRowKeys?: Iterable<string>;
}): Promise<TableSnapshotEpochState_ACU> {
    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const rawIsolationKey = getRawIsolationKey_ACU(options?.isolationKey);
    const isolationKey = normalizeSummaryVectorIsolationKey_ACU(rawIsolationKey);
    const anchorPromptStartIndex = options?.anchorPromptStartIndex !== undefined
        ? Math.max(0, Math.floor(Number(options.anchorPromptStartIndex) || 0))
        : getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);
    const mergedData = options?.mergedData !== undefined ? options.mergedData : currentJsonTableData_ACU;

    const resolvedSource = await resolvePreWindowSnapshotSourceData_ACU({
        chat,
        anchorPromptStartIndex,
        chatKey,
        rawIsolationKey,
        normalizedIsolationKey: isolationKey,
        fallbackMergedData: mergedData,
    });

    const built = buildTableEpochSnapshot_ACU(resolvedSource.data, chat, anchorPromptStartIndex, {
        completedEndIndex: options?.completedEndIndex,
        extraScanText: options?.extraScanText,
        vectorIndexCodes: options?.vectorIndexCodes,
        vectorRowKeys: options?.vectorRowKeys,
    });
    const state: TableSnapshotEpochState_ACU = {
        version: TABLE_SNAPSHOT_STATE_VERSION_ACU,
        chatKey,
        isolationKey,
        anchorPromptStartIndex,
        snapshotText: built.snapshotText,
        includedRowKeys: built.includedRowKeys,
        recallableRowKeys: built.recallableRowKeys,
        floorRecalls: {},
        createdAt: Date.now(),
    };
    await persistEpochState_ACU(state);
    logDebug_ACU(
        `[表格快照缓存] 已刷新 Epoch 锁存快照: anchor=${anchorPromptStartIndex}, source=${resolvedSource.source}, seededRows=${state.includedRowKeys.length}, recallableRows=${state.recallableRowKeys.length}, chars=${state.snapshotText.length}`,
    );
    return state;
}

function buildMessageStamp_ACU(_msg: any, text: string): string {
    const normalized = String(text || '').trim();
    return `${normalized.length}::${normalized.slice(0, 128)}::${normalized.slice(-64)}`;
}

export async function collectIncrementalRecallBeforeGeneration_ACU(options?: {
    type?: any;
    params?: any;
    dryRun?: any;
    hasUserGenerationTrigger?: boolean;
    userInput?: string;
    chatInput?: any[];
    mergedData?: Record<string, any> | null;
    chatKey?: string;
    isolationKey?: string;
}): Promise<{ applied: boolean; skipped?: boolean; reason?: string; floorIndex?: number; addedRowCount: number; snapshotLatched?: boolean }> {
    if (!isTableSnapshotCacheModeActive_ACU()) {
        return { applied: false, skipped: true, reason: 'mode_disabled', addedRowCount: 0 };
    }
    if (options?.dryRun || options?.params?.dryRun === true || options?.params?.dry_run === true) {
        return { applied: false, skipped: true, reason: 'dry_run', addedRowCount: 0 };
    }
    if (options?.params?._acu_plot_aborted === true) {
        return { applied: false, skipped: true, reason: 'plot_aborted', addedRowCount: 0 };
    }
    if (isQuietLikeGeneration_ACU(options?.type, options?.params) || options?.params?.automatic_trigger) {
        return { applied: false, skipped: true, reason: 'quiet_or_auto', addedRowCount: 0 };
    }
    if (
        options?.hasUserGenerationTrigger === false
        && options?.type !== 'regenerate'
        && options?.type !== 'swipe'
        && options?.type !== 'continue'
    ) {
        return { applied: false, skipped: true, reason: 'no_user_trigger', addedRowCount: 0 };
    }

    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const rawIsolationKey = getRawIsolationKey_ACU(options?.isolationKey);
    const isolationKey = normalizeSummaryVectorIsolationKey_ACU(rawIsolationKey);
    const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);
    const mergedData = options?.mergedData !== undefined ? options.mergedData : currentJsonTableData_ACU;

    let epochState = loadEpochStateFromMetadata_ACU(chatKey, isolationKey);
    const isNewEpoch = !epochState || epochState.anchorPromptStartIndex !== currentAnchor;

    const isRegenerate = options?.type === 'regenerate';
    if (options?.type === 'swipe') {
        if (isNewEpoch) {
            const swipeEnd = chat.length > 0 && !chat[chat.length - 1]?.is_user ? chat.length - 2 : chat.length - 1;
            await refreshTableSnapshotEpoch_ACU({
                mergedData,
                chatInput: chat,
                chatKey,
                isolationKey: rawIsolationKey,
                anchorPromptStartIndex: currentAnchor,
                completedEndIndex: swipeEnd,
            });
            return { applied: false, skipped: true, reason: 'reroll_preserve', addedRowCount: 0, snapshotLatched: true };
        }
        return { applied: false, skipped: true, reason: 'reroll_preserve', addedRowCount: 0 };
    }

    let targetFloorIndex = chat.length;
    let targetMsg: any = null;
    let userInputText = '';

    if (isRegenerate) {
        let lastUserIdx = -1;
        for (let i = chat.length - 1; i >= currentAnchor; i -= 1) {
            const msg = chat[i];
            if (msg && msg.is_user === true && msg.is_system !== true) {
                lastUserIdx = i;
                break;
            }
        }
        if (lastUserIdx < 0) {
            if (isNewEpoch) {
                const regenEnd = chat.length > 0 && !chat[chat.length - 1]?.is_user ? chat.length - 2 : chat.length - 1;
                await refreshTableSnapshotEpoch_ACU({
                    mergedData,
                    chatInput: chat,
                    chatKey,
                    isolationKey: rawIsolationKey,
                    anchorPromptStartIndex: currentAnchor,
                    completedEndIndex: regenEnd,
                });
                return { applied: false, skipped: true, reason: 'reroll_preserve', addedRowCount: 0, snapshotLatched: true };
            }
            return { applied: false, skipped: true, reason: 'reroll_preserve', addedRowCount: 0 };
        }
        targetFloorIndex = lastUserIdx;
        targetMsg = chat[lastUserIdx];
        userInputText = String(targetMsg.mes || '');
    } else {
        const lastMsg = chat.length > 0 ? chat[chat.length - 1] : null;
        const hasTrailingUserMsg = Boolean(lastMsg && lastMsg.is_user === true);
        targetFloorIndex = hasTrailingUserMsg ? chat.length - 1 : chat.length;
        targetMsg = hasTrailingUserMsg ? lastMsg : null;
        userInputText = hasTrailingUserMsg
            ? String(lastMsg.mes || options?.userInput || '')
            : String(options?.userInput || options?.params?.prompt || '');
    }

    // 新 Epoch 首次组装请求时，把保留窗口历史 + 首轮用户输入 + 首轮向量召回结果一次性纳入锁存快照，
    // 避免首轮召回（例如压缩后因排除数变小而新命中的纪要）落入本轮增量召回。
    if (isNewEpoch) {
        const vectorRecallSnapshot = isRegenerate ? null : getLatestSummaryVectorRecallSnapshot_ACU(chatKey, isolationKey);
        await refreshTableSnapshotEpoch_ACU({
            mergedData,
            chatInput: chat,
            chatKey,
            isolationKey: rawIsolationKey,
            anchorPromptStartIndex: currentAnchor,
            completedEndIndex: targetFloorIndex - 1,
            extraScanText: userInputText,
            vectorIndexCodes: vectorRecallSnapshot?.indexCodes,
            vectorRowKeys: vectorRecallSnapshot?.rowKeys,
        });
        return {
            applied: false,
            reason: 'epoch_snapshot_latched',
            floorIndex: targetFloorIndex,
            addedRowCount: 0,
            snapshotLatched: true,
        };
    }

    if (!epochState) {
        return { applied: false, reason: 'no_epoch_state', floorIndex: targetFloorIndex, addedRowCount: 0 };
    }

    const messageStamp = buildMessageStamp_ACU(targetMsg, userInputText);

    // 清理被窗口截断或删楼淘汰的召回记录
    let prunedChanged = false;
    const nextFloorRecalls: Record<string, TableSnapshotFloorRecall_ACU> = {};
    for (const [key, entry] of Object.entries(epochState.floorRecalls)) {
        const idx = Number(entry?.floorIndex);
        if (Number.isInteger(idx) && idx >= currentAnchor && idx <= targetFloorIndex) {
            nextFloorRecalls[key] = entry;
        } else {
            prunedChanged = true;
        }
    }

    const existingForFloor = nextFloorRecalls[String(targetFloorIndex)];
    if (existingForFloor && existingForFloor.messageStamp === messageStamp) {
        if (prunedChanged) {
            epochState = { ...epochState, floorRecalls: nextFloorRecalls };
            await persistEpochState_ACU(epochState);
        }
        return {
            applied: false,
            skipped: true,
            reason: isRegenerate ? 'reroll_preserve' : 'floor_already_collected',
            floorIndex: targetFloorIndex,
            addedRowCount: 0,
        };
    }
    if (existingForFloor) {
        delete nextFloorRecalls[String(targetFloorIndex)];
        prunedChanged = true;
    }

    // 收集本 Epoch 内（锁存快照 + 本楼层之前仍活跃楼层）已包含的所有 rowKeys
    const alreadyIncludedKeys = new Set<string>(epochState.includedRowKeys);
    for (const entry of Object.values(nextFloorRecalls)) {
        if (entry.floorIndex < targetFloorIndex) {
            for (const rk of entry.rowKeys || []) {
                alreadyIncludedKeys.add(rk);
            }
        }
    }

    // 构造本轮扫描文本：按表配置的 keywordScanScope 选择扫描范围
    // - raw: 本轮用户输入 + 上一条 AI 原始回复（含思考与标签）
    // - filtered: 本轮用户输入（原样保留推进指令）+ 经剧情推进标签筛选过滤后的上一条 AI 正文
    // - user_only: 仅本轮用户输入 / 推进指令（不扫 AI 回复）
    const prevIdx = targetFloorIndex - 1;
    const prevAiText = (prevIdx >= currentAnchor && prevIdx < chat.length && chat[prevIdx] && !chat[prevIdx].is_user && chat[prevIdx].is_system !== true)
        ? String(chat[prevIdx].mes || '')
        : '';
    const filteredPrevAiText = prevAiText
        ? applyPlotPresetContextTagFilters_ACU(prevAiText, settings_ACU?.plotSettings)
        : '';
    const turnScanByScope: Record<KeywordScanScope_ACU, string> = {
        raw: [userInputText, prevAiText].filter((s) => s.trim()).join('\n').toLowerCase(),
        filtered: [userInputText, filteredPrevAiText].filter((s) => s.trim()).join('\n').toLowerCase(),
        user_only: userInputText.trim().toLowerCase(),
    };

    const vectorRecallSnapshot = isRegenerate ? null : getLatestSummaryVectorRecallSnapshot_ACU(chatKey, isolationKey);
    const vectorIndexCodes = new Set((vectorRecallSnapshot?.indexCodes || []).map((c) => c.trim()).filter(Boolean));
    const vectorRowKeys = new Set((vectorRecallSnapshot?.rowKeys || []).map((k) => k.trim()).filter(Boolean));

    // 仅允许召回“锁存时刻已存在但未进入前缀快照”的拆分表旧条目；
    // 锁存后新写入的角色/势力/纪要，其原文仍在当前活跃窗口内，无需在当前 Epoch 重复插入增量召回。
    const recallableRowKeySet = new Set<string>(epochState.recallableRowKeys || []);

    const projected = getProjectedData_ACU(mergedData);
    const addedPositionedSections: PositionedSnapshotSection_ACU[] = [];
    const addedRowKeys: string[] = [];

    if (projected && recallableRowKeySet.size > 0) {
        const sheetKeys = getSortedSheetKeys_ACU(projected);
        for (let sheetIndex = 0; sheetIndex < sheetKeys.length; sheetIndex += 1) {
            const sheetKey = sheetKeys[sheetIndex];
            const plan = prepareSheetPlan_ACU(sheetKey, projected[sheetKey]);
            if (!plan || !plan.isSplitKeyword || plan.mainEntryDisabled) continue;

            const mainHeaders = plan.extraIndexSpec ? plan.extraIndexSpec.mainCols : plan.bodyColumns.map((c) => c.header);
            if (mainHeaders.length === 0) continue;

            const isSummaryOrChronicle = plan.tableName === '纪要表' || plan.tableName === '总结表';
            const scanScope = normalizeKeywordScanScope_ACU(plan.config.keywordScanScope, plan.tableName, plan.config);
            const turnScanLower = turnScanByScope[scanScope];
            const newlyRecalled: ParsedSplitRow_ACU[] = [];

            for (const r of plan.parsedRows) {
                if (alreadyIncludedKeys.has(r.rowKey) || !recallableRowKeySet.has(r.rowKey)) continue;

                const keywordHit = turnScanLower.length > 0
                    && r.keywords.some((kw) => kw.length > 0 && turnScanLower.includes(kw.toLowerCase()));
                const vectorHit = isSummaryOrChronicle && (
                    (r.indexCode && vectorIndexCodes.has(r.indexCode))
                    || vectorRowKeys.has(r.rowKey)
                    || (String(r.rawRow[0] ?? '').trim() !== '' && vectorRowKeys.has(String(r.rawRow[0]).trim()))
                );

                if (keywordHit || vectorHit) {
                    newlyRecalled.push(r);
                    alreadyIncludedKeys.add(r.rowKey);
                    addedRowKeys.push(r.rowKey);
                }
            }

            if (newlyRecalled.length > 0) {
                const tableMd = buildMarkdownTable_ACU(mainHeaders, newlyRecalled.map((r) => r.mainCells));
                const section = plan.isLegacySummary
                    ? `${LEGACY_MEMORY_WRAPPER_START_ACU}\n\n# ${plan.tableName}\n\n${tableMd}\n\n${LEGACY_MEMORY_WRAPPER_END_ACU}`
                    : applyTemplateWithFallback_ACU(plan.config.injectionTemplate, tableMd, plan.tableName);
                if (section) {
                    addedPositionedSections.push({
                        content: section,
                        placement: plan.entryPlacement,
                        sheetIndex,
                        subOrder: 1,
                    });
                }
            }
        }
    }

    if (addedPositionedSections.length > 0) {
        addedPositionedSections.sort(comparePositionedSections_ACU);
        nextFloorRecalls[String(targetFloorIndex)] = {
            floorIndex: targetFloorIndex,
            messageStamp,
            rowKeys: addedRowKeys,
            renderedText: addedPositionedSections.map((s) => s.content).join('\n\n').trim(),
            createdAt: Date.now(),
        };
        epochState = { ...epochState, floorRecalls: nextFloorRecalls };
        await persistEpochState_ACU(epochState);
        logDebug_ACU(
            `[表格快照缓存] 第 ${targetFloorIndex} 层新增增量召回 ${addedRowKeys.length} 条 (${addedPositionedSections.length} 张表)`,
        );
        return {
            applied: true,
            floorIndex: targetFloorIndex,
            addedRowCount: addedRowKeys.length,
        };
    }

    if (prunedChanged) {
        epochState = { ...epochState, floorRecalls: nextFloorRecalls };
        await persistEpochState_ACU(epochState);
    }

    return {
        applied: false,
        reason: 'no_new_recalls',
        floorIndex: targetFloorIndex,
        addedRowCount: 0,
    };
}

export async function pruneTableSnapshotRecallsForChat_ACU(options?: {
    chatInput?: any[];
    chatKey?: string;
    isolationKey?: string;
}): Promise<number> {
    if (!isTableSnapshotCacheModeActive_ACU()) return 0;
    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const rawIsolationKey = getRawIsolationKey_ACU(options?.isolationKey);
    const isolationKey = normalizeSummaryVectorIsolationKey_ACU(rawIsolationKey);
    const epochState = loadEpochStateFromMetadata_ACU(chatKey, isolationKey);
    if (!epochState) return 0;

    const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);
    if (epochState.anchorPromptStartIndex !== currentAnchor) {
        await invalidateTableSnapshotEpoch_ACU({
            chatKey,
            isolationKey: rawIsolationKey,
        });
        return Object.keys(epochState.floorRecalls).length;
    }

    let removedCount = 0;
    const nextFloorRecalls: Record<string, TableSnapshotFloorRecall_ACU> = {};
    for (const [key, entry] of Object.entries(epochState.floorRecalls)) {
        const idx = Number(entry?.floorIndex);
        const msg = Number.isInteger(idx) && idx >= currentAnchor && idx < chat.length ? chat[idx] : null;
        if (!msg || !msg.is_user) {
            removedCount += 1;
            continue;
        }
        const stamp = buildMessageStamp_ACU(msg, String(msg.mes || ''));
        if (entry.messageStamp && entry.messageStamp !== stamp) {
            removedCount += 1;
            continue;
        }
        nextFloorRecalls[key] = entry;
    }

    if (removedCount > 0) {
        await persistEpochState_ACU({ ...epochState, floorRecalls: nextFloorRecalls });
        logDebug_ACU(`[表格快照缓存] 已随删楼/重滑清理 ${removedCount} 条失效楼层召回记录`);
    }
    return removedCount;
}

function readSendingMessageText_ACU(msg: any): string {
    if (!msg) return '';
    if (typeof msg.content === 'string') return msg.content;
    if (Array.isArray(msg.content)) {
        return msg.content
            .map((part: any) => (typeof part === 'string' ? part : part?.type === 'text' ? String(part.text || '') : ''))
            .join('');
    }
    return '';
}

function replaceSnapshotAnchorInMessage_ACU(msg: any, snapshotText: string): boolean {
    if (!msg) return false;
    if (typeof msg.content === 'string') {
        if (!TABLE_SNAPSHOT_ANCHOR_RE_ACU.test(msg.content)) return false;
        msg.content = msg.content.replace(TABLE_SNAPSHOT_ANCHOR_RE_ACU, snapshotText);
        return true;
    }
    if (Array.isArray(msg.content)) {
        let replaced = false;
        for (let i = 0; i < msg.content.length; i += 1) {
            const part = msg.content[i];
            if (typeof part === 'string' && TABLE_SNAPSHOT_ANCHOR_RE_ACU.test(part)) {
                msg.content[i] = part.replace(TABLE_SNAPSHOT_ANCHOR_RE_ACU, snapshotText);
                replaced = true;
                break;
            }
            if (part && part.type === 'text' && typeof part.text === 'string' && TABLE_SNAPSHOT_ANCHOR_RE_ACU.test(part.text)) {
                part.text = part.text.replace(TABLE_SNAPSHOT_ANCHOR_RE_ACU, snapshotText);
                replaced = true;
                break;
            }
        }
        return replaced;
    }
    return false;
}

function isFloorMatchStrong_ACU(promptMsgText: string, floorText: string): boolean {
    const pNorm = promptMsgText.trim();
    const fNorm = floorText.trim();
    if (!pNorm || !fNorm) return pNorm === fNorm;
    if (pNorm === fNorm) return true;
    if (fNorm.length >= 2 && pNorm.includes(fNorm)) return true;
    if (pNorm.length >= 2 && fNorm.includes(pNorm)) return true;
    return false;
}

export function applyTableSnapshotToPromptMessages_ACU(
    eventData: { chat?: any[]; dryRun?: boolean; _acu_snapshot_applied?: boolean } | null | undefined,
    options?: {
        chatInput?: any[];
        mergedData?: Record<string, any> | null;
        chatKey?: string;
        isolationKey?: string;
    },
): { applied: boolean; reason: string; insertedRecalls: number; snapshotMode: 'anchor' | 'fallback_insert' | 'none' } {
    const isArmed = Boolean(activePromptPass_ACU);
    const isDryRun = eventData?.dryRun === true || activePromptPass_ACU?.dryRun === true;
    if (!isDryRun) {
        disarmTableSnapshotPromptPass_ACU('prompt_ready');
    }

    const tableModeActive = isTableSnapshotCacheModeActive_ACU();
    const extWbModeActive = isExternalWorldbookCacheActive_ACU();
    if (!tableModeActive && !extWbModeActive) {
        return { applied: false, reason: 'mode_disabled', insertedRecalls: 0, snapshotMode: 'none' };
    }
    if (!isArmed && !isDryRun) {
        return { applied: false, reason: 'not_armed', insertedRecalls: 0, snapshotMode: 'none' };
    }
    if (!eventData || !Array.isArray(eventData.chat)) {
        return { applied: false, reason: 'invalid_event_data', insertedRecalls: 0, snapshotMode: 'none' };
    }
    if (eventData._acu_snapshot_applied) {
        return { applied: false, reason: 'already_applied', insertedRecalls: 0, snapshotMode: 'none' };
    }

    const promptMessages = eventData.chat;
    if (promptMessages.some((m) => ACU_RECALL_MARKER_RE_ACU.test(readSendingMessageText_ACU(m)))) {
        eventData._acu_snapshot_applied = true;
        return { applied: false, reason: 'markers_already_present', insertedRecalls: 0, snapshotMode: 'none' };
    }

    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const rawIsolationKey = getRawIsolationKey_ACU(options?.isolationKey);
    const isolationKey = normalizeSummaryVectorIsolationKey_ACU(rawIsolationKey);
    const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(chat, chatKey);

    let epochState: TableSnapshotEpochState_ACU | null = null;
    if (tableModeActive) {
        epochState = loadEpochStateFromMetadata_ACU(chatKey, isolationKey);
        if (!epochState || epochState.anchorPromptStartIndex !== currentAnchor) {
            const mergedData = options?.mergedData !== undefined ? options.mergedData : currentJsonTableData_ACU;
            const previewSourceData = resolvePreWindowSnapshotSourceDataSync_ACU({
                chat,
                anchorPromptStartIndex: currentAnchor,
                chatKey,
                rawIsolationKey,
                normalizedIsolationKey: isolationKey,
                fallbackMergedData: mergedData,
            });
            const built = buildTableEpochSnapshot_ACU(previewSourceData, chat, currentAnchor);
            // 仅用于本次 Prompt 渲染/提示词查看器预览，绝不写入 epochStateByScope_ACU 或 chatMetadata，
            // 避免提示词查看器（即便未传 dryRun=true）提前消耗新 Epoch 首轮真实发送的锁存机会。
            epochState = {
                version: TABLE_SNAPSHOT_STATE_VERSION_ACU,
                chatKey,
                isolationKey,
                anchorPromptStartIndex: currentAnchor,
                snapshotText: built.snapshotText,
                includedRowKeys: built.includedRowKeys,
                recallableRowKeys: built.recallableRowKeys,
                floorRecalls: {},
                createdAt: Date.now(),
            };
        }
    }

    const extFloorRecalls = extWbModeActive
        ? getExternalWorldbookFloorRecallsForPrompt_ACU({ chatKey, anchorPromptStartIndex: currentAnchor })
        : {};

    // 找到 dynamic_context_start 的起始边界：所有活跃对话楼层和召回消息都严格位于它之前
    let dynamicTailStartIdx = promptMessages.length;
    for (let i = 0; i < promptMessages.length; i += 1) {
        if (DYNAMIC_CONTEXT_START_RE_ACU.test(readSendingMessageText_ACU(promptMessages[i]))) {
            dynamicTailStartIdx = i;
            break;
        }
    }

    // 收集当前活跃窗口内的真实楼层（在 promptMask 解除后读取）
    const activeFloors: Array<{ floorIndex: number; role: 'user' | 'assistant'; rawText: string }> = [];
    for (let idx = currentAnchor; idx < chat.length; idx += 1) {
        const msg = chat[idx];
        if (!msg || msg.is_system === true || msg._qrf_from_planning || msg?.extra?.type === 'narrator') {
            continue;
        }
        activeFloors.push({
            floorIndex: idx,
            role: msg.is_user === true ? 'user' : 'assistant',
            rawText: String(msg.mes || ''),
        });
    }

    // 从后往前将 activeFloors 映射到 promptMessages[0 .. dynamicTailStartIdx - 1]
    const floorToPromptIndex = new Map<number, number>();
    let scanCursor = dynamicTailStartIdx - 1;
    let firstActivePromptIndex = -1;

    for (let k = activeFloors.length - 1; k >= 0 && scanCursor >= 0; k -= 1) {
        const floor = activeFloors[k];
        let matchedIdx = -1;

        for (let p = scanCursor; p >= 0; p -= 1) {
            const pMsg = promptMessages[p];
            if (!pMsg || pMsg.role !== floor.role) continue;
            if (isFloorMatchStrong_ACU(readSendingMessageText_ACU(pMsg), floor.rawText)) {
                matchedIdx = p;
                break;
            }
        }

        if (matchedIdx < 0) {
            for (let p = scanCursor; p >= 0; p -= 1) {
                const pMsg = promptMessages[p];
                if (pMsg && pMsg.role === floor.role) {
                    matchedIdx = p;
                    break;
                }
            }
        }

        if (matchedIdx >= 0) {
            floorToPromptIndex.set(floor.floorIndex, matchedIdx);
            firstActivePromptIndex = matchedIdx;
            scanCursor = matchedIdx - 1;
        }
    }

    // Strategy 2 兜底：若发送时 SillyTavern.chat 尚未推入末尾用户消息，但增量召回已记录在 chat.length 上
    const pendingFloorKey = String(chat.length);
    const pendingRecall = epochState?.floorRecalls?.[pendingFloorKey] || extFloorRecalls[pendingFloorKey];
    if (pendingRecall && !floorToPromptIndex.has(chat.length)) {
        let searchStart = 0;
        for (const f of activeFloors) {
            const mapped = floorToPromptIndex.get(f.floorIndex);
            if (mapped !== undefined && mapped + 1 > searchStart) {
                searchStart = mapped + 1;
            }
        }
        for (let p = dynamicTailStartIdx - 1; p >= searchStart; p -= 1) {
            if (promptMessages[p]?.role === 'user') {
                floorToPromptIndex.set(chat.length, p);
                if (firstActivePromptIndex < 0) firstActivePromptIndex = p;
                break;
            }
        }
    }

    // Step A: 从大到小把每层的独立 user 增量召回（数据库表格 + 外部世界书合并）插在对应用户消息前（严格在 dynamic_context_start 之前）
    const recallFloorKeys = new Set<string>([
        ...Object.keys(epochState?.floorRecalls || {}),
        ...Object.keys(extFloorRecalls || {}),
    ]);
    const recallInsertions: Array<{ insertAt: number; content: string }> = [];
    for (const floorKeyStr of recallFloorKeys) {
        const tableRecallText = String(epochState?.floorRecalls?.[floorKeyStr]?.renderedText || '').trim();
        const extRecallText = String(extFloorRecalls?.[floorKeyStr]?.renderedText || '').trim();
        const combinedText = [tableRecallText, extRecallText].filter(Boolean).join('\n\n').trim();
        if (!combinedText) continue;
        const floorIndex = Number(floorKeyStr);
        const promptIdx = floorToPromptIndex.get(floorIndex);
        if (promptIdx === undefined) continue;
        const insertAt = Math.min(dynamicTailStartIdx, promptIdx);
        recallInsertions.push({
            insertAt,
            content: `${ACU_RECALL_START_TAG_ACU}\n${combinedText}\n${ACU_RECALL_END_TAG_ACU}`,
        });
    }
    recallInsertions.sort((a, b) => b.insertAt - a.insertAt);
    for (const ins of recallInsertions) {
        promptMessages.splice(ins.insertAt, 0, { role: 'user', content: ins.content });
        if (firstActivePromptIndex >= 0 && ins.insertAt < firstActivePromptIndex) {
            firstActivePromptIndex += 1;
        }
    }

    // Step B: 注入 Epoch 锁存快照（仅当表格锁存快照模式开启时执行）
    const snapshotText = tableModeActive ? (epochState?.snapshotText || '') : '';
    let snapshotMode: 'anchor' | 'fallback_insert' | 'none' = 'none';
    if (tableModeActive) {
        let anchorReplaced = false;
        for (const msg of promptMessages) {
            if (replaceSnapshotAnchorInMessage_ACU(msg, snapshotText)) {
                anchorReplaced = true;
                snapshotMode = 'anchor';
                break;
            }
        }

        if (!anchorReplaced && snapshotText.trim()) {
            let fallbackIdx = firstActivePromptIndex;
            if (fallbackIdx < 0) {
                fallbackIdx = promptMessages.findIndex((m) => m && (m.role === 'user' || m.role === 'assistant'));
            }
            if (fallbackIdx < 0) {
                fallbackIdx = 0;
            }
            promptMessages.splice(fallbackIdx, 0, { role: 'user', content: snapshotText });
            snapshotMode = 'fallback_insert';
        }
    }

    eventData._acu_snapshot_applied = true;
    logDebug_ACU(
        `[表格快照缓存] 已完成 Prompt 注入: mode=${snapshotMode}, recalls=${recallInsertions.length}, snapshotChars=${snapshotText.length}`,
    );

    return {
        applied: true,
        reason: 'injected',
        insertedRecalls: recallInsertions.length,
        snapshotMode,
    };
}

export function getTableSnapshotCacheStats_ACU(options?: {
    chatKey?: string;
    isolationKey?: string;
}): TableSnapshotCacheStats_ACU {
    const config = getCurrentVectorMemoryConfig_ACU() as any;
    const active = isTableSnapshotCacheModeActive_ACU(config);
    const chatKey = getResolvedChatKey_ACU(options?.chatKey);
    const isolationKey = getResolvedIsolationKey_ACU(options?.isolationKey);
    const currentAnchor = getDynamicContextWindowPromptStartIndex_ACU(undefined, chatKey);
    const epochState = loadEpochStateFromMetadata_ACU(chatKey, isolationKey);
    if (!epochState || epochState.anchorPromptStartIndex !== currentAnchor) {
        return {
            active,
            initialized: false,
            anchorPromptStartIndex: currentAnchor,
            snapshotIncludedRowCount: 0,
            floorRecallCount: 0,
            snapshotCharLength: 0,
        };
    }
    return {
        active,
        initialized: true,
        anchorPromptStartIndex: epochState.anchorPromptStartIndex,
        snapshotIncludedRowCount: epochState.includedRowKeys.length,
        floorRecallCount: Object.keys(epochState.floorRecalls).length,
        snapshotCharLength: epochState.snapshotText.length,
    };
}
