/**
 * dev-options-store — 运行日志 Warn 采集开关的共享 store
 *
 * 沿用 acu_v2_ui_state.devOptions 持久化分区，保证 shared/v2-ui-state.ts 与
 * shared/log-buffer.ts 在挂载前后读写同一配置项。
 */
import { defineStore } from 'pinia';
import { setWarnLogEnabled as applyWarnLogEnabled } from '../../shared/log-buffer';
import { readSection, writeSection } from './persistence';

const SECTION_KEY = 'devOptions';

export interface DevOptionsState {
  /** WARN 日志是否输出并写入运行日志。默认关闭。 */
  warnLogEnabled: boolean;
}

interface PersistedShape {
  warnLogEnabled?: unknown;
}

function loadFromStorage(): DevOptionsState {
  const raw = readSection<PersistedShape>(SECTION_KEY) ?? {};
  return {
    warnLogEnabled: raw.warnLogEnabled === true,
  };
}

function persist(state: DevOptionsState): void {
  writeSection(SECTION_KEY, {
    warnLogEnabled: state.warnLogEnabled,
  });
}

export const useDevOptionsStore = defineStore('acu-v2-dev-options', {
  state: (): DevOptionsState => {
    const state = loadFromStorage();
    applyWarnLogEnabled(state.warnLogEnabled);
    return state;
  },
  actions: {
    setWarnLogEnabled(enabled: boolean): void {
      this.warnLogEnabled = !!enabled;
      applyWarnLogEnabled(this.warnLogEnabled);
      persist(this.$state);
    },
    refresh(): void {
      const next = loadFromStorage();
      this.warnLogEnabled = next.warnLogEnabled;
      applyWarnLogEnabled(this.warnLogEnabled);
    },
  },
});
