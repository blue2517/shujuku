/**
 * router-store.test — pageRegistry 行为、可见性过滤、持久化、close 行为
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'acu_v2_ui_state';

type RouterStoreModule = typeof import('../../../src/presentation-v2/stores/router-store');
type PageRegistryModule = typeof import('../../../src/presentation-v2/router/page-registry');
type RootShellModule = typeof import('../../../src/presentation-v2/stores/root-shell-store');
type PiniaModule = typeof import('pinia');

async function freshImport(): Promise<{
  router: RouterStoreModule;
  registry: PageRegistryModule;
  rootShell: RootShellModule;
  pinia: PiniaModule;
}> {
  vi.resetModules();
  const pinia = await import('pinia');
  const router = await import('../../../src/presentation-v2/stores/router-store');
  const registry = await import('../../../src/presentation-v2/router/page-registry');
  const rootShell = await import('../../../src/presentation-v2/stores/root-shell-store');
  return { router, registry, rootShell, pinia };
}

function persistRoute(activePageId: string): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    router: { activePageId },
  }));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe('router-store · pageRegistry 基线', () => {
  it('注册表恰好 11 项，分布于 4 分组', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    expect(r.pageRegistry.length).toBe(11);
    const byGroup = r.pageRegistry.reduce<Record<string, number>>((acc, p) => {
      acc[p.group] = (acc[p.group] || 0) + 1;
      return acc;
    }, {});
    expect(byGroup).toEqual({
      overview: 1,
      config: 5,
      feature: 3,
      tool: 2,
    });
  });

  it('一级页名称与分组顺序符合手动触发 / 配置归属', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();

    expect(r.pageRegistry.map(p => [p.id, p.title, p.group])).toEqual([
      ['dashboard', '仪表盘', 'overview'],
      ['form-fill', '填表工作台', 'config'],
      ['table', '填表规则', 'config'],
      ['plot', '剧情推进', 'config'],
      ['agent', 'Agent', 'config'],
      ['api', 'API', 'config'],
      ['vector-index', '交火模式', 'feature'],
      ['worldbook-cache', '世界书缓存', 'feature'],
      ['content-replace', '正文替换', 'feature'],
      ['data-mgmt', '数据管理', 'tool'],
      ['advanced-tools', '高级工具', 'tool'],
    ]);
  });
});

describe('router-store · 默认可见性', () => {
  it('正文替换默认隐藏（featureGate 未开）', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    const ids = r.visiblePages.map(p => p.id);
    expect(ids).not.toContain('basic-config');
    expect(ids).not.toContain('developer');
    expect(ids).not.toContain('content-replace');
  });

  it('高级工具始终可见，SQL 可用性由页内面板处理', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    expect(r.visiblePages.map(p => p.id)).toContain('advanced-tools');
    expect(r.visiblePages.map(p => p.id)).not.toContain('sql-console');
    expect(r.visiblePages.map(p => p.id)).not.toContain('log-viewer');
    r.setSqliteMode(true);
    expect(r.visiblePages.map(p => p.id)).toContain('advanced-tools');
    r.setSqliteMode(false);
    expect(r.visiblePages.map(p => p.id)).toContain('advanced-tools');
  });

  it('初始化时从当前 settings 读取 SQLite 模式，但不再影响高级工具可见性', async () => {
    const m = await freshImport();
    const state = await import('../../../src/service/runtime/state-manager');
    state._set_settings_ACU({ ...state.settings_ACU, storageMode: 'sqlite' });
    m.pinia.setActivePinia(m.pinia.createPinia());

    const r = m.router.useRouterStore();

    expect(r.isSqliteMode).toBe(true);
    expect(r.visiblePages.map(p => p.id)).toContain('advanced-tools');
  });

  it('正文替换 featureGate 打开后出现在可见列表', async () => {
    const m = await freshImport();
    const state = await import('../../../src/service/runtime/state-manager');
    state._set_settings_ACU({
      ...state.settings_ACU,
      plotSettings: {
        ...(state.settings_ACU.plotSettings || {}),
        loopSettings: {
          ...(state.settings_ACU.plotSettings?.loopSettings || {}),
          maxRetries: m.registry.CONTENT_REPLACE_UNLOCK_MAX_RETRIES,
        },
      },
    });
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    r.setFeatureGate(m.registry.FEATURE_GATE_CONTENT_REPLACE, true);
    expect(r.visiblePages.map(p => p.id)).toContain('content-replace');
    expect(state.settings_ACU.contentOptimizationSettings?.enabled).toBe(true);
  });

  it('初始化时 maxRetries=49 但开关未开，仍隐藏正文替换页', async () => {
    const m = await freshImport();
    const state = await import('../../../src/service/runtime/state-manager');
    state._set_settings_ACU({
      ...state.settings_ACU,
      contentOptimizationSettings: {
        ...(state.settings_ACU.contentOptimizationSettings || {}),
        enabled: false,
      },
      plotSettings: {
        ...(state.settings_ACU.plotSettings || {}),
        loopSettings: {
          ...(state.settings_ACU.plotSettings?.loopSettings || {}),
          maxRetries: m.registry.CONTENT_REPLACE_UNLOCK_MAX_RETRIES,
        },
      },
    });
    m.pinia.setActivePinia(m.pinia.createPinia());

    const r = m.router.useRouterStore();

    expect(r.visiblePages.map(p => p.id)).not.toContain('content-replace');
    expect(state.settings_ACU.contentOptimizationSettings?.enabled).toBe(false);
  });

  it('初始化时 maxRetries=49 且正文替换开关用户偏好为开，显示正文替换页', async () => {
    const m = await freshImport();
    const state = await import('../../../src/service/runtime/state-manager');
    state._set_settings_ACU({
      ...state.settings_ACU,
      contentOptimizationSettings: {
        ...(state.settings_ACU.contentOptimizationSettings || {}),
        enabled: true,
        enabledSwitchTouched: true,
        enabledPreference: true,
      },
      plotSettings: {
        ...(state.settings_ACU.plotSettings || {}),
        loopSettings: {
          ...(state.settings_ACU.plotSettings?.loopSettings || {}),
          maxRetries: m.registry.CONTENT_REPLACE_UNLOCK_MAX_RETRIES,
        },
      },
    });
    m.pinia.setActivePinia(m.pinia.createPinia());

    const r = m.router.useRouterStore();

    expect(r.visiblePages.map(p => p.id)).toContain('content-replace');
    expect(state.settings_ACU.contentOptimizationSettings?.enabled).toBe(true);
  });

  it('初始化时非 49 会隐藏正文替换页并自动禁用旧 enabled 状态', async () => {
    const m = await freshImport();
    const state = await import('../../../src/service/runtime/state-manager');
    state._set_settings_ACU({
      ...state.settings_ACU,
      contentOptimizationSettings: {
        ...(state.settings_ACU.contentOptimizationSettings || {}),
        enabled: true,
      },
      plotSettings: {
        ...(state.settings_ACU.plotSettings || {}),
        loopSettings: {
          ...(state.settings_ACU.plotSettings?.loopSettings || {}),
          maxRetries: 3,
        },
      },
    });
    m.pinia.setActivePinia(m.pinia.createPinia());

    const r = m.router.useRouterStore();

    expect(r.visiblePages.map(p => p.id)).not.toContain('content-replace');
    expect(state.settings_ACU.contentOptimizationSettings?.enabled).toBe(false);
  });

  it('visiblePagesByGroup 在默认状态下：overview=1 / config=5 / feature=1 / tool=2', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    expect(r.visiblePagesByGroup.overview.length).toBe(1);
    expect(r.visiblePagesByGroup.config.length).toBe(5);
    expect(r.visiblePagesByGroup.feature.length).toBe(1); // 世界书缓存
    expect(r.visiblePagesByGroup.tool.length).toBe(2); // 数据管理 + 高级工具
  });

  it('交火模式关闭时功能分组仅保留世界书缓存', async () => {
    const m = await freshImport();
    const state = await import('../../../src/service/runtime/state-manager');
    state._set_settings_ACU({
      ...state.settings_ACU,
      summaryVectorIndexModeDefault: false,
      plotSettings: {
        ...(state.settings_ACU.plotSettings || {}),
        loopSettings: {
          ...(state.settings_ACU.plotSettings?.loopSettings || {}),
          maxRetries: 3,
        },
      },
      contentOptimizationSettings: {
        ...(state.settings_ACU.contentOptimizationSettings || {}),
        enabled: false,
      },
    });
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();

    expect(r.visiblePagesByGroup.feature.map(p => p.id)).toEqual(['worldbook-cache']);
    expect(r.visiblePages.map(p => p.id)).not.toContain('vector-index');
  });
});

describe('router-store · 切页 + 持久化', () => {
  it('未持久化时默认页是 dashboard', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    expect(r.activePageId).toBe('dashboard');
  });

  it('旧基础配置或开发者路由会回落到 dashboard', async () => {
    persistRoute('basic-config');
    let m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    expect(m.router.useRouterStore().activePageId).toBe('dashboard');

    persistRoute('developer');
    m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    expect(m.router.useRouterStore().activePageId).toBe('dashboard');
  });

  it('localStorage 中已有合法 id 时使用持久化值', async () => {
    persistRoute('plot');
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    expect(r.activePageId).toBe('plot');
  });

  it('旧 SQL 控制台持久化路由会迁移到高级工具', async () => {
    persistRoute('sql-console');
    const m = await freshImport();
    const state = await import('../../../src/service/runtime/state-manager');
    state._set_settings_ACU({ ...state.settings_ACU, storageMode: 'sqlite' });
    m.pinia.setActivePinia(m.pinia.createPinia());

    const r = m.router.useRouterStore();

    expect(r.activePageId).toBe('advanced-tools');
  });

  it('旧运行日志持久化路由会迁移到高级工具', async () => {
    persistRoute('log-viewer');
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    expect(r.activePageId).toBe('advanced-tools');
  });

  it('未知 id 落回默认页', async () => {
    persistRoute('no-such-page');
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    expect(r.activePageId).toBe('dashboard');
  });

  it('setActivePage 写入 localStorage', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    r.setActivePage('worldbook-cache');
    expect(r.activePageId).toBe('worldbook-cache');
    const persisted = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(persisted.router.activePageId).toBe('worldbook-cache');
  });

  it('剧情推进与交火模式按功能开关控制一级页可见性', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();

    expect(r.visiblePagesByGroup.config.map(p => p.id)).toContain('plot');
    expect(r.visiblePagesByGroup.feature.map(p => p.id)).toEqual(['worldbook-cache']);
    expect(r.visiblePages.map(p => p.id)).not.toContain('vector-index');

    r.setFeatureGate(m.registry.FEATURE_GATE_PLOT, false);
    expect(r.visiblePages.map(p => p.id)).not.toContain('plot');
    r.setActivePage('plot');
    expect(r.activePageId).toBe('dashboard');

    r.setFeatureGate(m.registry.FEATURE_GATE_VECTOR_INDEX, true);
    expect(r.visiblePages.map(p => p.id)).toContain('vector-index');
  });

  it('setActivePage 拒绝切到不可见页', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    r.setActivePage('advanced-tools');
    expect(r.activePageId).toBe('advanced-tools');
    r.setActivePage('sql-console');
    expect(r.activePageId).toBe('advanced-tools'); // 旧 id 兼容迁移
  });

  it('切换 SQLite 模式不会让高级工具页变成不可见', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const r = m.router.useRouterStore();
    r.setSqliteMode(true);
    r.setActivePage('advanced-tools');
    expect(r.activePageId).toBe('advanced-tools');
    r.setSqliteMode(false);
    expect(r.activePageId).toBe('advanced-tools');
  });

});

describe('root-shell-store · close 行为（P0-6）', () => {
  it('requestOpenRefresh 累加打开刷新 tick', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const shell = m.rootShell.useRootShellStore();
    expect(shell.openRefreshTick).toBe(0);
    shell.requestOpenRefresh();
    shell.requestOpenRefresh();
    expect(shell.openRefreshTick).toBe(2);
  });

  it('requestScrollReset 累加 tick', async () => {
    const m = await freshImport();
    m.pinia.setActivePinia(m.pinia.createPinia());
    const shell = m.rootShell.useRootShellStore();
    expect(shell.scrollResetTick).toBe(0);
    shell.requestScrollReset();
    shell.requestScrollReset();
    expect(shell.scrollResetTick).toBe(2);
  });
});
