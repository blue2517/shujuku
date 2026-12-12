/**
 * useExternalWorldbookCacheConfig — 外部世界书记忆优化管理（锁存与增量召回）配置与状态读写。
 */
import { computed, ref } from 'vue';
import {
  EXTERNAL_WORLDBOOK_CACHE_POSITION_KEYS_ACU,
  type ExternalWorldbookCachePositionKey_ACU,
  getCurrentVectorMemoryConfig_ACU,
  normalizeExternalWorldbookManagedPositions_ACU,
  updateGlobalVectorMemoryConfigFields_ACU,
} from '../../service/vector/vector-memory-config';
import {
  getExternalWorldbookCacheStats_ACU,
  invalidateExternalWorldbookCacheEpoch_ACU,
  type ExternalWorldbookCacheStats_ACU,
} from '../../service/runtime/external-worldbook-cache';
import { useRouterStore } from '../stores/router-store';
import { useToastStore } from '../stores/toast-store';

export interface ExternalWorldbookPositionOption_ACU {
  key: ExternalWorldbookCachePositionKey_ACU;
  label: string;
  badge: string;
  description: string;
}

export const EXTERNAL_WORLDBOOK_POSITION_OPTIONS_ACU: readonly ExternalWorldbookPositionOption_ACU[] = Object.freeze([
  { key: 'before', label: '角色定义前', badge: '↑Char', description: '世界书前（常用于全局设定、人物/同人背景资料）' },
  { key: 'after', label: '角色定义后', badge: '↓Char', description: '后置世界书（若放了需实时更新的内容，请保持不选）' },
  { key: 'EMTop', label: '示例消息前', badge: '↑EM', description: '对话示例上方插入的世界书条目' },
  { key: 'EMBottom', label: '示例消息后', badge: '↓EM', description: '对话示例下方插入的世界书条目' },
  { key: 'ANTop', label: '作者注释前', badge: '↑AT', description: '作者注释之前插入的世界书条目' },
  { key: 'ANBottom', label: '作者注释后', badge: '↓AT', description: '作者注释之后插入的世界书条目' },
  { key: 'atDepth', label: '指定深度（按阈值过滤）', badge: '@D', description: '仅纳入 depth ≥ 阈值的靠前条目，更小深度保持实时更新' },
  { key: 'outlet', label: '出口（Outlet）', badge: 'Outlet', description: '通过命名出口注入的外部世界书条目' },
]);

