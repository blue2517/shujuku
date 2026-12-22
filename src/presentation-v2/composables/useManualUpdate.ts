import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
  settings_ACU,
  abortAllActiveRequests_ACU,
  _set_isAutoUpdatingCard_ACU,
  _set_manualExtraHint_ACU,
  _set_wasStoppedByUser_ACU,
  getCurrentIsolationKey_ACU,
} from '../../service/runtime/state-manager';
import { getChatArray_ACU } from '../../service/chat/chat-service';
import { saveSettings_ACU } from '../../service/settings/settings-service';
import {
  getCurrentTableDisplayData_ACU,
  getCurrentWorldbookConfig_ACU,
  hasRuntimeTableData_ACU,
} from '../../service/settings/settings-readers';
import { getSortedSheetKeys_ACU } from '../../service/template/chat-scope';
import * as tableHistory_ACU from '../../service/table/table-history';
import {
  executeCardUpdateCore_ACU,
  orchestrateManualCatchUp_ACU,
  orchestrateManualUpdate_ACU,
  prepareManualCatchUpPlan_ACU,
  processUpdatesBatch_ACU,
  type BatchUpdateProgressContext,
  type CardUpdateProgressEvent,
  type ManualCatchUpPrepareOptions_ACU,
} from '../../service/table/update-orchestrator';
import { refreshMergedDataAndNotify_ACU } from '../../service/worldbook/pipeline';
import { topLevelWindow_ACU } from '../../shared/env';
import { useDialogStore } from '../stores/dialog-store';
import { useToastStore } from '../stores/toast-store';

type MessageKind = 'info' | 'success' | 'warning' | 'error';

export interface ManualUpdateState {
  selectedManualTableKeys: Ref<string[]>;
  manualStartFloor: Ref<number>;
  manualEndFloor: Ref<number>;
  manualBatchSize: Ref<number>;
  catchUpFullBatchesOnly: Ref<boolean>;
  catchUpMaxBatches: Ref<number>;
  manualExtraHint: Ref<string>;
  manualUpdateBusy: Ref<boolean>;
  catchUpBusy: Ref<boolean>;
  sheetKeys: ComputedRef<string[]>;
  sheetNames: ComputedRef<Record<string, string>>;
  /** runtime 是否已持有真实表格数据；false（如 purge 后）时展示层仅展示模板，选择器应禁用 */
  runtimeReady: ComputedRef<boolean>;
  totalEffectiveAiFloors: ComputedRef<number>;
  selectedFrontierLabel: ComputedRef<string>;
  selectedSheetSummary: ComputedRef<string>;
  checkpointFloorsLabel: ComputedRef<string>;
  manualRefillRangeLabel: ComputedRef<string>;
  manualRefillClearNote: ComputedRef<string>;
  checkpointRiskMessage: ComputedRef<string>;
  vectorIndexWarning: ComputedRef<boolean>;
  refresh: () => void;
  setManualStartFloor: (value: number | string) => void;
  setManualEndFloor: (value: number | string) => void;
  setManualBatchSize: (value: number | string) => void;
  setCatchUpFullBatchesOnly: (value: boolean) => void;
  setCatchUpMaxBatches: (value: number | string) => void;
  setManualSelectedKeys: (keys: string[]) => void;
  selectAllManualTables: () => void;
  selectNoManualTables: () => void;
  runManualUpdate: () => Promise<void>;
  runManualCatchUp: () => Promise<void>;
}

function currentSheetKeys(): string[] {
  try {
    return getSortedSheetKeys_ACU(getCurrentTableDisplayData_ACU() || {});
  } catch {
    return [];
  }
}

/**
 * 执行用表键：仅 runtime 真实表。
 * runtime 未就绪（purge 后为 null / 空）时返回 []，避免把模板表
 * 当作可执行数据传给 orchestrator。
 */
function runtimeExecutionSheetKeys(): string[] {
  if (!hasRuntimeTableData_ACU()) return [];
  try {
    return getSortedSheetKeys_ACU(getCurrentTableDisplayData_ACU() || {});
  } catch {
    return [];
  }
}

/**
 * TOCTOU 执行边界校验：确认后重新读取 runtime，
 * 要求当前 runtime 表集合与确认前快照完全一致，且快照目标仍全部有效。
 * 任一变化（purge、表删除、新增表、外部直接写 Ref 篡改选择）都会 fail-closed 阻断，
 * 避免在确认文案与最终执行目标不一致的情况下继续破坏性操作。
 */
function runtimeTargetsStillMatch(snapshotKeys: string[], requestedKeys: string[]): boolean {
  if (!requestedKeys.length || !hasRuntimeTableData_ACU()) return false;
  const currentKeys = runtimeExecutionSheetKeys();
  if (currentKeys.length !== snapshotKeys.length) return false;
  const snapshotSet = new Set(snapshotKeys);
  if (!currentKeys.every((key) => snapshotSet.has(key))) return false;
  return requestedKeys.every((key) => snapshotSet.has(key));
}

function resolveManualSelection(keys: string[]): string[] {
  if (!keys.length) return [];
  const saved = Array.isArray(settings_ACU.manualSelectedTables) ? settings_ACU.manualSelectedTables : [];
  if (settings_ACU.hasManualSelection !== true) return keys.slice();
  const valid = new Set(keys);
  return saved.filter((key: string) => valid.has(key));
}

