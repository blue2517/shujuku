/**
 * service/worldbook/injection-engine-config.ts — 放置配置常量与默认值
 * 从 injection-engine.ts 拆出
 */

import {
    composeLorebookPosition_ACU,
    isAtDepthLorebookPosition_ACU,
    normalizeLorebookPosition_ACU,
    splitLorebookPosition_ACU,
} from '../../shared/lorebook-position-utils';
import type { KeywordScanScope_ACU } from '../../shared/models/table-data';

export {
    composeLorebookPosition_ACU,
    isAtDepthLorebookPosition_ACU,
    normalizeLorebookPosition_ACU,
    splitLorebookPosition_ACU,
};

export const KEYWORD_SCAN_SCOPE_OPTIONS_ACU: ReadonlyArray<{ value: KeywordScanScope_ACU; label: string }> = [
    { value: 'user_only', label: '仅用户输入 / 推进指令' },
    { value: 'filtered', label: '过滤后文本（复用剧情推进标签筛选）' },
    { value: 'raw', label: '原始全文（含思考与标签）' },
];

const CODING_KEYWORD_COLUMNS_ACU = new Set([
    '编码索引',
    '索引编码',
    '剧情编码',
    '编码',
    'code_index',
    'index_code',
]);

export function isCodingIndexTable_ACU(tableName = '', exportConfig?: any): boolean {
    const trimmedName = String(tableName || '').trim();
    if (trimmedName === '总结表' || trimmedName === '总体大纲' || trimmedName === '纪要表') {
        return true;
    }
    const keywordsSpec = typeof exportConfig?.keywords === 'string' ? exportConfig.keywords : '';
    if (keywordsSpec) {
        const tokens = keywordsSpec.split(/[,，]/);
        for (const token of tokens) {
            const normalized = String(token || '').trim().toLowerCase();
            if (normalized && CODING_KEYWORD_COLUMNS_ACU.has(normalized)) {
                return true;
            }
        }
    }
    return false;
}

export function getDefaultKeywordScanScopeForTable_ACU(tableName = '', exportConfig?: any): KeywordScanScope_ACU {
    return isCodingIndexTable_ACU(tableName, exportConfig) ? 'user_only' : 'raw';
}

export function normalizeKeywordScanScope_ACU(
    rawScope: any,
    tableName = '',
    exportConfig?: any,
): KeywordScanScope_ACU {
    if (rawScope === 'user_only' || rawScope === 'filtered' || rawScope === 'raw') {
        return rawScope;
    }
    return getDefaultKeywordScanScopeForTable_ACU(tableName, exportConfig);
}

export const DEFAULT_ENTRY_PLACEMENT_ACU = Object.freeze({ position: 'at_depth_as_system', depth: 2, order: 10000 });
export const DEFAULT_EXTRA_INDEX_PLACEMENT_ACU = Object.freeze({ position: 'at_depth_as_system', depth: 2, order: 10010 });
const DEFAULT_FIXED_PLACEMENT_ACU = Object.freeze({ position: 'at_depth_as_system', depth: 2, order: 99990 });
const DEFAULT_FIXED_INDEX_PLACEMENT_ACU = Object.freeze({ position: 'at_depth_as_system', depth: 2, order: 99991 });

export function normalizePlacementConfig_ACU(rawPlacement: any, fallbackPlacement: any) {
    const fallback = fallbackPlacement || DEFAULT_ENTRY_PLACEMENT_ACU;
    const source = (rawPlacement && typeof rawPlacement === 'object') ? rawPlacement : {};
    const depthRaw = parseInt(source.depth, 10);
    const orderRaw = parseInt(source.order, 10);
    const fallbackPos = normalizeLorebookPosition_ACU(fallback.position, DEFAULT_ENTRY_PLACEMENT_ACU.position);
    const position = (typeof source.position === 'string' && source.position.trim().toLowerCase() === 'at_depth' && source.role !== undefined)
        ? composeLorebookPosition_ACU('at_depth', source.role, fallbackPos as any)
        : normalizeLorebookPosition_ACU(source.position, fallbackPos);
    return {
        position,
        depth: Number.isFinite(depthRaw) ? depthRaw : fallback.depth,
        order: Number.isFinite(orderRaw) ? orderRaw : fallback.order,
    };
}

export function isSummaryTableName_ACU(name: string) {
    return String(name || '').trim() === '总结表';
}

export function isOutlineTableName_ACU(name: string) {
    return String(name || '').trim() === '总体大纲';
}

export function isImportantPersonsTableName_ACU(name: string) {
    return String(name || '').trim() === '重要人物表';
}

function isGlobalDataTableName_ACU(name: string) {
    const n = String(name || '').trim();
    return n === '全局数据表' || n === '全局表';
}