function parseWorldListText(raw: string): string[] {
  return [...new Set(
    String(raw || '')
      .split(/[,，\n\r]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )];
}

function formatWorldListText(list: unknown): string {
  if (!Array.isArray(list)) return '';
  return list.map((item) => String(item ?? '').trim()).filter(Boolean).join(', ');
}

export function useExternalWorldbookCacheConfig() {
  const toast = useToastStore();
  const router = useRouterStore();

  const dynamicWindowEnabled = ref<boolean>(false);
  const enabled = ref<boolean>(false);
  const managedPositions = ref<ExternalWorldbookCachePositionKey_ACU[]>([]);
  const atDepthMin = ref<number>(1000);
  const excludedWorldsText = ref<string>('');
  const stats = ref<ExternalWorldbookCacheStats_ACU>({
    active: false,
    dynamicWindowEnabled: false,
    featureEnabled: false,
    managedPositionCount: 0,
    initialized: false,
    anchorPromptStartIndex: 0,
    latchedEntryCount: 0,
    floorRecallCount: 0,
    recalledEntryCount: 0,
    latchedEntryPreviews: [],
    floorRecallPreviews: [],
  });

  const isAtDepthSelected = computed<boolean>(() => managedPositions.value.includes('atDepth'));
  const canConfigure = computed<boolean>(() => dynamicWindowEnabled.value && enabled.value);

  function refreshStats(): void {
    stats.value = getExternalWorldbookCacheStats_ACU();
  }

  function refresh(): void {
    const config = getCurrentVectorMemoryConfig_ACU() as any;
    dynamicWindowEnabled.value = config?.dynamicContextWindowEnabled === true;
    enabled.value = config?.externalWorldbookCacheEnabled === true;
    managedPositions.value = normalizeExternalWorldbookManagedPositions_ACU(config?.externalWorldbookCacheManagedPositions);
    atDepthMin.value = Math.max(0, Math.floor(Number(config?.externalWorldbookCacheAtDepthMin ?? 1000) || 0));
    excludedWorldsText.value = formatWorldListText(config?.externalWorldbookCacheExcludedWorlds);
    refreshStats();
  }

  async function setEnabled(val: boolean): Promise<void> {
    const prev = enabled.value;
    const next = val === true;
    enabled.value = next;
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      externalWorldbookCacheEnabled: next,
    });
    if (!result.ok) {
      enabled.value = prev;
      toast.error(result.message || '保存失败。');
      return;
    }

    await invalidateExternalWorldbookCacheEpoch_ACU();
    refresh();
    if (next && dynamicWindowEnabled.value) {
      if (managedPositions.value.length === 0) {
        toast.info('已开启世界书记忆优化管理，请勾选需要纳入管理的插入位置（未勾选的位置保持实时生效）。');
      } else {
        toast.success('已开启世界书记忆优化管理，将在下次生成时按当前勾选位置锁存快照。');
      }
    } else if (!next && prev) {
      toast.success('已关闭世界书记忆优化管理，所有非数据库世界书恢复原生实时生效。');
    }
  }

  async function togglePosition(posKey: ExternalWorldbookCachePositionKey_ACU, checked: boolean): Promise<void> {
    if (!EXTERNAL_WORLDBOOK_CACHE_POSITION_KEYS_ACU.includes(posKey)) return;
    const prev = [...managedPositions.value];
    const nextSet = new Set<ExternalWorldbookCachePositionKey_ACU>(prev);
    if (checked) {
      nextSet.add(posKey);
    } else {
      nextSet.delete(posKey);
    }
    const next = EXTERNAL_WORLDBOOK_CACHE_POSITION_KEYS_ACU.filter((k) => nextSet.has(k));
    managedPositions.value = next;

    const result = updateGlobalVectorMemoryConfigFields_ACU({
      externalWorldbookCacheManagedPositions: next,
    });
    if (!result.ok) {
      managedPositions.value = prev;
      toast.error(result.message || '保存失败。');
      return;
    }

    await invalidateExternalWorldbookCacheEpoch_ACU();
    refreshStats();
  }

  async function commitAtDepthMin(raw: string | number): Promise<void> {
    const parsed = Math.floor(Number(raw));
    if (!Number.isFinite(parsed) || parsed < 0) {
      toast.warning('深度阈值必须是大于等于 0 的整数。');
      refresh();
      return;
    }
    if (parsed === atDepthMin.value) return;

    const prev = atDepthMin.value;
    atDepthMin.value = parsed;
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      externalWorldbookCacheAtDepthMin: parsed,
    });
    if (!result.ok) {
      atDepthMin.value = prev;
      toast.error(result.message || '保存失败。');
      return;
    }

    await invalidateExternalWorldbookCacheEpoch_ACU();
    refreshStats();
    toast.success(`已更新 @D 深度阈值为 ≥ ${parsed}，下次生成将重新锁存外部世界书快照。`);
  }

  async function commitExcludedWorlds(raw: string): Promise<void> {
    const parsed = parseWorldListText(raw);
    const prevText = excludedWorldsText.value;
    excludedWorldsText.value = parsed.join(', ');
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      externalWorldbookCacheExcludedWorlds: parsed,
    });
    if (!result.ok) {
      excludedWorldsText.value = prevText;
      toast.error(result.message || '保存失败。');
      return;
    }

    await invalidateExternalWorldbookCacheEpoch_ACU();
    refreshStats();
  }

  async function resetEpoch(): Promise<void> {
    try {
      const removed = await invalidateExternalWorldbookCacheEpoch_ACU();
      refreshStats();
      if (removed) {
        toast.success('已清空外部世界书当前周期锁存状态，将在下次生成时重新锁存。');
      } else {
        toast.info('当前暂无已锁存的外部世界书状态。');
      }
    } catch (error: any) {
      toast.error(`清空锁存状态失败：${error?.message || String(error)}`);
    }
  }

  function goToPlotPage(): void {
    router.setActivePage('plot');
  }

  return {
    dynamicWindowEnabled,
    enabled,
    managedPositions,
    atDepthMin,
    excludedWorldsText,
    stats,
    isAtDepthSelected,
    canConfigure,
    positionOptions: EXTERNAL_WORLDBOOK_POSITION_OPTIONS_ACU,
    refresh,
    refreshStats,
    setEnabled,
    togglePosition,
    commitAtDepthMin,
    commitExcludedWorlds,
    resetEpoch,
    goToPlotPage,
  };
}
