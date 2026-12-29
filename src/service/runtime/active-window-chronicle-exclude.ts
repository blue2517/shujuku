import { readIsolatedTagData_ACU } from '../../data/repositories/chat-message-data-repo';
import { logDebug_ACU, logWarn_ACU } from '../../shared/utils';
import { getChatArray_ACU } from '../chat/chat-service';
import { loadTableStateFromFramesV2_ACU } from '../table/storage-frame-v2-replay';
import { isV2TagData_ACU } from '../table/storage-strategy-resolver';
import { getActiveContextWindowStats_ACU } from './dynamic-context-window';
import { extractAllAmCodesFromSummaryTable_ACU } from './plot-runtime/plot-data-format';
import {
    currentJsonTableData_ACU,
    getCurrentIsolationKey_ACU,
    settings_ACU,
} from './state-manager';

export type ActiveWindowChronicleExcludeSource_ACU =
    | 'disabled'
    | 'anchor_zero'
    | 'v2_pre_window'
    | 'fallback_non_v2';

export interface ActiveWindowChronicleExclusionResult_ACU {
    /** 是否按活跃窗口边界成功解析（为 false 时调用方应回退到手动排除规则） */
    active: boolean;
    windowStartIndex: number;
    activeAiRounds: number;
    totalCodeCount: number;
    preWindowCodeCount: number;
    /** 需要排除的活跃窗口内新增纪要编码（按纪要表原顺序） */
    excludedCodes: string[];
    source: ActiveWindowChronicleExcludeSource_ACU;
}

function getRawIsolationKeyForChronicleExclude_ACU(overrideKey?: string): string {
    if (typeof overrideKey === 'string') return overrideKey;
    try {
        if (typeof getCurrentIsolationKey_ACU === 'function') {
            return String(getCurrentIsolationKey_ACU() || '');
        }
    } catch {
        // ignore
    }
    try {
        return settings_ACU?.dataIsolationEnabled ? String(settings_ACU?.dataIsolationCode || '') : '';
    } catch {
        return '';
    }
}

function chatHasAnyV2FramesForChronicle_ACU(chat: any[], rawIsolationKey: string): boolean {
    if (!Array.isArray(chat) || chat.length === 0) return false;
    for (let i = chat.length - 1; i >= 0; i -= 1) {
        const msg = chat[i];
        if (!msg || msg.is_user) continue;
        const tag = readIsolatedTagData_ACU(msg, rawIsolationKey);
        if (tag && isV2TagData_ACU(tag)) return true;
    }
    return false;
}

function hasLaterNonInitFullCheckpointForChronicle_ACU(
    chat: any[],
    rawIsolationKey: string,
    fromMessageIndex: number,
): boolean {
    if (!Array.isArray(chat) || fromMessageIndex >= chat.length) return false;
    for (let i = Math.max(0, fromMessageIndex); i < chat.length; i += 1) {
        const msg = chat[i];
        if (!msg || msg.is_user) continue;
        const tag = readIsolatedTagData_ACU(msg, rawIsolationKey);
        if (!tag || !isV2TagData_ACU(tag)) continue;
        const cp = (tag as any).storageFrame?.checkpoint;
        if (cp && cp.kind === 'full' && cp.reason !== 'init' && cp.data && typeof cp.data === 'object') {
            return true;
        }
    }
    return false;
}

function extractInitCheckpointDataForChronicle_ACU(
    chat: any[],
    rawIsolationKey: string,
): Record<string, any> | null {
    if (!Array.isArray(chat) || chat.length === 0) return null;
    for (let i = 0; i < chat.length; i += 1) {
        const msg = chat[i];
        if (!msg || msg.is_user) continue;
        const tag = readIsolatedTagData_ACU(msg, rawIsolationKey);
        if (tag && isV2TagData_ACU(tag)) {
            const cp = (tag as any).storageFrame?.checkpoint;
            if (cp && cp.kind === 'full' && cp.reason === 'init' && cp.data && typeof cp.data === 'object') {
                return cp.data;
            }
        }
        break;
    }
    return null;
}

function normalizeCodeKey_ACU(code: string): string {
    return String(code ?? '').trim().toUpperCase();
}