export function getFixedPlacementDefaultsForTable_ACU(tableName: string) {
    const name = String(tableName || '').trim();
    if (isSummaryTableName_ACU(name)) {
        return {
            entry: { position: 'at_depth_as_system', depth: 9999, order: 99987 },
            index: { position: 'at_depth_as_system', depth: 9999, order: 99988 },
        };
    }
    if (isOutlineTableName_ACU(name)) {
        return {
            entry: { position: 'at_depth_as_system', depth: 9998, order: 99985 },
            index: { position: 'at_depth_as_system', depth: 9998, order: 99986 },
        };
    }
    if (isImportantPersonsTableName_ACU(name)) {
        return {
            entry: { position: 'at_depth_as_system', depth: 10000, order: 99983 },
            index: { position: 'at_depth_as_system', depth: 10000, order: 99984 },
        };
    }
    if (isGlobalDataTableName_ACU(name)) {
        return {
            // [修复] 使用 API 期望的正确值 before_character_definition
            entry: { position: 'before_character_definition', depth: 2, order: 99981 },
            index: { position: 'before_character_definition', depth: 2, order: 99982 },
        };
    }
    return {
        entry: { ...DEFAULT_FIXED_PLACEMENT_ACU },
        index: { ...DEFAULT_FIXED_INDEX_PLACEMENT_ACU },
    };
}

export function buildDefaultExportConfig_ACU(tableName = '') {
    const fixedDefaults = getFixedPlacementDefaultsForTable_ACU(tableName);
    return {
        enabled: false,
        splitByRow: false,
        entryName: tableName || '',
        entryType: 'constant',
        keywords: '',
        keywordScanScope: getDefaultKeywordScanScopeForTable_ACU(tableName),
        preventRecursion: true,
        injectionTemplate: '',
        extraIndexEnabled: false,
        extraIndexEntryName: `${tableName || '表格'}-索引`,
        extraIndexColumns: [] as string[],
        extraIndexColumnModes: {},
        extraIndexInjectionTemplate: '',
        sqlInjectionTemplate: '',
        entryPlacement: { ...DEFAULT_ENTRY_PLACEMENT_ACU },
        extraIndexPlacement: { ...DEFAULT_EXTRA_INDEX_PLACEMENT_ACU },
        fixedEntryPlacement: { ...fixedDefaults.entry },
        fixedIndexPlacement: { ...fixedDefaults.index },
        dynamicWindowEnabled: false,
        dynamicWindowThreshold: 20,
        dynamicWindowFilterColumn: '',
        dynamicWindowFilterValue: '',
        dynamicWindowLatestRows: 2,
        dynamicWindowKeywordRounds: 5,
        dynamicWindowPreventDuplicateInsert: false,
    };
}

export const DEFAULT_GLOBAL_WRAPPER_START_ACU =
    '<最新数据与记录>\n以下是在这个时间点，当前场景下剧情相关的最新数据与记录，你在进行剧情分析时必须以此最新的数据为准，以下数据与记录的优先级高于其他任何背景设定：';
export const DEFAULT_GLOBAL_WRAPPER_END_ACU = '</最新数据与记录>';
export const DEFAULT_GLOBAL_WRAPPER_TEMPLATE_ACU =
    `${DEFAULT_GLOBAL_WRAPPER_START_ACU}\n\n$1\n\n${DEFAULT_GLOBAL_WRAPPER_END_ACU}`;

/**
 * 解析全局包裹模板为世界书 WrapperStart / WrapperEnd 两段内容：
 * - 留空（或全空白）：沿用默认 <最新数据与记录> 包裹文案；
 * - 含 $1：按第一个 $1 拆分为前缀与后缀；若填为 "$1" 则前后缀均为空（不生成包裹条目）；
 * - 非空但不含 $1：视为仅自定义前置引导文案，后缀为空。
 */
export function resolveGlobalWrapperParts_ACU(wrapperTemplate?: string | null): { start: string; end: string } {
    const raw = typeof wrapperTemplate === 'string' ? wrapperTemplate : '';
    const trimmed = raw.trim();
    if (!trimmed) {
        return {
            start: `${DEFAULT_GLOBAL_WRAPPER_START_ACU}\n\n`,
            end: DEFAULT_GLOBAL_WRAPPER_END_ACU,
        };
    }
    const markerIndex = trimmed.indexOf('$1');
    if (markerIndex === -1) {
        return {
            start: `${trimmed}\n\n`,
            end: '',
        };
    }
    const startPart = trimmed.slice(0, markerIndex);
    const endPart = trimmed.slice(markerIndex + 2);
    return {
        start: startPart.trim() ? startPart.replace(/^\s+/, '') : '',
        end: endPart.trim() ? endPart.trim() : '',
    };
}

/**
 * 用全局包裹模板包裹合并后的全局表格正文（供表格快照锁存等单块输出场景使用）：
 * - 留空（或全空白）：沿用默认 <最新数据与记录> 包裹；
 * - 含 $1：将第一个 $1 替换为正文（填 "$1" 时直接输出正文，无外层包裹）；
 * - 非空但不含 $1：将模板作为前缀拼在正文之前。
 */
