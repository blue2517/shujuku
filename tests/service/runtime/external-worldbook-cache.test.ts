import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  chat: [] as any[],
  chatMetadata: {} as Record<string, any>,
  liveContextChatMetadata: null as Record<string, any> | null,
  chatId: 'chat-ext-wb-1',
  saveMetadata: vi.fn(),
  saveChat: vi.fn(),
  tableData: {} as Record<string, any>,
  vectorConfig: {
    dynamicContextWindowEnabled: true,
    dynamicContextWindowMaxAiRounds: 15,
    dynamicContextWindowKeepAiRounds: 5,
    dynamicContextWindowIdleShrinkMinutes: 120,
    dynamicContextWindowTableSnapshotEnabled: false,
    externalWorldbookCacheEnabled: true,
    externalWorldbookCacheManagedPositions: ['before', 'atDepth'],
    externalWorldbookCacheAtDepthMin: 1000,
    externalWorldbookCacheExcludedWorlds: [] as string[],
  } as Record<string, any>,
  recallSnapshot: null as any,
}));

vi.mock('../../../src/shared/host-api', () => ({
  SillyTavern_API_ACU: {
    get chat() {
      return mocks.chat;
    },
    get chatId() {
      return mocks.chatId;
    },
    get chatMetadata() {
      return mocks.chatMetadata;
    },
    getContext: () => ({
      chatId: mocks.chatId,
      chatMetadata: mocks.liveContextChatMetadata ?? mocks.chatMetadata,
    }),
    saveMetadata: (...args: any[]) => mocks.saveMetadata(...args),
    saveChat: (...args: any[]) => mocks.saveChat(...args),
  },
}));

vi.mock('../../../src/service/vector/vector-memory-config', () => ({
  getCurrentVectorMemoryConfig_ACU: () => mocks.vectorConfig,
  isTableSnapshotCacheModeActive_ACU: (cfg?: any) => {
    const c = cfg ?? mocks.vectorConfig;
    return c?.dynamicContextWindowEnabled === true && c?.dynamicContextWindowTableSnapshotEnabled === true;
  },
}));

vi.mock('../../../src/service/vector/summary-vector-recall-cache', () => ({
  getLatestSummaryVectorRecallSnapshot_ACU: () => mocks.recallSnapshot,
}));

vi.mock('../../../src/service/runtime/state-manager', () => ({
  currentChatFileIdentifier_ACU: 'chat-ext-wb-1',
  get currentJsonTableData_ACU() {
    return mocks.tableData;
  },
  settings_ACU: { plotSettings: {} },
  getCurrentIsolationKey_ACU: () => '',
  isQuietLikeGeneration_ACU: (type: any, params: any) =>
    type === 'quiet' || (typeof params?.quiet_prompt === 'string' && params.quiet_prompt.trim().length > 0),
}));

vi.mock('../../../src/service/flight-mode/flight-mode-state', () => ({
  getCurrentFlightModeState_ACU: () => ({ enabled: false, hiddenRowIds: [] }),
}));

vi.mock('../../../src/service/table/storage-mode', () => ({
  isSqliteMode: () => false,
}));

vi.mock('../../../src/service/template/chat-scope', () => ({
  getSortedSheetKeys_ACU: (data: Record<string, any>) => Object.keys(data || {}).filter((k) => k.startsWith('sheet_')),
}));

import {
  __resetDynamicContextWindowStateForTests_ACU,
  setDynamicContextWindowPromptStartIndex_ACU,
} from '../../../src/service/runtime/dynamic-context-window';
import {
  __resetExternalWorldbookCacheStateForTests_ACU,
  armExternalWorldbookPromptPass_ACU,
  EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU,
  getExternalWorldbookCacheStats_ACU,
  handleExternalWorldbookScanDone_ACU,
  invalidateExternalWorldbookCacheEpoch_ACU,
  isExternalWorldbookCacheActive_ACU,
  isExternalWorldbookEntryManaged_ACU,
  prepareExternalWorldbookPassContext_ACU,
  pruneExternalWorldbookRecallsForChat_ACU,
} from '../../../src/service/runtime/external-worldbook-cache';
import {
  __resetTableSnapshotCacheStateForTests_ACU,
  ACU_RECALL_END_TAG_ACU,
  ACU_RECALL_START_TAG_ACU,
  applyTableSnapshotToPromptMessages_ACU,
  armTableSnapshotPromptPass_ACU,
  collectIncrementalRecallBeforeGeneration_ACU,
  refreshTableSnapshotEpoch_ACU,
} from '../../../src/service/runtime/table-snapshot-cache';

