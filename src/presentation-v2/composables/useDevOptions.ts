/**
 * useDevOptions — 运行日志 Warn 采集开关的 composable 封装
 */
import { storeToRefs } from 'pinia';
import { useDevOptionsStore } from '../stores/dev-options-store';

export function useDevOptions() {
  const store = useDevOptionsStore();
  const { warnLogEnabled } = storeToRefs(store);
  return {
    warnLogEnabled,
    setWarnLogEnabled: (enabled: boolean) => store.setWarnLogEnabled(enabled),
    refresh: () => store.refresh(),
  };
}