export function applyGlobalWrapperTemplate_ACU(
    wrapperTemplate: string | null | undefined,
    bodyMarkdown: string,
): string {
    const trimmedBody = String(bodyMarkdown || '').trim();
    if (!trimmedBody) return '';
    const raw = typeof wrapperTemplate === 'string' ? wrapperTemplate : '';
    const trimmedTpl = raw.trim();
    if (!trimmedTpl) {
        return `${DEFAULT_GLOBAL_WRAPPER_START_ACU}\n\n${trimmedBody}\n\n${DEFAULT_GLOBAL_WRAPPER_END_ACU}`;
    }
    const markerIndex = trimmedTpl.indexOf('$1');
    if (markerIndex === -1) {
        return `${trimmedTpl}\n\n${trimmedBody}`;
    }
    return `${trimmedTpl.slice(0, markerIndex)}${trimmedBody}${trimmedTpl.slice(markerIndex + 2)}`.trim();
}

export function buildDefaultGlobalInjectionConfig_ACU() {
    return {
        // [修复] 使用 API 期望的正确值 before_character_definition
        readableEntryPlacement: { position: 'before_character_definition', depth: 2, order: 99981 },
        wrapperPlacement: { position: 'before_character_definition', depth: 2, order: 99980 },
        wrapperTemplate: '',
    };
}

export function ensureGlobalInjectionConfigDefaults_ACU(rawConfig: any) {
    const base = buildDefaultGlobalInjectionConfig_ACU();
    const raw = (rawConfig && typeof rawConfig === 'object') ? rawConfig : {};
    return {
        readableEntryPlacement: normalizePlacementConfig_ACU(raw.readableEntryPlacement, base.readableEntryPlacement),
        wrapperPlacement: normalizePlacementConfig_ACU(raw.wrapperPlacement, base.wrapperPlacement),
        wrapperTemplate: typeof raw.wrapperTemplate === 'string' ? raw.wrapperTemplate : base.wrapperTemplate,
    };
}

export function getGlobalInjectionConfigFromData_ACU(dataObj: any, { ensureWriteBack = false } = {}) {
    const defaults = buildDefaultGlobalInjectionConfig_ACU();
    const cfg = ensureGlobalInjectionConfigDefaults_ACU(dataObj?.mate?.globalInjectionConfig);
    if (ensureWriteBack && dataObj && typeof dataObj === 'object') {
        if (!dataObj.mate || typeof dataObj.mate !== 'object') dataObj.mate = { type: 'chatSheets', version: 1 };
        dataObj.mate.globalInjectionConfig = cfg;
        if (!dataObj.mate.type) dataObj.mate.type = 'chatSheets';
        if (!Number.isFinite(dataObj.mate.version)) dataObj.mate.version = 1;
    }
    return {
        readableEntryPlacement: normalizePlacementConfig_ACU(cfg.readableEntryPlacement, defaults.readableEntryPlacement),
        wrapperPlacement: normalizePlacementConfig_ACU(cfg.wrapperPlacement, defaults.wrapperPlacement),
        wrapperTemplate: cfg.wrapperTemplate,
    };
}

export function ensureExportConfigDefaults_ACU(exportConfig: any, tableName = '') {
    const base = buildDefaultExportConfig_ACU(tableName);
    const raw = (exportConfig && typeof exportConfig === 'object') ? exportConfig : {};
    const merged = { ...base, ...raw };
    merged.entryPlacement = normalizePlacementConfig_ACU(raw.entryPlacement, base.entryPlacement);
    merged.extraIndexPlacement = normalizePlacementConfig_ACU(raw.extraIndexPlacement, base.extraIndexPlacement);
    merged.fixedEntryPlacement = normalizePlacementConfig_ACU(raw.fixedEntryPlacement, base.fixedEntryPlacement);
    merged.fixedIndexPlacement = normalizePlacementConfig_ACU(raw.fixedIndexPlacement, base.fixedIndexPlacement);
    merged.keywordScanScope = normalizeKeywordScanScope_ACU(raw.keywordScanScope, tableName, raw);
    return merged;
}

export function ensureSheetExportConfigDefaults_ACU(sheet: any) {
    if (!sheet || typeof sheet !== 'object') return buildDefaultExportConfig_ACU('');
    sheet.exportConfig = ensureExportConfigDefaults_ACU(sheet.exportConfig, sheet.name || sheet.uid || '');
    return sheet.exportConfig;
}

export function applyPlacementToEntry_ACU(entry: any, placement: any) {
    if (!entry || typeof entry !== 'object') return entry;
    const p = normalizePlacementConfig_ACU(placement, DEFAULT_ENTRY_PLACEMENT_ACU);
    const out = { ...entry, position: p.position };
    if (isAtDepthLorebookPosition_ACU(p.position)) {
        out.depth = p.depth;
    } else {
        delete out.depth;
    }
    return out;
}

export function isEntryPlacementMatched_ACU(entry: any, placement: any) {
    const p = normalizePlacementConfig_ACU(placement, DEFAULT_ENTRY_PLACEMENT_ACU);
    const ep = normalizeLorebookPosition_ACU(entry?.position, p.position);
    if (ep !== p.position) return false;
    if (isAtDepthLorebookPosition_ACU(p.position)) {
        const d = typeof entry?.depth === 'number' ? entry.depth : parseInt(String(entry?.depth ?? ''), 10);
        return Number.isFinite(d) && d === p.depth;
    }
    return true;
}
