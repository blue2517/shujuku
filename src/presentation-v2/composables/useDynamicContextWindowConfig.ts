/**
 * useDynamicContextWindowConfig — 动态上下文窗口（缓存友好型按 AI 轮数批量隐藏）配置与状态读写。
 */
import { ref } from 'vue';
import {
  getActiveContextWindowStats_ACU,
  initializeDynamicContextWindowIfNeeded_ACU,
  recalculateDynamicContextWindowAnchor_ACU,
  restoreAllHiddenFloors_ACU,
  shrinkDynamicContextWindowNow_ACU,
  type ActiveContextWindowStats_ACU,
} from '../../service/runtime/dynamic-context-window';
import {
  getTableSnapshotCacheStats_ACU,
  invalidateTableSnapshotEpoch_ACU,
  type TableSnapshotCacheStats_ACU,
} from '../../service/runtime/table-snapshot-cache';
import {
  invalidateExternalWorldbookCacheEpoch_ACU,
} from '../../service/runtime/external-worldbook-cache';
import {
  getCurrentVectorMemoryConfig_ACU,
  isTableSnapshotCacheModeActive_ACU,
  updateGlobalVectorMemoryConfigFields_ACU,
} from '../../service/vector/vector-memory-config';
import {
  deleteAllGeneratedEntries_ACU,
  updateReadableLorebookEntry_ACU,
} from '../../service/worldbook/pipeline';
import { defaultVectorMemoryConfig_ACU } from '../../shared/defaults';
import { useToastStore } from '../stores/toast-store';

function getDefaultMaxAiRounds(): number {
  const val = Number((defaultVectorMemoryConfig_ACU as any).dynamicContextWindowMaxAiRounds);
  return Number.isFinite(val) && val >= 2 ? Math.floor(val) : 15;
}

function getDefaultKeepAiRounds(): number {
  const val = Number((defaultVectorMemoryConfig_ACU as any).dynamicContextWindowKeepAiRounds);
  return Number.isFinite(val) && val >= 1 ? Math.floor(val) : 5;
}

function getDefaultIdleShrinkMinutes(): number {
  const val = Number((defaultVectorMemoryConfig_ACU as any).dynamicContextWindowIdleShrinkMinutes);
  return Number.isFinite(val) && val >= 0 ? Math.floor(val) : 120;
}