/**
 * 解析「跟随活跃窗口排除」模式下，应当排除的活跃窗口内新增纪要编码列表。
 *
 * 规则：
 * - 以当前有效活跃窗口起始楼层 `windowStartIndex` 为界（兼容动态上下文窗口与手动隐藏楼层）：
 *   - `windowStartIndex <= 0`：整个聊天都在活跃窗口内，仅保留 `init` 模板基线中原有编码，其余纪要编码全部排除；
 *   - `windowStartIndex > 0`：通过 V2 帧只读回放 `0 .. windowStartIndex - 1` 取得窗口外已有编码，
 *     当前纪要表中不在窗口外集合里的编码即为「活跃窗口内新增纪要」，全部排除。
 * - 若当前聊天无 V2 帧历史（旧版 V1 或未初始化测试环境）或检测到窗口内存在非 init 的压缩迁移全量 checkpoint，
 *   返回 `active: false, source: 'fallback_non_v2'`，调用方回退至手动数值/表达式规则。
 */
export async function resolveActiveWindowExcludedChronicleCodes_ACU(options?: {
    configInput?: Record<string, any> | null;
    chatInput?: any[];
    allTablesJson?: Record<string, any> | null;
    isolationKey?: string;
    excludeTrailingUserMessage?: boolean;
}): Promise<ActiveWindowChronicleExclusionResult_ACU> {
    const enabled = options?.configInput?.recentExcludeFollowActiveWindow === true;
    const chat = Array.isArray(options?.chatInput) ? options!.chatInput : getChatArray_ACU();
    const stats = getActiveContextWindowStats_ACU(chat, {
        excludeTrailingUserMessage: options?.excludeTrailingUserMessage,
    });
    const windowStartIndex = stats.activeFloorIndices.length > 0
        ? stats.activeFloorIndices[0]
        : stats.promptStartIndex;
    const allTablesJson = options?.allTablesJson !== undefined
        ? options.allTablesJson
        : currentJsonTableData_ACU;
    const latestSummary = extractAllAmCodesFromSummaryTable_ACU(allTablesJson);
    const latestCodes = latestSummary.codes;

    if (!enabled) {
        return {
            active: false,
            windowStartIndex,
            activeAiRounds: stats.activeAiRounds,
            totalCodeCount: latestCodes.length,
            preWindowCodeCount: latestCodes.length,
            excludedCodes: [],
            source: 'disabled',
        };
    }

    const rawIsolationKey = getRawIsolationKeyForChronicleExclude_ACU(options?.isolationKey);
    if (!chatHasAnyV2FramesForChronicle_ACU(chat, rawIsolationKey)) {
        return {
            active: false,
            windowStartIndex,
            activeAiRounds: stats.activeAiRounds,
            totalCodeCount: latestCodes.length,
            preWindowCodeCount: latestCodes.length,
            excludedCodes: [],
            source: 'fallback_non_v2',
        };
    }

    if (latestCodes.length === 0) {
        return {
            active: true,
            windowStartIndex,
            activeAiRounds: stats.activeAiRounds,
            totalCodeCount: 0,
            preWindowCodeCount: 0,
            excludedCodes: [],
            source: windowStartIndex <= 0 ? 'anchor_zero' : 'v2_pre_window',
        };
    }

    if (windowStartIndex <= 0) {
        const initData = extractInitCheckpointDataForChronicle_ACU(chat, rawIsolationKey);
        const initCodeSet = new Set(
            initData
                ? extractAllAmCodesFromSummaryTable_ACU(initData).codes.map(normalizeCodeKey_ACU)
                : [],
        );
        const excludedCodes = latestCodes.filter((code) => !initCodeSet.has(normalizeCodeKey_ACU(code)));
        return {
            active: true,
            windowStartIndex: 0,
            activeAiRounds: stats.activeAiRounds,
            totalCodeCount: latestCodes.length,
            preWindowCodeCount: latestCodes.length - excludedCodes.length,
            excludedCodes,
            source: 'anchor_zero',
        };
    }

    try {
        const preWindowData = await loadTableStateFromFramesV2_ACU(chat, rawIsolationKey, {
            maxMessageIndex: windowStartIndex - 1,
            updateRuntimeState: false,
            allowTemporaryTemplateBaseline: false,
        });
        if (!preWindowData) {
            if (hasLaterNonInitFullCheckpointForChronicle_ACU(chat, rawIsolationKey, windowStartIndex)) {
                return {
                    active: false,
                    windowStartIndex,
                    activeAiRounds: stats.activeAiRounds,
                    totalCodeCount: latestCodes.length,
                    preWindowCodeCount: latestCodes.length,
                    excludedCodes: [],
                    source: 'fallback_non_v2',
                };
            }
            return {
                active: true,
                windowStartIndex,
                activeAiRounds: stats.activeAiRounds,
                totalCodeCount: latestCodes.length,
                preWindowCodeCount: 0,
                excludedCodes: [...latestCodes],
                source: 'v2_pre_window',
            };
        }

        const preWindowCodes = extractAllAmCodesFromSummaryTable_ACU(preWindowData).codes;
        const preWindowCodeSet = new Set(preWindowCodes.map(normalizeCodeKey_ACU));
        const excludedCodes = latestCodes.filter((code) => !preWindowCodeSet.has(normalizeCodeKey_ACU(code)));
        logDebug_ACU(
            `[跟随活跃窗口排除] windowStart=${windowStartIndex}, total=${latestCodes.length}, preWindow=${latestCodes.length - excludedCodes.length}, excluded=${excludedCodes.length} (${excludedCodes.join(', ')})`,
        );
        return {
            active: true,
            windowStartIndex,
            activeAiRounds: stats.activeAiRounds,
            totalCodeCount: latestCodes.length,
            preWindowCodeCount: latestCodes.length - excludedCodes.length,
            excludedCodes,
            source: 'v2_pre_window',
        };
    } catch (error) {
        logWarn_ACU('[跟随活跃窗口排除] 回放窗口外纪要基线失败，已回退手动规则:', error);
        return {
            active: false,
            windowStartIndex,
            activeAiRounds: stats.activeAiRounds,
            totalCodeCount: latestCodes.length,
            preWindowCodeCount: latestCodes.length,
            excludedCodes: [],
            source: 'fallback_non_v2',
        };
    }
}

