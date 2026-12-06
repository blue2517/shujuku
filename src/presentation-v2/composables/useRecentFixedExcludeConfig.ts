/**
 * useRecentFixedExcludeConfig — 剧情推进/向量召回共用的「固定排除最新 N 条」配置读写。
 *
 * 权威字段保存在 globalMeta_ACU.vectorMemoryConfigGlobal.recentFixedExcludeCount 与
 * recentFixedExcludeExpression，无论交火模式是否开启都对剧情推进（$5 与本地直出）生效，
 * 交火启用时也同步用于召回前排除。
 */
import { ref } from 'vue';
import {
  resolveEffectiveRecentExcludeCount_ACU,
  type ResolvedRecentExcludeCount_ACU,
} from '../../service/runtime/dynamic-context-window';
import {
  getCurrentVectorMemoryConfig_ACU,
  updateGlobalVectorMemoryConfigFields_ACU,
} from '../../service/vector/vector-memory-config';
import { defaultVectorMemoryConfig_ACU } from '../../shared/defaults';
import { parseRecentExcludeRule_ACU } from '../../shared/recent-exclude-expression';
import { useToastStore } from '../stores/toast-store';

export function getDefaultRecentFixedExcludeCount(): number {
  const value = Number((defaultVectorMemoryConfig_ACU as any).recentFixedExcludeCount);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 5;
}

export function useRecentFixedExcludeConfig() {
  const toast = useToastStore();
  const recentFixedExcludeCount = ref<number>(getDefaultRecentFixedExcludeCount());
  const recentFixedExcludeInput = ref<string>(String(getDefaultRecentFixedExcludeCount()));
  const resolvedExclude = ref<ResolvedRecentExcludeCount_ACU>({
    count: getDefaultRecentFixedExcludeCount(),
    mode: 'static',
    expression: '',
    activeAiRounds: 0,
  });

  function updateResolvedPreview(config: any): void {
    resolvedExclude.value = resolveEffectiveRecentExcludeCount_ACU(config);
  }

  function refresh(): void {
    const config = getCurrentVectorMemoryConfig_ACU() as any;
    const raw = Number(config?.recentFixedExcludeCount);
    const fallbackCount = Number.isFinite(raw) && raw >= 0
      ? Math.floor(raw)
      : getDefaultRecentFixedExcludeCount();
    const expr = typeof config?.recentFixedExcludeExpression === 'string'
      ? config.recentFixedExcludeExpression.trim()
      : '';

    recentFixedExcludeCount.value = fallbackCount;
    recentFixedExcludeInput.value = expr || String(fallbackCount);
    updateResolvedPreview({
      recentFixedExcludeCount: fallbackCount,
      recentFixedExcludeExpression: expr,
    });
  }

  function preview(raw: number | string): void {
    recentFixedExcludeInput.value = raw == null ? '' : String(raw);
    const parsed = parseRecentExcludeRule_ACU(raw);
    if (parsed.valid && parsed.mode === 'static') {
      recentFixedExcludeCount.value = parsed.count;
    }
  }

  function commit(raw: number | string): void {
    const parsed = parseRecentExcludeRule_ACU(raw);
    if (!parsed.valid) {
      const fallback = getDefaultRecentFixedExcludeCount();
      toast.warning(`固定排除必须是非负整数或含 X 的合法四则运算表达式（如 X-2、X/2-1），已重置为默认值 ${fallback}。`);
      recentFixedExcludeCount.value = fallback;
      recentFixedExcludeInput.value = String(fallback);
      const result = updateGlobalVectorMemoryConfigFields_ACU({
        recentFixedExcludeCount: fallback,
        recentFixedExcludeExpression: '',
      });
      if (!result.ok) {
        toast.error(result.message || '保存失败。');
      }
      updateResolvedPreview({
        recentFixedExcludeCount: fallback,
        recentFixedExcludeExpression: '',
      });
      return;
    }

    if (parsed.mode === 'dynamic') {
      recentFixedExcludeInput.value = parsed.normalizedText;
      const result = updateGlobalVectorMemoryConfigFields_ACU({
        recentFixedExcludeExpression: parsed.normalizedText,
      });
      if (!result.ok) {
        toast.error(result.message || '保存失败。');
      }
      updateResolvedPreview({
        recentFixedExcludeCount: recentFixedExcludeCount.value,
        recentFixedExcludeExpression: parsed.normalizedText,
      });
      return;
    }

    recentFixedExcludeCount.value = parsed.count;
    recentFixedExcludeInput.value = String(parsed.count);
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      recentFixedExcludeCount: parsed.count,
      recentFixedExcludeExpression: '',
    });
    if (!result.ok) {
      toast.error(result.message || '保存失败。');
    }
    updateResolvedPreview({
      recentFixedExcludeCount: parsed.count,
      recentFixedExcludeExpression: '',
    });
  }

  return {
    recentFixedExcludeCount,
    recentFixedExcludeInput,
    resolvedExclude,
    refresh,
    preview,
    commit,
  };
}