export function useDynamicContextWindowConfig() {
  const toast = useToastStore();

  const enabled = ref<boolean>(false);
  const tableSnapshotEnabled = ref<boolean>(false);
  const maxAiRounds = ref<number>(getDefaultMaxAiRounds());
  const keepAiRounds = ref<number>(getDefaultKeepAiRounds());
  const idleShrinkMinutes = ref<number>(getDefaultIdleShrinkMinutes());
  const snapshotStats = ref<TableSnapshotCacheStats_ACU>({
    active: false,
    initialized: false,
    anchorPromptStartIndex: 0,
    snapshotIncludedRowCount: 0,
    floorRecallCount: 0,
    snapshotCharLength: 0,
  });
  const stats = ref<ActiveContextWindowStats_ACU>({
    completedEndIndex: -1,
    promptStartIndex: 0,
    promptExcludedFloorCount: 0,
    activeFloorIndices: [],
    activeFloorCount: 0,
    activeAiIndices: [],
    activeAiRounds: 0,
    hiddenFloorCount: 0,
    totalCompletedFloors: 0,
  });

  function refreshStats(): void {
    stats.value = getActiveContextWindowStats_ACU();
    snapshotStats.value = getTableSnapshotCacheStats_ACU();
  }

  function refresh(): void {
    const config = getCurrentVectorMemoryConfig_ACU() as any;
    enabled.value = config?.dynamicContextWindowEnabled === true;
    tableSnapshotEnabled.value = config?.dynamicContextWindowTableSnapshotEnabled === true;

    const rawMax = Number(config?.dynamicContextWindowMaxAiRounds);
    const resolvedMax = Number.isFinite(rawMax) && rawMax >= 2
      ? Math.floor(rawMax)
      : getDefaultMaxAiRounds();
    maxAiRounds.value = resolvedMax;

    const rawKeep = Number(config?.dynamicContextWindowKeepAiRounds);
    const resolvedKeep = Number.isFinite(rawKeep) && rawKeep >= 1
      ? Math.min(resolvedMax - 1, Math.floor(rawKeep))
      : Math.min(resolvedMax - 1, getDefaultKeepAiRounds());
    keepAiRounds.value = resolvedKeep;

    const rawIdle = Number(config?.dynamicContextWindowIdleShrinkMinutes);
    idleShrinkMinutes.value = Number.isFinite(rawIdle) && rawIdle >= 0
      ? Math.floor(rawIdle)
      : getDefaultIdleShrinkMinutes();

    refreshStats();
  }

  async function setEnabled(val: boolean): Promise<void> {
    const prevEnabled = enabled.value;
    const next = val === true;
    enabled.value = next;
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      dynamicContextWindowEnabled: next,
    });
    if (!result.ok) {
      toast.error(result.message || '保存失败。');
      return;
    }

    if (next && !prevEnabled) {
      try {
        const initRes = await initializeDynamicContextWindowIfNeeded_ACU();
        if (tableSnapshotEnabled.value) {
          await deleteAllGeneratedEntries_ACU();
          await invalidateTableSnapshotEpoch_ACU();
        }
        await invalidateExternalWorldbookCacheEpoch_ACU();
        refreshStats();
        if (initRes.initialized) {
          toast.success(
            `已启用动态上下文窗口，并按当前 ${initRes.totalAiRounds} 轮历史自动重算窗口：省略前 ${initRes.promptStartIndex} 层，活跃 ${initRes.activeAiRoundsAfter} 轮 AI（不影响界面显示）。`
          );
        }
      } catch (error: any) {
        toast.error(`启用时初始化重算窗口失败：${error?.message || String(error)}`);
      }
    } else if (!next && prevEnabled && tableSnapshotEnabled.value) {
      try {
        await updateReadableLorebookEntry_ACU(true);
      } catch (error: any) {
        toast.warning(`关闭后恢复世界书条目失败：${error?.message || String(error)}`);
      }
      refreshStats();
    } else {
      refreshStats();
    }
  }

  async function setTableSnapshotEnabled(val: boolean): Promise<void> {
    const prev = tableSnapshotEnabled.value;
    const next = val === true;
    tableSnapshotEnabled.value = next;
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      dynamicContextWindowTableSnapshotEnabled: next,
    });
    if (!result.ok) {
      tableSnapshotEnabled.value = prev;
      toast.error(result.message || '保存失败。');
      return;
    }

    if (next && !prev && enabled.value) {
      try {
        await deleteAllGeneratedEntries_ACU();
        await invalidateTableSnapshotEpoch_ACU();
        refreshStats();
        toast.success(
          `已开启表格锁存快照与增量召回（旁路世界书）：已清除 ACU 世界书条目，将在下次生成组装上下文时结合首轮召回构建并锁存新快照（锚点第 ${snapshotStats.value.anchorPromptStartIndex} 层）。`,
        );
      } catch (error: any) {
        toast.error(`初始化表格锁存快照失败：${error?.message || String(error)}`);
      }
    } else if (!next && prev) {
      try {
        await updateReadableLorebookEntry_ACU(true);
        refreshStats();
        toast.success('已关闭表格锁存快照模式，已恢复 ACU 世界书条目注入。');
      } catch (error: any) {
        toast.warning(`恢复 ACU 世界书条目失败：${error?.message || String(error)}`);
      }
    } else {
      refreshStats();
    }
  }

  function commitMaxAiRounds(raw: number | string): void {
    const trimmed = typeof raw === 'string' ? raw.trim() : raw;
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 2) {
      const fallback = getDefaultMaxAiRounds();
      toast.warning(`触发上限 N 必须是 >= 2 的整数，已重置为默认值 ${fallback}。`);
      maxAiRounds.value = fallback;
      const patch: Record<string, any> = {
        dynamicContextWindowMaxAiRounds: fallback,
      };
      if (keepAiRounds.value >= fallback) {
        keepAiRounds.value = fallback - 1;
        patch.dynamicContextWindowKeepAiRounds = keepAiRounds.value;
      }
      const result = updateGlobalVectorMemoryConfigFields_ACU(patch);
      if (!result.ok) toast.error(result.message || '保存失败。');
      return;
    }

    maxAiRounds.value = parsed;
    const patch: Record<string, any> = {
      dynamicContextWindowMaxAiRounds: parsed,
    };
    if (keepAiRounds.value >= parsed) {
      const clampedKeep = parsed - 1;
      keepAiRounds.value = clampedKeep;
      patch.dynamicContextWindowKeepAiRounds = clampedKeep;
      toast.warning(`截断保留 M 必须小于触发上限 N，已自动调整为 ${clampedKeep}。`);
    }
    const result = updateGlobalVectorMemoryConfigFields_ACU(patch);
    if (!result.ok) toast.error(result.message || '保存失败。');
  }

  function commitKeepAiRounds(raw: number | string): void {
    const trimmed = typeof raw === 'string' ? raw.trim() : raw;
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed >= maxAiRounds.value) {
      const fallback = Math.min(maxAiRounds.value - 1, getDefaultKeepAiRounds());
      toast.warning(`截断保留 M 必须是 1 到 ${maxAiRounds.value - 1} 的整数，已重置为 ${fallback}。`);
      keepAiRounds.value = fallback;
      const result = updateGlobalVectorMemoryConfigFields_ACU({
        dynamicContextWindowKeepAiRounds: fallback,
      });
      if (!result.ok) toast.error(result.message || '保存失败。');
      return;
    }

    keepAiRounds.value = parsed;
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      dynamicContextWindowKeepAiRounds: parsed,
    });
    if (!result.ok) toast.error(result.message || '保存失败。');
  }

  function commitIdleShrinkMinutes(raw: number | string): void {
    const trimmed = typeof raw === 'string' ? raw.trim() : raw;
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 0) {
      const fallback = getDefaultIdleShrinkMinutes();
      toast.warning(`空闲顺手收缩分钟数必须是非负整数，已重置为默认值 ${fallback}。`);
      idleShrinkMinutes.value = fallback;
      const result = updateGlobalVectorMemoryConfigFields_ACU({
        dynamicContextWindowIdleShrinkMinutes: fallback,
      });
      if (!result.ok) toast.error(result.message || '保存失败。');
      return;
    }

    idleShrinkMinutes.value = parsed;
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      dynamicContextWindowIdleShrinkMinutes: parsed,
    });
    if (!result.ok) toast.error(result.message || '保存失败。');
  }

  async function shrinkNow(): Promise<boolean> {
    try {
      const res = await shrinkDynamicContextWindowNow_ACU();
      if (res.hiddenCount > 0) {
        if (isTableSnapshotCacheModeActive_ACU()) {
          await invalidateTableSnapshotEpoch_ACU();
        }
        await invalidateExternalWorldbookCacheEpoch_ACU();
      }
      refreshStats();
      if (res.hiddenCount > 0) {
        toast.success(`提示词窗口已省略前 ${res.hiddenCount} 层历史（不影响界面显示），活跃轮次：${res.activeAiRoundsBefore} → ${res.activeAiRoundsAfter}。`);
      } else {
        toast.info(`当前提示词窗口活跃 ${res.activeAiRoundsBefore} 轮 AI，未超过保留下限 ${keepAiRounds.value} 轮，无需收缩。`);
      }
      return true;
    } catch (error: any) {
      toast.error(`立即收缩失败：${error?.message || String(error)}`);
      return false;
    }
  }

  async function recalculateWindow(): Promise<boolean> {
    try {
      const res = await recalculateDynamicContextWindowAnchor_ACU();
      if (res.changed) {
        if (isTableSnapshotCacheModeActive_ACU()) {
          await invalidateTableSnapshotEpoch_ACU();
        }
        await invalidateExternalWorldbookCacheEpoch_ACU();
      }
      refreshStats();
      if (res.changed) {
        toast.success(
          `已按规则重算提示词窗口：省略前 ${res.promptStartIndex} 层历史，活跃轮次 ${res.activeAiRoundsBefore} → ${res.activeAiRoundsAfter}（总计 ${res.totalAiRounds} 轮 AI，不影响界面显示）。`
        );
      } else {
        toast.info(
          `当前提示词窗口已符合规则（活跃 ${res.activeAiRoundsAfter} 轮 AI，省略前 ${res.promptStartIndex} 层），无需调整。`
        );
      }
      return true;
    } catch (error: any) {
      toast.error(`重算窗口失败：${error?.message || String(error)}`);
      return false;
    }
  }

  async function restoreAll(): Promise<boolean> {
    try {
      const res = await restoreAllHiddenFloors_ACU();
      if (res.restoredCount > 0) {
        if (isTableSnapshotCacheModeActive_ACU()) {
          await invalidateTableSnapshotEpoch_ACU();
        }
        await invalidateExternalWorldbookCacheEpoch_ACU();
      }
      refreshStats();
      if (res.restoredCount > 0) {
        toast.success(`已重置提示词窗口，恢复包含全部 ${res.restoredCount} 层历史消息（不影响界面显示）。`);
      } else {
        toast.info('当前提示词窗口未省略任何历史消息。');
      }
      return true;
    } catch (error: any) {
      toast.error(`恢复显示失败：${error?.message || String(error)}`);
      return false;
    }
  }

  return {
    enabled,
    tableSnapshotEnabled,
    maxAiRounds,
    keepAiRounds,
    idleShrinkMinutes,
    stats,
    snapshotStats,
    refresh,
    refreshStats,
    setEnabled,
    setTableSnapshotEnabled,
    commitMaxAiRounds,
    commitKeepAiRounds,
    commitIdleShrinkMinutes,
    shrinkNow,
    recalculateWindow,
    restoreAll,
  };
}