function saveManualSelection(keys: string[]): void {
  // runtime 未就绪（如 purge 后）时禁止写入手动选表配置：
  // 此时展示的是模板表，若把空选择写回会永久覆盖用户原有选表偏好
  // （hasManualSelection=true + manualSelectedTables=[]），待 runtime 恢复后
  // resolveManualSelection 会错误地继续返回空数组。必须 fail-closed 保持原状态。
  if (!hasRuntimeTableData_ACU()) return;
  const valid = new Set(runtimeExecutionSheetKeys());
  settings_ACU.manualSelectedTables = keys.filter(key => valid.has(key));
  settings_ACU.hasManualSelection = true;
  saveSettings_ACU();
}

function normalizeNonNegativeInteger(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function normalizePositiveInteger(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

function resolveManualBatchSize(): number {
  const fallback = 3;
  return settings_ACU.manualUpdateBatchSize == null
    ? fallback
    : normalizePositiveInteger(settings_ACU.manualUpdateBatchSize, fallback);
}

function resolveCatchUpFullBatchesOnly(): boolean {
  return settings_ACU.manualCatchUpFullBatchesOnly !== false;
}

function resolveCatchUpMaxBatches(): number {
  return normalizeNonNegativeInteger(settings_ACU.manualCatchUpMaxBatches, 0);
}

function applyManualBatchSizeForOrchestrator(): () => void {
  const previousUpdateBatchSize = settings_ACU.updateBatchSize;
  settings_ACU.updateBatchSize = normalizePositiveInteger(
    settings_ACU.manualUpdateBatchSize,
    normalizePositiveInteger(previousUpdateBatchSize, 3),
  );
  return () => {
    settings_ACU.updateBatchSize = previousUpdateBatchSize;
  };
}

interface AiFloorItem {
  index: number;
  aiFloor: number;
}

function collectChatAiFloorItems(): { allAiItems: AiFloorItem[]; effectiveAiItems: AiFloorItem[] } {
  const chat = getChatArray_ACU();
  if (!Array.isArray(chat) || chat.length === 0) {
    return { allAiItems: [], effectiveAiItems: [] };
  }
  const allAiItems = chat
    .map((msg: any, index: number) => (msg && !msg.is_user ? { index, aiFloor: 0 } : null))
    .filter((item): item is AiFloorItem => item !== null);
  allAiItems.forEach((item, idx) => { item.aiFloor = idx + 1; });
  const skip = normalizeNonNegativeInteger(settings_ACU.skipUpdateFloors, 0);
  const effectiveAiItems = skip > 0 ? allAiItems.slice(0, -skip) : allAiItems.slice();
  return { allAiItems, effectiveAiItems };
}

function collectSelectedTableFrontiers(selectedKeys: string[]): number[] {
  if (!selectedKeys.length) return [];
  const chat = getChatArray_ACU();
  if (!Array.isArray(chat) || chat.length === 0) return [];
  const isolationKey = getCurrentIsolationKey_ACU();
  const displayData = getCurrentTableDisplayData_ACU() || {};
  const isSummaryName = (name: string) => {
    const trimmed = name.trim();
    return trimmed === '总结表' || trimmed === '总体大纲' || trimmed === '纪要表';
  };
  try {
    if (typeof tableHistory_ACU.resolveTableHistoryStatesFromChat_ACU === 'function') {
      const states = tableHistory_ACU.resolveTableHistoryStatesFromChat_ACU(
        chat,
        selectedKeys.map(sheetKey => ({
          sheetKey,
          isSummaryTable: isSummaryName(String(displayData?.[sheetKey]?.name || '')),
          isolationKey,
          settings: settings_ACU,
        })),
      );
      return selectedKeys.map(key => states.get(key)?.lastTrackedUpdateAiFloor || 0);
    }
    if (typeof tableHistory_ACU.resolveTableHistoryStateFromChat_ACU === 'function') {
      return selectedKeys.map(sheetKey => {
        const state = tableHistory_ACU.resolveTableHistoryStateFromChat_ACU(chat, {
          sheetKey,
          isSummaryTable: isSummaryName(String(displayData?.[sheetKey]?.name || '')),
          isolationKey,
          settings: settings_ACU,
        });
        return state?.lastTrackedUpdateAiFloor || 0;
      });
    }
  } catch {
    return [];
  }
  return [];
}

function computeDefaultManualFloorRange(batchSize: number, selectedKeys: string[]): { start: number; end: number } {
  const { effectiveAiItems } = collectChatAiFloorItems();
  const maxFloor = effectiveAiItems.length;
  if (maxFloor === 0) return { start: 1, end: 1 };
  const frontiers = collectSelectedTableFrontiers(selectedKeys)
    .filter(floor => floor > 0 && floor <= maxFloor);
  const defaultEnd = frontiers.length > 0 ? Math.max(...frontiers) : maxFloor;
  const step = normalizePositiveInteger(batchSize, 1);
  const defaultStart = Math.max(1, defaultEnd - step + 1);
  return { start: defaultStart, end: defaultEnd };
}

interface ManualRefillRangeSummary {
  indices: number[];
  clearIndices: number[];
  startAiFloor: number;
  endAiFloor: number;
  clearEndAiFloor: number;
  clearsTrailingFloors: boolean;
}

function resolveManualRefillRangeSummary_ACU(
  startFloorInput: number,
  endFloorInput: number,
): ManualRefillRangeSummary | null {
  const { allAiItems, effectiveAiItems } = collectChatAiFloorItems();
  if (!effectiveAiItems.length) return null;
  const maxFloor = effectiveAiItems.length;
  const startAiFloor = Math.min(Math.max(1, normalizePositiveInteger(startFloorInput, 1)), maxFloor);
  const endAiFloor = Math.min(Math.max(startAiFloor, normalizePositiveInteger(endFloorInput, maxFloor)), maxFloor);
  const contextItems = effectiveAiItems.slice(startAiFloor - 1, endAiFloor);
  if (!contextItems.length) return null;
  const clearItems = allAiItems.slice(startAiFloor - 1);
  const clearEndAiFloor = allAiItems.length;
  return {
    indices: contextItems.map(item => item.index),
    clearIndices: clearItems.map(item => item.index),
    startAiFloor,
    endAiFloor,
    clearEndAiFloor,
    clearsTrailingFloors: endAiFloor < clearEndAiFloor,
  };
}

function formatAiFloorRange_ACU(startAiFloor: number, endAiFloor: number): string {
  return startAiFloor === endAiFloor
    ? `AI 第 ${startAiFloor} 层`
    : `AI 第 ${startAiFloor}~${endAiFloor} 层`;
}

function progressLabel(event: CardUpdateProgressEvent): string {
  const prefix = event.currentBatch && event.totalBatches
    ? `批次 ${event.currentBatch}/${event.totalBatches} · `
    : '';
  if (event.message && event.phase !== 'retry' && event.phase !== 'error') {
    return `${prefix}${normalizeManualProgressMessage(event.message)}`;
  }
  switch (event.phase) {
    case 'preparing': return `${prefix}准备上下文`;
    case 'calling_ai': return `${prefix}调用 AI${event.attempt ? `（第 ${event.attempt}/${event.maxRetries || '?'} 次尝试）` : ''}`;
    case 'parsing': return `${prefix}解析填表结果`;
    case 'saving': return `${prefix}保存表格数据`;
    case 'retry': return `${prefix}重试中${event.message ? `:${event.message}` : ''}`;
    case 'complete': return `${prefix}完成`;
    case 'chunk_done': return `${prefix}分块完成`;
    case 'error': return `${prefix}出错${event.message ? `:${event.message}` : ''}`;
    default: return prefix || '处理中';
  }
}

function normalizeManualProgressMessage(message: string): string {
  return message
    .split(' AI 响应').join('手动填表结果')
    .split('AI 响应').join('手动填表结果');
}

export function useManualUpdate(): ManualUpdateState {
  const dialogStore = useDialogStore();
  const toast = useToastStore();
  const selectedManualTableKeys = ref<string[]>(resolveManualSelection(runtimeExecutionSheetKeys()));
  const manualBatchSize = ref(resolveManualBatchSize());
  const catchUpFullBatchesOnly = ref(resolveCatchUpFullBatchesOnly());
  const catchUpMaxBatches = ref(resolveCatchUpMaxBatches());
  const initialDefaultRange = computeDefaultManualFloorRange(manualBatchSize.value, selectedManualTableKeys.value);
  const manualStartFloor = ref(initialDefaultRange.start);
  const manualEndFloor = ref(initialDefaultRange.end);
  const manualExtraHint = ref('');
  const manualUpdateBusy = ref(false);
  const catchUpBusy = ref(false);
  const refreshTick = ref(0);
  let rangeCustomized = false;
  let lastChatRef: unknown = getChatArray_ACU();
  let progressToastId: string | null = null;
  let abortRequested = false;
  let catchUpAbortController: AbortController | null = null;

  function progressToastOptions(onAbort: () => void = requestAbort) {
    const abortDisabled = onAbort === requestCatchUpAbort
      ? catchUpAbortController?.signal.aborted === true
      : abortRequested;
    return {
      durationMs: 0,
      muteable: false,
      dismissible: false,
      action: abortDisabled
        ? undefined
        : {
            label: '终止',
            variant: 'danger' as const,
            dismissOnClick: false,
            onClick: onAbort,
          },
    };
  }

  function notifyProgress(text: string, onAbort: () => void = requestAbort): void {
    if (progressToastId && toast.update(progressToastId, 'info', text, progressToastOptions(onAbort))) {
      return;
    }
    progressToastId = toast.info(text, progressToastOptions(onAbort));
  }

  function finishToast(kind: MessageKind, text: string): void {
    if (progressToastId) {
      if (toast.update(progressToastId, kind, text, { muteable: false })) {
        progressToastId = null;
        return;
      }
      progressToastId = null;
    }
    toast[kind](text, { muteable: false });
  }

  function requestAbort(): void {
    if (abortRequested) return;
    abortRequested = true;
    _set_wasStoppedByUser_ACU(true);
    abortAllActiveRequests_ACU();
    _set_isAutoUpdatingCard_ACU(false);
    if (progressToastId) {
      toast.update(progressToastId, 'warning', '手动填表已终止，正在停止当前任务与后续批次...', {
        durationMs: 0,
        muteable: false,
        dismissible: false,
      });
    } else {
      toast.warning('手动填表已终止，正在停止当前任务与后续批次...', {
        durationMs: 0,
        muteable: false,
        dismissible: false,
      });
    }
  }

  function requestCatchUpAbort(): void {
    if (!catchUpAbortController || catchUpAbortController.signal.aborted) return;
    catchUpAbortController.abort();
    const text = '手动追平已终止，正在等待当前安全边界收敛...';
    if (progressToastId) {
      toast.update(progressToastId, 'warning', text, { durationMs: 0, muteable: false, dismissible: false });
    } else {
      toast.warning(text, { durationMs: 0, muteable: false, dismissible: false });
    }
  }

  const sheetKeys = computed(() => {
    void refreshTick.value;
    return currentSheetKeys();
  });

  /** runtime 就绪判据：仅真实表存在时选择器才允许交互 */
  const runtimeReady = computed<boolean>(() => {
    void refreshTick.value;
    return hasRuntimeTableData_ACU();
  });

  const sheetNames = computed<Record<string, string>>(() => {
    const displayData = getCurrentTableDisplayData_ACU() || {};
    const names: Record<string, string> = {};
    for (const key of sheetKeys.value) {
      names[key] = String(displayData[key]?.name || key);
    }
    return names;
  });

  const selectedSheetSummary = computed<string>(() => {
    const keys = selectedManualTableKeys.value;
    if (!keys.length) return '未选择表格';
    const names = sheetNames.value;
    return keys
      .map(key => `${names[key] || key}（${key}）`)
      .join('、');
  });

  const checkpointFloors = computed(() => {
    void refreshTick.value;
    try {
      return typeof tableHistory_ACU.collectV2CheckpointFloorsFromChat_ACU === 'function'
        ? tableHistory_ACU.collectV2CheckpointFloorsFromChat_ACU(getChatArray_ACU(), getCurrentIsolationKey_ACU())
        : [];
    } catch {
      return [];
    }
  });

  const totalEffectiveAiFloors = computed<number>(() => {
    void refreshTick.value;
    try {
      return collectChatAiFloorItems().effectiveAiItems.length;
    } catch {
      return 0;
    }
  });

  const selectedFrontierLabel = computed<string>(() => {
    void refreshTick.value;
    const keys = selectedManualTableKeys.value;
    if (!keys.length) return '未选择表格';
    const frontiers = collectSelectedTableFrontiers(keys);
    if (!frontiers.length) return '尚未填表';
    const minFloor = Math.min(...frontiers);
    const maxFloor = Math.max(...frontiers);
    if (maxFloor <= 0) return '尚未填表';
    if (minFloor === maxFloor) return `AI 第 ${maxFloor} 层`;
    if (minFloor <= 0) return `AI 第 0~${maxFloor} 层（含未填表）`;
    return `AI 第 ${minFloor}~${maxFloor} 层`;
  });

  function formatCheckpointReasonLabel(reason?: string): string {
    switch (reason) {
      case 'init':
        return '初始基线';
      case 'migration':
        return '迁移基线';
      case 'compaction':
        return '保留边界基线';
      case 'manual':
        return '历史手动基线';
      case 'periodic':
        return '历史周期基线';
      default:
        return reason ? `旧基线:${reason}` : '旧基线';
    }
  }

  const checkpointFloorsLabel = computed<string>(() => {
    const checkpoints = checkpointFloors.value;
    return checkpoints.length > 0
      ? checkpoints
        .map(item => `AI 第 ${item.aiFloor} 层（${formatCheckpointReasonLabel(item.reason)}）`)
        .join('、')
      : '当前隔离标签暂无 full checkpoint';
  });

  const manualRefillRange = computed<ManualRefillRangeSummary | null>(() => {
    void refreshTick.value;
    try {
      return resolveManualRefillRangeSummary_ACU(manualStartFloor.value, manualEndFloor.value);
    } catch {
      return null;
    }
  });

  const manualRefillRangeLabel = computed<string>(() => {
    const range = manualRefillRange.value;
    return range
      ? formatAiFloorRange_ACU(range.startAiFloor, range.endAiFloor)
      : '暂无可重填 AI 楼层';
  });

  const manualRefillClearNote = computed<string>(() => {
    const range = manualRefillRange.value;
    if (!range || !range.clearsTrailingFloors) return '';
    return `方案 A：将清理 ${formatAiFloorRange_ACU(range.startAiFloor, range.clearEndAiFloor)} 的选中表旧数据，重填至 AI 第 ${range.endAiFloor} 层后停止，${formatAiFloorRange_ACU(range.endAiFloor + 1, range.clearEndAiFloor)} 将留待后续追平。`;
  });

  const checkpointRiskMessage = computed<string>(() => {
    const checkpoints = checkpointFloors.value;
    const range = manualRefillRange.value;
    if (checkpoints.length === 0 || !range) return '';
    const clearIndexSet = new Set(range.clearIndices);
    const coveredCheckpoints = checkpoints.filter(item => clearIndexSet.has(item.messageIndex));
    if (coveredCheckpoints.length === checkpoints.length) {
      const coveredFloors = coveredCheckpoints.map(item => `AI 第 ${item.aiFloor} 层`).join('、');
      const scopeWord = range.clearsTrailingFloors ? '清理' : '重填';
      return `危险：当前聊天的所有 full checkpoint 都在本次${scopeWord}范围内（${coveredFloors}）。系统首次执行时只会做边界检查；如果确认缺少重填起点前可回放 checkpoint，会在下一步要求你单独确认是否替换本次范围内选中表的基底。`;
    }
    const latestCheckpoint = checkpoints[checkpoints.length - 1];
    if (latestCheckpoint && range.endAiFloor < latestCheckpoint.aiFloor) {
      return `警告：本次重填结束层（AI 第 ${range.endAiFloor} 层）早于最新 full checkpoint（AI 第 ${latestCheckpoint.aiFloor} 层），执行时会被回放根准入阻止；请将结束层调整至不早于 AI 第 ${latestCheckpoint.aiFloor} 层。`;
    }
    return '';
  });

  const vectorIndexWarning = computed<boolean>(() => {
    void refreshTick.value;
    try {
      return getCurrentWorldbookConfig_ACU().summaryVectorIndexModeEnabled === true;
    } catch {
      return false;
    }
  });

  function syncFloorRangeAfterRefresh(forceDefault = false): void {
    const currentChat = getChatArray_ACU();
    const chatChanged = currentChat !== lastChatRef;
    lastChatRef = currentChat;
    const maxFloor = collectChatAiFloorItems().effectiveAiItems.length;
    if (forceDefault || chatChanged || !rangeCustomized || maxFloor === 0) {
      rangeCustomized = false;
      const next = computeDefaultManualFloorRange(manualBatchSize.value, selectedManualTableKeys.value);
      manualStartFloor.value = next.start;
      manualEndFloor.value = next.end;
      return;
    }
    const clampedStart = Math.min(Math.max(1, normalizePositiveInteger(manualStartFloor.value, 1)), maxFloor);
    const clampedEnd = Math.min(Math.max(clampedStart, normalizePositiveInteger(manualEndFloor.value, maxFloor)), maxFloor);
    manualStartFloor.value = clampedStart;
    manualEndFloor.value = clampedEnd;
  }

  function refresh(): void {
    selectedManualTableKeys.value = resolveManualSelection(runtimeExecutionSheetKeys());
    manualBatchSize.value = resolveManualBatchSize();
    catchUpFullBatchesOnly.value = resolveCatchUpFullBatchesOnly();
    catchUpMaxBatches.value = resolveCatchUpMaxBatches();
    syncFloorRangeAfterRefresh(false);
    refreshTick.value++;
  }

  function setManualStartFloor(value: number | string): void {
    const maxFloor = totalEffectiveAiFloors.value;
    let normalized = normalizePositiveInteger(value, manualStartFloor.value);
    if (maxFloor > 0 && normalized > maxFloor) normalized = maxFloor;
    rangeCustomized = true;
    manualStartFloor.value = normalized;
    if (manualEndFloor.value < normalized) {
      manualEndFloor.value = normalized;
    }
  }

  function setManualEndFloor(value: number | string): void {
    const maxFloor = totalEffectiveAiFloors.value;
    let normalized = normalizePositiveInteger(value, manualEndFloor.value);
    if (maxFloor > 0 && normalized > maxFloor) normalized = maxFloor;
    rangeCustomized = true;
    manualEndFloor.value = normalized;
    if (manualStartFloor.value > normalized) {
      manualStartFloor.value = normalized;
    }
  }

  function setManualBatchSize(value: number | string): void {
    const normalized = normalizePositiveInteger(value, manualBatchSize.value);
    manualBatchSize.value = normalized;
    settings_ACU.manualUpdateBatchSize = normalized;
    saveSettings_ACU();
    if (!rangeCustomized) {
      syncFloorRangeAfterRefresh(true);
    }
  }

  function setCatchUpFullBatchesOnly(value: boolean): void {
    const normalized = Boolean(value);
    catchUpFullBatchesOnly.value = normalized;
    settings_ACU.manualCatchUpFullBatchesOnly = normalized;
    saveSettings_ACU();
  }

  function setCatchUpMaxBatches(value: number | string): void {
    const normalized = normalizeNonNegativeInteger(value, catchUpMaxBatches.value);
    catchUpMaxBatches.value = normalized;
    settings_ACU.manualCatchUpMaxBatches = normalized;
    saveSettings_ACU();
  }

  function setManualSelectedKeys(keys: string[]): void {
    const valid = new Set(runtimeExecutionSheetKeys());
    selectedManualTableKeys.value = keys.filter((key) => valid.has(key));
    saveManualSelection(selectedManualTableKeys.value);
    if (!rangeCustomized) {
      syncFloorRangeAfterRefresh(true);
    }
    refreshTick.value++;
  }

  function selectAllManualTables(): void {
    setManualSelectedKeys(runtimeExecutionSheetKeys());
  }

  function selectNoManualTables(): void {
    setManualSelectedKeys([]);
  }

  async function runManualUpdate(): Promise<void> {
    if (manualUpdateBusy.value || catchUpBusy.value) return;
    // 空选择优先于 runtime 状态判断：保持原有提示，避免误报“运行时未就绪”。
    if (!selectedManualTableKeys.value.length) {
      toast.warning('未选择需要手动填表的表格。');
      return;
    }
    // 执行边界校验（确认前）：selected keys 必须仍是当前 runtime 真实表。
    // 展示层可回退模板，但破坏性重填绝不允许把模板表当作执行目标；
    // 也防止任何外部直接写 Ref 绕过 setter 隔离后仍被这里放行。
    // 在弹确认框前建立不可变快照：确认文案与最终执行目标必须来自同一快照。
    const requestedTargetKeys = selectedManualTableKeys.value.slice();
    const snapshotRuntimeKeys = runtimeExecutionSheetKeys();
    const runtimeKeys = new Set(snapshotRuntimeKeys);
    const validTargetKeys = requestedTargetKeys.filter((key) => runtimeKeys.has(key));
    if (!snapshotRuntimeKeys.length || validTargetKeys.length !== requestedTargetKeys.length) {
      toast.warning('当前表格运行时未就绪，无法执行手动填表。');
      return;
    }

    const confirmedRange = manualRefillRange.value;
    if (!confirmedRange) {
      toast.warning('当前没有可重填的可用 AI 楼层。');
      return;
    }

    manualUpdateBusy.value = true;
    try {
      const clearScopeLine = confirmedRange.clearsTrailingFloors
        ? `\n本次清理范围（方案 A）：${formatAiFloorRange_ACU(confirmedRange.startAiFloor, confirmedRange.clearEndAiFloor)}（重填后停在 AI 第 ${confirmedRange.endAiFloor} 层，${formatAiFloorRange_ACU(confirmedRange.endAiFloor + 1, confirmedRange.clearEndAiFloor)} 将回到未填状态，可后续按需追平）`
        : '';
      const scopeWord = confirmedRange.clearsTrailingFloors ? '清理' : '重填';
      const confirmed = await dialogStore.confirm({
        title: '执行手动填表',
        message: `即将执行手动填表。\n\n当前 full checkpoint：${checkpointFloorsLabel.value}\n本次重填范围：${formatAiFloorRange_ACU(confirmedRange.startAiFloor, confirmedRange.endAiFloor)}${clearScopeLine}\n每批合并层数：每 ${manualBatchSize.value} 层一次\n选中表：${selectedSheetSummary.value}\n\n高风险操作：系统会先删除本次${scopeWord}范围内选中表的 checkpoint 与 V2 增量日志，再以清理后的状态作为填表基底重新填写，最后在 AI 第 ${confirmedRange.endAiFloor} 层写入新的单表 checkpoint。\n如果被删除的 checkpoint 是这些表唯一的数据基线，此前楼层的表格数据将无法恢复。\n\n范围外的 checkpoint、范围外聊天记录的表格数据和未选中的表不会被删除。执行失败或终止时会回滚到本次操作前的状态。`,
        dangerMessage: checkpointRiskMessage.value || undefined,
        confirmLabel: '确认并继续',
        cancelLabel: '取消',
        confirmVariant: 'danger',
      });
      if (!confirmed) return;
      // 兼容沿用 clearBeforeUpdate 参数名；service 层实际执行事务式重填，不会预清空聊天记录。
      const clearBeforeUpdate = true;
      // 确认后 TOCTOU 复检：确认期间 runtime 可能被 purge/表删除/新增表改变。
      // 若当前 runtime 表集合与确认前快照不一致，或目标已失效，必须 fail-closed 阻断，
      // 不得静默缩减/替换执行目标后继续破坏性重填。
      if (!runtimeTargetsStillMatch(snapshotRuntimeKeys, requestedTargetKeys)) {
        toast.warning('表格运行时在确认期间发生变化，已取消本次手动填表，请确认后重试。');
        return;
      }
      const targetManualTableKeys = requestedTargetKeys.slice();

      progressToastId = null;
      abortRequested = false;
      _set_wasStoppedByUser_ACU(false);
      notifyProgress('手动填表开始。');
      const extra = manualExtraHint.value.trim();
      if (extra) _set_manualExtraHint_ACU(`以下为用户的额外填表要求,请严格遵守:\n${extra}`);
      const handleProgress = (event: CardUpdateProgressEvent) => {
        notifyProgress(progressLabel(event));
        if (event.phase === 'complete') {
          try { (topLevelWindow_ACU as any).AutoCardUpdaterAPI?._notifyTableUpdate?.(); } catch (_) {}
          refreshTick.value++;
        }
      };

      const runProcessBatch = (indices: number[], mode: string, options: any) =>
        processUpdatesBatch_ACU(indices, mode, options, (
          messagesToUse: any[],
          saveTargetIndex: number,
          updateMode: string,
          isSilentMode: boolean,
          targetSheetKeys: string[] | null,
          requestOptions: Record<string, any> | null,
          progressContext: BatchUpdateProgressContext,
        ) => executeCardUpdateCore_ACU(
          messagesToUse,
          saveTargetIndex,
          false,
          updateMode,
          isSilentMode,
          targetSheetKeys,
          requestOptions,
          new AbortController(),
          progressContext,
          handleProgress,
        ));

      const restoreAutoUpdateSettings = applyManualBatchSizeForOrchestrator();
      let result: Awaited<ReturnType<typeof orchestrateManualUpdate_ACU>>;
      try {
        result = await orchestrateManualUpdate_ACU(
          targetManualTableKeys,
          runProcessBatch,
          async () => { await refreshMergedDataAndNotify_ACU(); },
          {
            clearBeforeUpdate,
            onProgress: handleProgress,
            // 把确认前快照传给 service 层：orchestrator 在破坏性清理前会再次校验 runtime。
            executionSnapshot: { sheetKeys: snapshotRuntimeKeys },
            floorRange: {
              startAiFloor: confirmedRange.startAiFloor,
              endAiFloor: confirmedRange.endAiFloor,
            },
            batchSize: manualBatchSize.value,
          },
        );
      } finally {
        restoreAutoUpdateSettings();
      }
      if (result.success) {
        rangeCustomized = false;
      }
      finishToast(
        result.success ? (result.checkpointWarning ? 'warning' : 'success') : (abortRequested || result.error?.includes('终止') ? 'warning' : 'error'),
        result.success
          ? `${result.autoMergeTriggered
              ? `手动填表完成;自动合并总结${result.autoMergeSuccess ? '已完成' : '未完成'}。`
              : '手动填表完成。'}${result.checkpointWarning
                ? ` 但 AI 楼层保留边界 checkpoint 建立失败：${result.checkpointWarning}`
                : ''}`
          : (abortRequested ? '手动填表任务已由用户终止。' : (result.error || '手动填表失败。')),
      );
    } catch (error: any) {
      finishToast('error', error?.message || '手动填表执行异常。');
    } finally {
      manualUpdateBusy.value = false;
      refresh();
    }
  }

  async function retryCatchUpSyncOnly(): Promise<void> {
    if (manualUpdateBusy.value || catchUpBusy.value) return;
    catchUpBusy.value = true;
    try {
      if (progressToastId) {
        toast.update(progressToastId, 'info', '正在仅重试世界书同步，不会再次调用 AI...', {
          durationMs: 0,
          muteable: false,
          dismissible: false,
        });
      }
      const result = await refreshMergedDataAndNotify_ACU();
      refresh();
      if (result.degraded) {
        showCatchUpSyncPending();
        return;
      }
      finishToast('success', '世界书同步已完成；没有再次调用 AI。');
    } catch (error: any) {
      showCatchUpSyncPending(error?.message || '世界书同步仍未完成。');
    } finally {
      catchUpBusy.value = false;
    }
  }

  function showCatchUpSyncPending(detail?: string): void {
    const text = `追平数据已保存，但世界书同步待重试。${detail ? ` ${detail}` : ''}`;
    const options = {
      durationMs: 0,
      muteable: false,
      dismissible: true,
      action: {
        label: '仅同步重试',
        dismissOnClick: false,
        onClick: retryCatchUpSyncOnly,
      },
    };
    if (progressToastId && toast.update(progressToastId, 'warning', text, options)) return;
    progressToastId = toast.warning(text, options);
  }

  async function runManualCatchUp(): Promise<void> {
    if (manualUpdateBusy.value || catchUpBusy.value) return;
    // 空选择优先于 runtime 状态判断：保持原有提示，避免误报“运行时未就绪”。
    if (!selectedManualTableKeys.value.length) {
      toast.warning('未选择需要追平的表格。');
      return;
    }
    // 执行边界校验（确认前）：追平同样绝不允许把模板表当作执行目标。
    // 弹确认框前建立不可变快照：确认文案与最终执行目标必须来自同一快照。
    const requestedTargetKeys = selectedManualTableKeys.value.slice();
    const snapshotRuntimeKeys = runtimeExecutionSheetKeys();
    const runtimeKeys = new Set(snapshotRuntimeKeys);
    const validTargetKeys = requestedTargetKeys.filter((key) => runtimeKeys.has(key));
    if (!snapshotRuntimeKeys.length || validTargetKeys.length !== requestedTargetKeys.length) {
      toast.warning('当前表格运行时未就绪，无法执行手动追平。');
      return;
    }

    const planOptions: ManualCatchUpPrepareOptions_ACU = {
      batchSize: manualBatchSize.value,
      fullBatchesOnly: catchUpFullBatchesOnly.value,
      maxBatches: catchUpMaxBatches.value,
    };

    catchUpBusy.value = true;
    try {
      const planningResult = await prepareManualCatchUpPlan_ACU(requestedTargetKeys, planOptions);
      if (!planningResult.success || !planningResult.plan) {
        finishToast('error', planningResult.error || '无法生成手动追平计划。');
        return;
      }
      const plan = planningResult.plan;
      if (!plan.waves.length) {
        if ((plan.skippedTailFloors || 0) > 0) {
          finishToast('info', `所选表仅剩 ${plan.skippedTailFloors} 层未填（不足每批 ${manualBatchSize.value} 层），已按「仅补满整批」留空，待凑满整批后再补。`);
        } else {
          finishToast('info', '所选表已追平，无需调用 AI 或写入数据。');
        }
        return;
      }
      const totalBuckets = plan.waves.reduce((count, wave) => count + wave.groups.reduce(
        (waveCount, group) => waveCount + Math.ceil(wave.messageIndices.length / group.batchSize),
        0,
      ), 0);
      const waveSummary = plan.waves.map((wave, index) =>
        `Wave ${index + 1}：${formatAiFloorRange_ACU(wave.startAiFloor, wave.endAiFloor)}；${wave.sheetKeys.map(key => sheetNames.value[key] || key).join('、')}`
      ).join('\n');
      const targetNotes: string[] = [];
      if (plan.truncatedByMaxBatches && plan.latestAvailableAiFloor) {
        targetNotes.push(`已按最多补填 ${catchUpMaxBatches.value} 批截断，聊天最新 AI 第 ${plan.latestAvailableAiFloor} 层`);
      }
      if ((plan.skippedTailFloors || 0) > 0) {
        targetNotes.push(`末尾 ${plan.skippedTailFloors} 层不足整批已留空`);
      }
      const targetNoteText = targetNotes.length ? `（${targetNotes.join('；')}）` : '';
      const confirmed = await dialogStore.confirm({
        title: '追平所选表未填楼层',
        message: `锁定目标：AI 第 ${plan.targetAiFloor} 层${targetNoteText}\n追平参数：每 ${manualBatchSize.value} 层合并一次 · 仅补满整批：${catchUpFullBatchesOnly.value ? '开启' : '关闭'} · 最多补填批数：${catchUpMaxBatches.value > 0 ? `${catchUpMaxBatches.value} 批` : '不限'}\n预计 ${plan.waves.length} 个 wave、${totalBuckets} 个 bucket。\n跳过最新楼层：${normalizeNonNegativeInteger(settings_ACU.skipUpdateFloors, 0)} 层。\n\n${waveSummary}\n\n本功能只补每张表已提交连续前沿之后的后缀缺口，不扫描或修复历史前沿之前的内部空洞。执行时会重新读取已提交事实并重新规划，避免重复处理确认期间已完成的 bucket。\n\n执行前会基于当前已提交事实重新预检存储锚点：若目标楼层早于正式 checkpoint，将自动建立临时锚点并在原边界原子汇合（已提交成果不会丢失，也不会留下第二正式根）；若预检无法证明安全，将在调用 AI 前阻止。`,
        confirmLabel: '确认追平',
        cancelLabel: '取消',
      });
      if (!confirmed) return;

      // 确认后 TOCTOU 复检：确认期间 runtime 可能被 purge/表删除/新增表改变。
      // 追平计划基于确认前快照生成，若当前 runtime 表集合与快照不一致，
      // 必须重新规划并要求用户重新确认，避免“确认的计划”与“执行的目标”不一致。
      if (!runtimeTargetsStillMatch(snapshotRuntimeKeys, requestedTargetKeys)) {
        finishToast('warning', '表格运行时在确认期间发生变化，已取消本次追平，请重新确认目标。');
        return;
      }
      progressToastId = null;
      abortRequested = false;
      catchUpAbortController = new AbortController();
      notifyProgress('手动追平开始。', requestCatchUpAbort);
      const result = await orchestrateManualCatchUp_ACU(
        requestedTargetKeys,
        refreshMergedDataAndNotify_ACU,
        {
          abortController: catchUpAbortController,
          onProgress: event => notifyProgress(progressLabel(event), requestCatchUpAbort),
          // 把确认前快照传给 service 层：orchestrator 内部会再次校验 runtime 一致性，
          // 使 TOCTOU 防护延伸到 UI 复检之后的异步窗口。
          executionSnapshot: { sheetKeys: snapshotRuntimeKeys },
          planOptions,
        },
      );
      if (result.outcome === 'sync_pending') {
        rangeCustomized = false;
        showCatchUpSyncPending();
      } else if (result.outcome === 'no_work') {
        finishToast('info', '所选表已追平，无需调用 AI 或写入数据。');
      } else if (result.outcome === 'progress_metadata_failed') {
        rangeCustomized = false;
        finishToast('warning', `手动追平数据已提交，但完成状态记录失败：${result.error || '下次追平会重新记录状态。'}`);
      } else if (result.outcome === 'integrity_failed') {
        finishToast('error', `手动追平持久化完整性校验失败，已回载聊天中的已保存数据：${result.error || '请执行 V2 恢复诊断。'}`);
      } else if (result.outcome === 'blocked') {
        finishToast('error', result.error || '手动追平已在调用 AI 前阻止：V2 存储锚点无法安全修复。');
      } else if (result.outcome === 'stopped' || catchUpAbortController.signal.aborted) {
        rangeCustomized = false;
        finishToast('warning', `手动追平已终止；已保留 ${result.committedBucketCount || 0} 个已提交 bucket。`);
      } else if (result.success) {
        rangeCustomized = false;
        finishToast('success', `手动追平完成，共提交 ${result.committedBucketCount || 0} 个 bucket。`);
      } else {
        finishToast('error', result.error || '手动追平失败。');
      }
    } catch (error: any) {
      finishToast('error', error?.message || '手动追平执行异常。');
    } finally {
      catchUpAbortController = null;
      catchUpBusy.value = false;
      refresh();
    }
  }

  return {
    selectedManualTableKeys,
    manualStartFloor,
    manualEndFloor,
    manualBatchSize,
    catchUpFullBatchesOnly,
    catchUpMaxBatches,
    manualExtraHint,
    manualUpdateBusy,
    catchUpBusy,
    sheetKeys,
    sheetNames,
    runtimeReady,
    totalEffectiveAiFloors,
    selectedFrontierLabel,
    selectedSheetSummary,
    checkpointFloorsLabel,
    manualRefillRangeLabel,
    manualRefillClearNote,
    checkpointRiskMessage,
    vectorIndexWarning,
    refresh,
    setManualStartFloor,
    setManualEndFloor,
    setManualBatchSize,
    setCatchUpFullBatchesOnly,
    setCatchUpMaxBatches,
    setManualSelectedKeys,
    selectAllManualTables,
    selectNoManualTables,
    runManualUpdate,
    runManualCatchUp,
  };
}