function escapeRegExp_ACU(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 从 `<recall>` 标签内容中剔除指定编码（支持逗号/顿号/分号/换行/分组前缀 `now: ...` / 列表项 `- ...` 等常见格式）。
 * 剔除后若某分组行或整个内容不再包含有效编码，则自动清理空行/空分组，返回空字符串以便上层省略编码注入指令。
 */
export function filterExcludedCodesFromRecallTagContent_ACU(
    content: string,
    excludedCodes: Iterable<string>,
): string {
    const raw = String(content ?? '');
    if (!raw.trim()) return '';

    const normalizedList = Array.from(
        new Set(
            Array.from(excludedCodes || [])
                .map((c) => String(c ?? '').trim())
                .filter(Boolean),
        ),
    ).sort((a, b) => b.length - a.length);

    if (normalizedList.length === 0) return raw;

    const pattern = new RegExp(
        `(?<![A-Za-z0-9_])(?:${normalizedList.map(escapeRegExp_ACU).join('|')})(?![A-Za-z0-9_])`,
        'gi',
    );

    const lines = raw.split(/\r?\n/);
    const keptLines: string[] = [];

    for (const line of lines) {
        if (!line.trim()) continue;
        pattern.lastIndex = 0;
        if (!pattern.test(line)) {
            keptLines.push(line);
            continue;
        }
        pattern.lastIndex = 0;

        // 拆分可能存在的分组前缀（如 "now: ..." / "days=..." / "- ..."）
        const prefixMatch = line.match(/^(\s*(?:[-*•]\s+|[A-Za-z0-9_\u4e00-\u9fff\[\]()（）]+\s*[:：=]\s*))/);
        const prefix = prefixMatch ? prefixMatch[1] : '';
        const body = prefix ? line.slice(prefix.length) : line;

        let cleanedBody = body.replace(pattern, '');
        // 清理相邻重复分隔符与首尾残留分隔符
        cleanedBody = cleanedBody
            .replace(/[,，、;；|]\s*(?:[,，、;；|]\s*)+/g, ', ')
            .replace(/^[\s,，、;；|]+/, '')
            .replace(/[\s,，、;；|]+$/, '')
            .replace(/\s{2,}/g, ' ')
            .trim();

        if (!cleanedBody) {
            continue;
        }
        keptLines.push(`${prefix}${cleanedBody}`);
    }

    return keptLines.join('\n').trim();
}