function makeEntry(overrides: Record<string, any>) {
  return {
    world: '角色卡世界书',
    uid: 1,
    comment: '默认条目',
    position: 0, // before_char
    depth: 4,
    role: 0,
    order: 100,
    constant: false,
    content: '默认内容',
    ...overrides,
  };
}

function makeEntriesMap(entries: Array<Record<string, any>>): Map<string, any> {
  const map = new Map<string, any>();
  for (const e of entries) {
    map.set(`${e.world}.${e.uid}`, { ...e });
  }
  return map;
}

describe('external-worldbook-cache', () => {
  beforeEach(async () => {
    mocks.chat = [
      { is_user: false, is_system: false, mes: '开场白。', send_date: 't0' },
      { is_user: true, is_system: false, mes: '第一轮用户输入。', send_date: 't1' },
    ];
    mocks.chatMetadata = {};
    mocks.chatId = 'chat-ext-wb-1';
    mocks.saveMetadata.mockClear();
    mocks.recallSnapshot = null;
    mocks.tableData = {
      mate: { type: 'chatSheets', version: 2 },
      sheet_chars: {
        uid: 'sheet_chars',
        name: '重要角色表',
        content: [
          ['row_id', '姓名', '简介'],
          ['c1', '叶青羽', '隐世炼丹师'],
        ],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '姓名',
        },
      },
    };
    mocks.vectorConfig = {
      dynamicContextWindowEnabled: true,
      dynamicContextWindowMaxAiRounds: 15,
      dynamicContextWindowKeepAiRounds: 5,
      dynamicContextWindowIdleShrinkMinutes: 120,
      dynamicContextWindowTableSnapshotEnabled: false,
      externalWorldbookCacheEnabled: true,
      externalWorldbookCacheManagedPositions: ['before', 'atDepth'],
      externalWorldbookCacheAtDepthMin: 1000,
      externalWorldbookCacheExcludedWorlds: [],
    };
    __resetDynamicContextWindowStateForTests_ACU();
    __resetTableSnapshotCacheStateForTests_ACU();
    __resetExternalWorldbookCacheStateForTests_ACU();
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-ext-wb-1');
  });

  it('enforces activation gates, position filters, depth >= threshold, excluded worlds, and ACU entry exclusion', () => {
    expect(isExternalWorldbookCacheActive_ACU()).toBe(true);

    // Requires dynamicContextWindowEnabled
    expect(isExternalWorldbookCacheActive_ACU({ ...mocks.vectorConfig, dynamicContextWindowEnabled: false })).toBe(false);
    // Requires externalWorldbookCacheEnabled
    expect(isExternalWorldbookCacheActive_ACU({ ...mocks.vectorConfig, externalWorldbookCacheEnabled: false })).toBe(false);
    // Requires at least one managed position selected
    expect(isExternalWorldbookCacheActive_ACU({ ...mocks.vectorConfig, externalWorldbookCacheManagedPositions: [] })).toBe(false);

    // before (0) is managed; after (1, 后置世界书) is NOT managed
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ position: 0 }))).toBe(true);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ position: 1 }))).toBe(false);

    // @D depth >= 1000 is managed; depth < 1000 is NOT managed
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ position: 4, depth: 1000 }))).toBe(true);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ position: 4, depth: 10000 }))).toBe(true);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ position: 4, depth: 999 }))).toBe(false);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ position: 4, depth: 4 }))).toBe(false);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ position: 4, depth: 0 }))).toBe(false);

    // ACU own generated entries are always excluded
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ comment: 'TavernDB-ACU-ReadableDataTable', position: 0 }))).toBe(false);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ comment: 'ACU-[tag]-TavernDB-ACU-CustomExport-纪要表', position: 0 }))).toBe(false);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ comment: '重要人物条目-苏清寒', position: 0 }))).toBe(false);

    // Excluded worldbook name is ignored even in managed position
    const cfgWithExcl = { ...mocks.vectorConfig, externalWorldbookCacheExcludedWorlds: ['实时状态栏'] };
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ world: '实时状态栏', position: 0 }), cfgWithExcl)).toBe(false);
    expect(isExternalWorldbookEntryManaged_ACU(makeEntry({ world: '角色卡世界书', position: 0 }), cfgWithExcl)).toBe(true);
  });

  it('latches managed entries on Turn 1, freezes edits/deletions, redirects newly triggered & newly added extension entries to acu_recall, and leaves unmanaged positions live', async () => {
    // ── Turn 1: Epoch Latch ──
    const entryBefore = makeEntry({ world: '角色卡世界书', uid: 10, comment: '世界观设定', position: 0, order: 100, constant: true, content: '世界观 V1' });
    const entryHighDepth = makeEntry({ world: '角色卡世界书', uid: 11, comment: '主角背景', position: 4, depth: 1500, order: 110, content: '主角背景 V1' });
    const entryAfterLive = makeEntry({ world: '后置状态世界书', uid: 20, comment: '实时后置规则', position: 1, order: 50, content: '后置实时 V1' });
    const entryLowDepthLive = makeEntry({ world: '状态栏世界书', uid: 21, comment: '浅深度状态', position: 4, depth: 4, order: 50, content: '浅深度实时 V1' });

    const turn1Map = makeEntriesMap([entryBefore, entryHighDepth, entryAfterLive, entryLowDepthLive]);
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[1].mes });

    // Intermediate scan loop (next !== 0) is ignored
    const midRes = await handleExternalWorldbookScanDone_ACU({ state: { next: 1 }, activated: { entries: turn1Map } });
    expect(midRes.action).toBe('skipped');
    expect(midRes.reason).toBe('scan_not_finished');

    // Final scan loop (next === 0) latches managed entries
    const latchRes = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: turn1Map } });
    expect(latchRes.action).toBe('latched');
    expect(latchRes.latchedCount).toBe(2); // ONLY entryBefore + entryHighDepth
    expect(turn1Map.size).toBe(4); // Turn 1 leaves all entries in place for native prefix injection

    // ── Turn 2: Modifications, deletions, newly triggered card entry, and fanfic-extension newly added entry ──
    mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 第一轮回复。', send_date: 't2' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '第二轮用户输入，触发绿灯和同人资料搜索。', send_date: 't3' });

    const turn2Map = makeEntriesMap([
      // 1. Latched entryBefore was EDITED -> must be restored to V1!
      { ...entryBefore, content: '世界观 V2（周期内被修改）' },
      // 2. Latched entryHighDepth was DELETED/UNTRIGGERED -> omitted from turn2Map, must be restored!
      // 3. Unmanaged after_char entry was EDITED -> must stay V2 live!
      { ...entryAfterLive, content: '后置实时 V2（必须实时更新）' },
      // 4. Unmanaged @D4 entry was EDITED -> must stay V2 live!
      { ...entryLowDepthLive, content: '浅深度实时 V2（必须实时更新）' },
      // 5. Character card conditional entry newly triggered on Turn 2 -> strip from prefix + incremental recall!
      makeEntry({ world: '角色卡世界书', uid: 12, comment: '绿灯人物-远坂凛', position: 0, order: 120, content: '远坂凛是冬木市管理者。' }),
      // 6. Fanfic extension real-time web-search entry newly inserted on Turn 2 -> strip from prefix + incremental recall!
      makeEntry({ world: '同人增强搜索', uid: 99, comment: '魔术回路资料', position: 4, depth: 1200, order: 200, constant: true, content: '魔术回路是魔术师体内的拟似神经。' }),
    ]);

    prepareExternalWorldbookPassContext_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[3].mes });
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false });
    const turn2Res = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: turn2Map } });

    expect(turn2Res.action).toBe('enforced');
    expect(turn2Res.addedRecallCount).toBe(2);
    expect(turn2Res.floorIndex).toBe(3);

    // Prefix entries restored & frozen; newly triggered/added managed entries stripped from prefix; unmanaged entries stay live V2!
    expect(turn2Map.get('角色卡世界书.10')?.content).toBe('世界观 V1');
    expect(turn2Map.get('角色卡世界书.11')?.content).toBe('主角背景 V1');
    expect(turn2Map.get('后置状态世界书.20')?.content).toBe('后置实时 V2（必须实时更新）');
    expect(turn2Map.get('状态栏世界书.21')?.content).toBe('浅深度实时 V2（必须实时更新）');
    expect(turn2Map.has('角色卡世界书.12')).toBe(false);
    expect(turn2Map.has('同人增强搜索.99')).toBe(false);

    // Inject into CHAT_COMPLETION_PROMPT_READY even when DB table snapshot mode is OFF!
    expect(armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: false })).toBe(true);
    const promptEvent = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'System prompt' },
        { role: 'assistant', content: '开场白。' },
        { role: 'user', content: '第一轮用户输入。' },
        { role: 'assistant', content: 'AI 第一轮回复。' },
        { role: 'user', content: '第二轮用户输入，触发绿灯和同人资料搜索。' },
        { role: 'user', content: '<!-- dynamic_context_start -->\n实时状态\n<!-- dynamic_context_end -->' },
      ],
    };
    const injectRes = applyTableSnapshotToPromptMessages_ACU(promptEvent);
    expect(injectRes.applied).toBe(true);
    expect(injectRes.snapshotMode).toBe('none'); // DB table snapshot is OFF
    expect(injectRes.insertedRecalls).toBe(1);
    expect(promptEvent.chat[4].role).toBe('user');
    expect(promptEvent.chat[4].content).toBe(
      `${ACU_RECALL_START_TAG_ACU}\n远坂凛是冬木市管理者。\n\n魔术回路是魔术师体内的拟似神经。\n${ACU_RECALL_END_TAG_ACU}`,
    );
    expect(promptEvent.chat[5].content).toBe('第二轮用户输入，触发绿灯和同人资料搜索。');
    expect(promptEvent.chat[6].content).toContain('<!-- dynamic_context_start -->');

    // ── Turn 3: Fanfic extension updates its Turn-2 entry -> ignored for rest of Epoch, Turn 2 recall stays frozen! ──
    mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 第二轮回复。', send_date: 't4' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '第三轮继续推进。', send_date: 't5' });

    const turn3Map = makeEntriesMap([
      { ...entryBefore, content: '世界观 V3' },
      { ...entryAfterLive, content: '后置实时 V3' },
      // Same fanfic entry updated on Turn 3 -> stripped from prefix, NOT recalled again, Turn 2 recall unchanged!
      makeEntry({ world: '同人增强搜索', uid: 99, comment: '魔术回路资料', position: 4, depth: 1200, order: 200, constant: true, content: '魔术回路 V2（变更后）' }),
    ]);

    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[5].mes });
    const turn3Res = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: turn3Map } });
    expect(turn3Res.action).toBe('enforced');
    expect(turn3Res.addedRecallCount).toBe(0);
    expect(turn3Map.has('同人增强搜索.99')).toBe(false);
    expect(turn3Map.get('角色卡世界书.10')?.content).toBe('世界观 V1');
    expect(turn3Map.get('角色卡世界书.11')?.content).toBe('主角背景 V1');
    expect(turn3Map.get('后置状态世界书.20')?.content).toBe('后置实时 V3');

    const stats = getExternalWorldbookCacheStats_ACU();
    expect(stats.initialized).toBe(true);
    expect(stats.latchedEntryCount).toBe(2);
    expect(stats.floorRecallCount).toBe(1);
    expect(stats.recalledEntryCount).toBe(2);

    // ── Shrink to new Epoch (anchor = 4) -> re-latches fresh updated entries! ──
    await setDynamicContextWindowPromptStartIndex_ACU(4, 'chat-ext-wb-1');
    expect(getExternalWorldbookCacheStats_ACU().initialized).toBe(false);

    const newEpochMap = makeEntriesMap([
      { ...entryBefore, content: '世界观 V3' },
      makeEntry({ world: '同人增强搜索', uid: 99, comment: '魔术回路资料', position: 4, depth: 1200, order: 200, constant: true, content: '魔术回路 V2（变更后）' }),
    ]);
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[5].mes });
    const newEpochRes = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: newEpochMap } });
    expect(newEpochRes.action).toBe('latched');
    expect(newEpochRes.latchedCount).toBe(2);
    expect(getExternalWorldbookCacheStats_ACU().floorRecallCount).toBe(0);
    expect(mocks.chatMetadata[EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU]?.latchedEntries?.['同人增强搜索.99']?.content).toBe('魔术回路 V2（变更后）');
  });

  it('merges DB table recalls and external worldbook recalls cleanly into a single acu_recall message on the same floor', async () => {
    mocks.vectorConfig.dynamicContextWindowTableSnapshotEnabled = true;
    await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 0 });

    // Latch external worldbook at Turn 1 (empty managed set on Turn 1)
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[1].mes });
    await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: new Map() } });

    // Turn 2 triggers BOTH DB row (叶青羽) and external worldbook entry (同人增强搜索)
    mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 回复。', send_date: 't2' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '去找叶青羽顺便查一下圣杯战争规则。', send_date: 't3' });

    const dbRecall = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(dbRecall.applied).toBe(true);
    expect(dbRecall.addedRowCount).toBe(1);

    const turn2ExtMap = makeEntriesMap([
      makeEntry({ world: '同人增强搜索', uid: 5, comment: '圣杯战争', position: 0, content: '圣杯战争由七名御主与七名从者参与。' }),
    ]);
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[3].mes });
    const extRes = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: turn2ExtMap } });
    expect(extRes.addedRecallCount).toBe(1);

    armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: false });
    const promptEvent = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'Sys\n<!-- acu_cache_snapshot -->' },
        { role: 'assistant', content: '开场白。' },
        { role: 'user', content: '第一轮用户输入。' },
        { role: 'assistant', content: 'AI 回复。' },
        { role: 'user', content: '去找叶青羽顺便查一下圣杯战争规则。' },
      ],
    };
    const injectRes = applyTableSnapshotToPromptMessages_ACU(promptEvent);
    expect(injectRes.applied).toBe(true);
    expect(injectRes.insertedRecalls).toBe(1);
    expect(promptEvent.chat[4].content).toContain(ACU_RECALL_START_TAG_ACU);
    expect(promptEvent.chat[4].content).toContain('叶青羽');
    expect(promptEvent.chat[4].content).toContain('圣杯战争由七名御主与七名从者参与。');
    expect(promptEvent.chat[4].content).toContain(ACU_RECALL_END_TAG_ACU);
  });

  it('respects dryRun preview, swipe/regenerate preservation, message deletion pruning, and explicit invalidation', async () => {
    // Dry-run before latch does NOT consume pending Epoch latch
    const dryMap = makeEntriesMap([makeEntry({ uid: 1, content: '设定 A' })]);
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: true, hasUserGenerationTrigger: false });
    const dryRes = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: dryMap } });
    expect(dryRes.action).toBe('preview_pending');
    expect(getExternalWorldbookCacheStats_ACU().initialized).toBe(false);

    // Real Turn 1 latches
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[1].mes });
    const latchRes = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: dryMap } });
    expect(latchRes.action).toBe('latched');

    // Turn 2 triggers new entry on floor 3
    mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 回复 1', send_date: 't2' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '输入 2', send_date: 't3' });
    const t2Map = makeEntriesMap([
      makeEntry({ uid: 1, content: '设定 A 修改' }),
      makeEntry({ uid: 2, content: '新触发条目 B' }),
    ]);
    armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[3].mes });
    const t2Res = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: t2Map } });
    expect(t2Res.addedRecallCount).toBe(1);

    // Swipe preserves existing recalls even if another entry activates during swipe
    mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 回复 2', send_date: 't4' });
    const swipeMap = makeEntriesMap([
      makeEntry({ uid: 1, content: '设定 A 修改' }),
      makeEntry({ uid: 3, content: 'swipe 额外触发条目 C' }),
    ]);
    armExternalWorldbookPromptPass_ACU({ type: 'swipe', dryRun: false, hasUserGenerationTrigger: false });
    const swipeRes = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: swipeMap } });
    expect(swipeRes.reason).toBe('reroll_preserve');
    expect(swipeRes.addedRecallCount).toBe(0);
    expect(swipeMap.has('角色卡世界书.3')).toBe(false);
    expect(getExternalWorldbookCacheStats_ACU().recalledEntryCount).toBe(1);

    // Delete floor 4 (AI) and floor 3 (user) -> prune removes floor 3 recall
    mocks.chat.pop();
    mocks.chat.pop();
    const pruned = await pruneExternalWorldbookRecallsForChat_ACU();
    expect(pruned).toBe(1);
    expect(getExternalWorldbookCacheStats_ACU().floorRecallCount).toBe(0);

    // Manual invalidation clears metadata & memory state
    const invalidated = await invalidateExternalWorldbookCacheEpoch_ACU();
    expect(invalidated).toBe(true);
    expect(getExternalWorldbookCacheStats_ACU().initialized).toBe(false);
  });

  it('latches and enforces cross-realm Map (iframe vs parent window) and persists to live getContext().chatMetadata', async () => {
    const staleMetadata: Record<string, any> = {};
    const liveMetadata: Record<string, any> = {};
    mocks.chatMetadata = staleMetadata;
    mocks.liveContextChatMetadata = liveMetadata;

    try {
      const crossRealmMap: Map<string, any> = vm.runInNewContext('new Map()');
      expect(crossRealmMap instanceof Map).toBe(false);

      const entryBefore = makeEntry({ world: '尸变纪元 v0.4', uid: 14, comment: '叙事导向与行为约束', position: 0, content: '叙事约束 V1' });
      const entryWorldview = makeEntry({ world: '尸变纪元 v0.4', uid: 86521, comment: '世界观/总纲', position: 0, content: '世界观总纲 V1' });
      crossRealmMap.set('尸变纪元 v0.4.14', entryBefore);
      crossRealmMap.set('尸变纪元 v0.4.86521', entryWorldview);

      armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[1].mes });
      const turn1Res = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: crossRealmMap } });
      expect(turn1Res.action).toBe('latched');
      expect(turn1Res.latchedCount).toBe(2);

      // Persisted to live getContext().chatMetadata, NOT the stale snapshot object
      expect(staleMetadata[EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU]).toBeUndefined();
      expect(Object.keys(liveMetadata[EXTERNAL_WORLDBOOK_CACHE_METADATA_FIELD_ACU]?.latchedEntries || {})).toHaveLength(2);

      // Turn 2 with another cross-realm Map restores V1 & strips newly triggered managed entry
      mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 回复 1', send_date: 't2' });
      mocks.chat.push({ is_user: true, is_system: false, mes: '第二轮输入', send_date: 't3' });

      const crossRealmTurn2Map: Map<string, any> = vm.runInNewContext('new Map()');
      expect(crossRealmTurn2Map instanceof Map).toBe(false);
      crossRealmTurn2Map.set('尸变纪元 v0.4.14', { ...entryBefore, content: '叙事约束 V2（被篡改）' });
      crossRealmTurn2Map.set('同人增强搜索.77', makeEntry({ world: '同人增强搜索', uid: 77, comment: '实时检索', position: 0, content: '实时搜索结论' }));

      armExternalWorldbookPromptPass_ACU({ type: 'normal', dryRun: false, hasUserGenerationTrigger: true, userInput: mocks.chat[3].mes });
      const turn2Res = await handleExternalWorldbookScanDone_ACU({ state: { next: 0 }, activated: { entries: crossRealmTurn2Map } });
      expect(turn2Res.action).toBe('enforced');
      expect(turn2Res.addedRecallCount).toBe(1);
      expect(crossRealmTurn2Map.get('尸变纪元 v0.4.14')?.content).toBe('叙事约束 V1');
      expect(crossRealmTurn2Map.get('尸变纪元 v0.4.86521')?.content).toBe('世界观总纲 V1');
      expect(crossRealmTurn2Map.has('同人增强搜索.77')).toBe(false);
    } finally {
      mocks.liveContextChatMetadata = null;
    }
  });
});
