/**
 * useRecentFixedExcludeConfig — 剧情推进/向量召回共用的「固定排除最新 N 条 / 跟随活跃窗口排除」配置读写。
 *
 * 权威字段保存在 globalMeta_ACU.vectorMemoryConfigGlobal.recentFixedExcludeCount、
 * recentFixedExcludeExpression 与 recentExcludeFollowActiveWindow，
 * 无论交火模式是否开启都对剧情推进（$5、本地直出与 <recall> 编码过滤）生效，
 * 交火启用时也同步用于召回前排除。
 */
import { computed, ref } from 'vue';
import {
  resolveActiveWindowExcludedChronicleCodes_ACU,
  type ActiveWindowChronicleExclusionResult_ACU,
} from '../../service/runtime/active-window-chronicle-exclude';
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

function formatCodePreviewList(codes: string[]): string {
  if (codes.length <= 6) return codes.join('、');
  return `${codes[0]} ~ ${codes[codes.length - 1]}`;
}

export function useRecentFixedExcludeConfig() {
  const toast = useToastStore();
  const recentFixedExcludeCount = ref<number>(getDefaultRecentFixedExcludeCount());
  const recentFixedExcludeInput = ref<string>(String(getDefaultRecentFixedExcludeCount()));
  const followActiveWindow = ref<boolean>(false);
  const activeWindowExcludePreview = ref<ActiveWindowChronicleExclusionResult_ACU | null>(null);
  const resolvedExclude = ref<ResolvedRecentExcludeCount_ACU>({
    count: getDefaultRecentFixedExcludeCount(),
    mode: 'static',
    expression: '',
    activeAiRounds: 0,
  });

  let previewSeq = 0;

  const activeWindowPreviewText = computed<string>(() => {
    if (!followActiveWindow.value) return '';
    const info = activeWindowExcludePreview.value;
    if (!info) return '正在计算当前活跃窗口内的纪要范围…';
    if (!info.active) {
      return '当前聊天无 V2 帧历史，将回退使用下方手动排除规则';
    }
    const anchorPart = `锚点第 ${info.windowStartIndex} 层，活跃 ${info.activeAiRounds} 轮 AI`;
    if (info.excludedCodes.length > 0) {
      return `已跟随活跃窗口（${anchorPart}）：自动排除窗口内 ${info.excludedCodes.length} 条纪要（${formatCodePreviewList(info.excludedCodes)}），剩余 ${info.preWindowCodeCount} 条可召回`;
    }
    return `已跟随活跃窗口（${anchorPart}）：窗口内暂无新增纪要，当前 ${info.preWindowCodeCount} 条均可召回`;
  });

  function updateResolvedPreview(config: any): void {
    resolvedExclude.value = resolveEffectiveRecentExcludeCount_ACU(config);
  }

  function refreshActiveWindowPreview(enabled: boolean): void {
    const seq = ++previewSeq;
    if (!enabled) {
      activeWindowExcludePreview.value = null;
      return;
    }
    void resolveActiveWindowExcludedChronicleCodes_ACU({
      configInput: { recentExcludeFollowActiveWindow: true },
    })
      .then((result) => {
        if (seq !== previewSeq) return;
        activeWindowExcludePreview.value = result;
      })
      .catch(() => {
        if (seq !== previewSeq) return;
        activeWindowExcludePreview.value = null;
      });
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
    const follow = config?.recentExcludeFollowActiveWindow === true;

    recentFixedExcludeCount.value = fallbackCount;
    recentFixedExcludeInput.value = expr || String(fallbackCount);
    followActiveWindow.value = follow;
    updateResolvedPreview({
      recentFixedExcludeCount: fallbackCount,
      recentFixedExcludeExpression: expr,
    });
    refreshActiveWindowPreview(follow);
  }

  function setFollowActiveWindow(enabled: boolean): void {
    const next = enabled === true;
    followActiveWindow.value = next;
    const result = updateGlobalVectorMemoryConfigFields_ACU({
      recentExcludeFollowActiveWindow: next,
    });
    if (!result.ok) {
      toast.error(result.message || '保存失败。');
    }
    refreshActiveWindowPreview(next);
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
    followActiveWindow,
    activeWindowExcludePreview,
    activeWindowPreviewText,
    resolvedExclude,
    refresh,
    setFollowActiveWindow,
    preview,
    commit,
  };
}
