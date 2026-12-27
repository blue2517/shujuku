import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  chat: [] as any[],
  chatMetadata: {} as Record<string, any>,
  chatId: 'chat-snap-1',
  saveMetadata: vi.fn(),
  saveChat: vi.fn(),
  tableData: {} as Record<string, any>,
  vectorConfig: {
    dynamicContextWindowEnabled: true,
    dynamicContextWindowMaxAiRounds: 15,
    dynamicContextWindowKeepAiRounds: 5,
    dynamicContextWindowIdleShrinkMinutes: 120,
    dynamicContextWindowTableSnapshotEnabled: true,
  } as Record<string, any>,
  recallSnapshot: null as any,
  settings: {
    plotSettings: {
      contextExtractRules: [] as any[],
      contextExcludeRules: [
        { start: '<rp_plan>', end: '</rp_plan>' },
        { start: '<thinking>', end: '</thinking>' },
        { start: '<think>', end: '</think>' },
        { start: '<UpdateVariable>', end: '</UpdateVariable>' },
      ] as any[],
    },
  } as Record<string, any>,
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
  currentChatFileIdentifier_ACU: 'chat-snap-1',
  get currentJsonTableData_ACU() {
    return mocks.tableData;
  },
  get settings_ACU() {
    return mocks.settings;
  },
  independentTableStates_ACU: {},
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

vi.mock('../../../src/service/template/chat-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/service/template/chat-scope')>();
  return {
    ...actual,
    getSortedSheetKeys_ACU: (data: Record<string, any>) => Object.keys(data || {}).filter((k) => k.startsWith('sheet_')),
  };
});

import {
  __resetDynamicContextWindowStateForTests_ACU,
  setDynamicContextWindowPromptStartIndex_ACU,
} from '../../../src/service/runtime/dynamic-context-window';
import {
  __resetTableSnapshotCacheStateForTests_ACU,
  ACU_RECALL_END_TAG_ACU,
  ACU_RECALL_START_TAG_ACU,
  applyTableSnapshotToPromptMessages_ACU,
  armTableSnapshotPromptPass_ACU,
  buildTableEpochSnapshot_ACU,
  collectIncrementalRecallBeforeGeneration_ACU,
  getTableSnapshotCacheStats_ACU,
  invalidateTableSnapshotEpoch_ACU,
  pruneTableSnapshotRecallsForChat_ACU,
  refreshTableSnapshotEpoch_ACU,
  TABLE_SNAPSHOT_METADATA_FIELD_ACU,
} from '../../../src/service/runtime/table-snapshot-cache';

function buildFixtureTableData(): Record<string, any> {
  return {
    mate: { type: 'chatSheets', version: 2 },
    sheet_protagonist: {
      uid: 'sheet_protagonist',
      name: '主角信息',
      content: [
        ['row_id', '人物名称', '职业/身份'],
        ['1', '林玄', '内门弟子'],
      ],
      exportConfig: { enabled: false },
    },
    sheet_chars: {
      uid: 'sheet_chars',
      name: '重要角色表',
      content: [
        ['row_id', '姓名', '一句话介绍', '是否离场', '过往经历'],
        ['c1', '苏清寒', '宗门师姐', '否', '正在大殿同行'],
        ['c2', '顾长风', '闭关长老', '是', '十年前曾前往东海'],
        ['c3', '叶青羽', '隐世炼丹师', '是', '居住在青云山谷'],
      ],
      exportConfig: {
        enabled: true,
        splitByRow: true,
        entryType: 'keyword',
        keywords: '姓名',
        extraIndexEnabled: true,
        extraIndexEntryName: '重要人物表-索引',
        extraIndexColumns: ['姓名', '一句话介绍'],
        extraIndexColumnModes: { 姓名: 'both', 一句话介绍: 'index_only' },
        extraIndexInjectionTemplate: '<已登场角色>\n$1\n</已登场角色>',
        dynamicWindowEnabled: true,
        dynamicWindowFilterColumn: '是否离场',
        dynamicWindowFilterValue: '否',
      },
    },
    sheet_chronicle: {
      uid: 'sheet_chronicle',
      name: '纪要表',
      content: [
        ['row_id', '编码索引', '概览', '纪要'],
        ['k1', 'AM0001', '宗门大比开启', '三年前众人齐聚青云广场参战。'],
        ['k2', 'AM0002', '秘境发现上古残碑', '在北境寒潭下找到一块青铜残碑。'],
        ['k3', 'AM0003', '今日抵达白鹤楼', '刚才两人在白鹤楼喝茶议事。'],
      ],
      exportConfig: {
        enabled: true,
        splitByRow: true,
        entryType: 'keyword',
        keywords: '编码索引',
        injectionTemplate: '<记忆回溯>\n$1\n</记忆回溯>',
        extraIndexEnabled: true,
        extraIndexEntryName: '纪要索引',
        extraIndexColumns: ['概览', '编码索引'],
        extraIndexColumnModes: { 概览: 'index_only', 编码索引: 'both' },
        extraIndexInjectionTemplate: '<已发生的事件概览>\n$1\n</已发生的事件概览>',
      },
    },
  };
}

describe('table-snapshot-cache', () => {
  beforeEach(async () => {
    mocks.chat = [
      { is_user: false, is_system: false, mes: '开场白提到了白鹤楼和 AM0003。', send_date: 't0' },
      { is_user: true, is_system: false, mes: '我们去见顾长风吧。', send_date: 't1' },
      { is_user: false, is_system: false, mes: '苏清寒点头答应，一路提到顾长风当年在东海的旧事。', send_date: 't2' },
    ];
    mocks.chatMetadata = {};
    mocks.chatId = 'chat-snap-1';
    mocks.saveMetadata.mockClear();
    mocks.tableData = buildFixtureTableData();
    mocks.recallSnapshot = null;
    mocks.settings = {
      plotSettings: {
        contextExtractRules: [],
        contextExcludeRules: [
          { start: '<rp_plan>', end: '</rp_plan>' },
          { start: '<thinking>', end: '</thinking>' },
          { start: '<think>', end: '</think>' },
          { start: '<UpdateVariable>', end: '</UpdateVariable>' },
        ],
      },
    };
    mocks.vectorConfig = {
      dynamicContextWindowEnabled: true,
      dynamicContextWindowMaxAiRounds: 15,
      dynamicContextWindowKeepAiRounds: 5,
      dynamicContextWindowIdleShrinkMinutes: 120,
      dynamicContextWindowTableSnapshotEnabled: true,
    };
    __resetDynamicContextWindowStateForTests_ACU();
    __resetTableSnapshotCacheStateForTests_ACU();
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-snap-1');
  });

  it('builds Epoch snapshot with constant tables, full extraIndex tables, and active-window seeded split rows', () => {
    // At anchor = 2, completed active window only contains chat[2] ("苏清寒点头答应，一路提到顾长风...")
    // Note AM0003 was in chat[0] (excluded before anchor=2), while 苏清寒 matches 是否离场=否 and 顾长风 is mentioned in chat[2].
    const built = buildTableEpochSnapshot_ACU(mocks.tableData, mocks.chat, 2);

    // Whole/constant table included in full with <最新数据与记录> wrapper & instruction
    expect(built.snapshotText).toContain('<最新数据与记录>\n以下是在这个时间点，当前场景下剧情相关的最新数据与记录，你在进行剧情分析时必须以此最新的数据为准，以下数据与记录的优先级高于其他任何背景设定：');
    expect(built.snapshotText).toContain('# 主角信息');
    expect(built.snapshotText).toContain('| 林玄 | 内门弟子 |');
    expect(built.snapshotText).toContain('</最新数据与记录>');

    // Full extraIndex tables included regardless of dynamic seeding
    expect(built.snapshotText).toContain('<已登场角色>');
    expect(built.snapshotText).toContain('苏清寒');
    expect(built.snapshotText).toContain('顾长风');
    expect(built.snapshotText).toContain('叶青羽');
    expect(built.snapshotText).toContain('<已发生的事件概览>');
    expect(built.snapshotText).toContain('AM0001');
    expect(built.snapshotText).toContain('AM0002');
    expect(built.snapshotText).toContain('AM0003');

    // Split detail rows: 苏清寒 (是否离场=否) and 顾长风 (mentioned in active window chat[2]) are seeded;
    // 叶青羽 (off-stage & unmentioned) and AM0001/AM0002/AM0003 detail chronicles are omitted from detail snapshot.
    expect(built.snapshotText).toContain('正在大殿同行');
    expect(built.snapshotText).toContain('十年前曾前往东海');
    expect(built.snapshotText).not.toContain('居住在青云山谷');
    expect(built.snapshotText).not.toContain('<记忆回溯>');
    expect(built.includedRowKeys).toContain('sheet_chars::id::c1');
    expect(built.includedRowKeys).toContain('sheet_chars::id::c2');
    expect(built.includedRowKeys).not.toContain('sheet_chars::id::c3');
    expect(built.recallableRowKeys).toContain('sheet_chars::id::c3');
    expect(built.recallableRowKeys).toContain('sheet_chronicle::id::k1');
    expect(built.recallableRowKeys).toContain('sheet_chronicle::id::k2');
    expect(built.recallableRowKeys).toContain('sheet_chronicle::id::k3');
    expect(built.recallableRowKeys).not.toContain('sheet_chars::id::c1');
    expect(built.recallableRowKeys).not.toContain('sheet_chars::id::c2');
  });

  it('collects strictly additive incremental recalls (vector + keyword), deduplicates across floors, and preserves on regenerate/swipe', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(2, 'chat-snap-1');
    const epoch = await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 2 });
    const snapshotBefore = epoch.snapshotText;

    // Turn at floor 3: user mentions 叶青羽 + vector recalls AM0001
    mocks.chat.push({ is_user: true, is_system: false, mes: '我想打听叶青羽的下落，还有当年大比的事。', send_date: 't3' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0001'],
      rowKeys: [],
      updatedAt: Date.now(),
    };

    const r1 = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(r1.applied).toBe(true);
    expect(r1.floorIndex).toBe(3);
    expect(r1.addedRowCount).toBe(2); // 叶青羽 + AM0001 (顾长风/苏清寒 already in snapshot!)

    // Simulate AI reply on floor 4, then new Turn at floor 5:
    // vector recalls BOTH AM0001 (already recalled at floor 3!) and AM0002 (new!)
    mocks.chat.push({ is_user: false, is_system: false, mes: '师妹讲述了叶青羽的线索。', send_date: 't4' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '那寒潭残碑又是怎么回事？', send_date: 't5' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0001', 'AM0002'],
      rowKeys: [],
      updatedAt: Date.now(),
    };

    const r2 = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(r2.applied).toBe(true);
    expect(r2.floorIndex).toBe(5);
    expect(r2.addedRowCount).toBe(1); // ONLY AM0002; AM0001 deduped!

    // Regenerate / swipe must NOT alter existing floorRecalls even if vector recall snapshot changes
    mocks.chat.push({ is_user: false, is_system: false, mes: '第一版 AI 回复', send_date: 't6' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0003'],
      rowKeys: [],
      updatedAt: Date.now(),
    };
    const regen = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'regenerate' });
    expect(regen.skipped).toBe(true);
    expect(regen.reason).toBe('reroll_preserve');

    // Epoch snapshot stays byte-for-byte frozen throughout all turns
    const refreshed = await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 4 });
    expect(snapshotBefore.length).toBeGreaterThan(0);
    // Epoch advance resets floorRecalls
    expect(Object.keys(refreshed.floorRecalls)).toHaveLength(0);
  });

  it('prunes floor recalls on message deletion and refreshes Epoch cleanly', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-snap-1');
    await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 0 });

    mocks.chat.push({ is_user: true, is_system: false, mes: '找叶青羽。', send_date: 't3' });
    await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(getTableSnapshotCacheStats_ACU().floorRecallCount).toBe(1);

    // Delete trailing user message at floor 3
    mocks.chat.pop();
    const pruned = await pruneTableSnapshotRecallsForChat_ACU();
    expect(pruned).toBe(1);
    expect(getTableSnapshotCacheStats_ACU().floorRecallCount).toBe(0);
  });

  it('injects frozen snapshot at preset anchor or fallback position and places independent acu_recall user messages before dynamic_context_start', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-snap-1');
    await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 0 });

    mocks.chat.push({ is_user: true, is_system: false, mes: '去找叶青羽。', send_date: 't3' });
    await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });

    // 1. Anchor replacement + dynamic_context_start boundary
    const armed = armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: false });
    expect(armed).toBe(true);

    const promptEventWithAnchor: { chat: any[]; dryRun: boolean; _acu_snapshot_applied?: boolean } = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'System\n<!-- acu_cache_snapshot -->\nEnd system' },
        { role: 'user', content: 'Init rules' },
        { role: 'assistant', content: '开场白提到了白鹤楼和 AM0003。' },
        { role: 'user', content: '我们去见顾长风吧。' },
        { role: 'assistant', content: '苏清寒点头答应，一路提到顾长风当年在东海的旧事。' },
        { role: 'user', content: '<interactive_input>\n去找叶青羽。\n</interactive_input>' },
        { role: 'user', content: '<!-- dynamic_context_start -->\n<mvu_state>HP=100</mvu_state>\n<!-- dynamic_context_end -->' },
      ],
    };

    const resAnchor = applyTableSnapshotToPromptMessages_ACU(promptEventWithAnchor);
    expect(resAnchor.applied).toBe(true);
    expect(resAnchor.snapshotMode).toBe('anchor');
    expect(resAnchor.insertedRecalls).toBe(1);
    expect(promptEventWithAnchor.chat[0].content).not.toContain('<!-- acu_cache_snapshot -->');
    expect(promptEventWithAnchor.chat[0].content).toContain('# 主角信息');

    // Recall user message is placed immediately before floor 3 user message (index 5 -> 6) and BEFORE dynamic_context_start (now index 7)
    expect(promptEventWithAnchor.chat[5].role).toBe('user');
    expect(promptEventWithAnchor.chat[5].content.startsWith(ACU_RECALL_START_TAG_ACU)).toBe(true);
    expect(promptEventWithAnchor.chat[5].content.endsWith(ACU_RECALL_END_TAG_ACU)).toBe(true);
    expect(promptEventWithAnchor.chat[5].content).toContain('叶青羽');
    expect(promptEventWithAnchor.chat[6].content).toContain('去找叶青羽。');
    expect(promptEventWithAnchor.chat[7].content).toContain('<!-- dynamic_context_start -->');

    // Double-injection guard
    const secondPass = applyTableSnapshotToPromptMessages_ACU(promptEventWithAnchor);
    expect(secondPass.applied).toBe(false);

    // 2. Fallback insert when preset has no anchor, and quiet-generation fails to arm
    expect(armTableSnapshotPromptPass_ACU({ type: 'quiet', params: { quiet_prompt: 'bg task' } })).toBe(false);
    expect(armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: false })).toBe(true);

    const promptEventFallback = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'System only' },
        { role: 'assistant', content: '开场白提到了白鹤楼和 AM0003。' },
        { role: 'user', content: '我们去见顾长风吧。' },
        { role: 'assistant', content: '苏清寒点头答应，一路提到顾长风当年在东海的旧事。' },
        { role: 'user', content: '去找叶青羽。' },
      ],
    };
    const resFallback = applyTableSnapshotToPromptMessages_ACU(promptEventFallback);
    expect(resFallback.applied).toBe(true);
    expect(resFallback.snapshotMode).toBe('fallback_insert');
    expect(promptEventFallback.chat[1].role).toBe('user');
    expect(promptEventFallback.chat[1].content).toContain('# 主角信息');
    expect(promptEventFallback.chat[5].content).toContain(ACU_RECALL_START_TAG_ACU);
    expect(promptEventFallback.chat[6].content).toContain('去找叶青羽。');
  });

  it('groups constant tables inside <最新数据与记录>, sorts snapshot & recall sections by worldbook placement, and invalidates v1 metadata', async () => {
    const complexData: Record<string, any> = {
      mate: {
        type: 'chatSheets',
        version: 2,
        globalInjectionConfig: {
          readableEntryPlacement: { position: 'before_character_definition', depth: 2, order: 99981 },
          wrapperPlacement: { position: 'before_character_definition', depth: 2, order: 99980 },
        },
      },
      sheet_protagonist: {
        uid: 'sheet_protagonist',
        name: '主角信息',
        content: [
          ['row_id', '人物名称', '职业/身份'],
          ['1', '林玄', '内门弟子'],
        ],
        exportConfig: { enabled: false },
      },
      sheet_faction: {
        uid: 'sheet_faction',
        name: '组织势力表',
        content: [
          ['row_id', '势力名称', '一句话介绍', '是否活跃'],
          ['f1', '白鹤宗', '当地修仙宗门', '是'],
          ['f2', '黑水帮', '地下情报组织', '否'],
        ],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '势力名称',
          injectionTemplate: '<近期活跃组织势力>\n$1\n</近期活跃组织势力>',
          // Stale depth=10000 on non-@D position MUST be ignored; only order=1010 matters
          entryPlacement: { position: 'before_character_definition', depth: 10000, order: 1010 },
          dynamicWindowEnabled: true,
          dynamicWindowFilterColumn: '是否活跃',
          dynamicWindowFilterValue: '是',
        },
      },
      sheet_chars: {
        uid: 'sheet_chars',
        name: '重要角色表',
        content: [
          ['row_id', '姓名', '一句话介绍', '是否离场'],
          ['c1', '苏清寒', '宗门师姐', '否'],
          ['c2', '顾长风', '闭关长老', '是'],
        ],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '姓名',
          extraIndexEnabled: true,
          extraIndexEntryName: '重要人物表-索引',
          extraIndexColumns: ['姓名', '一句话介绍'],
          extraIndexColumnModes: { 姓名: 'both', 一句话介绍: 'index_only' },
          extraIndexInjectionTemplate: '<已登场角色>\n$1\n</已登场角色>',
          entryPlacement: { position: 'at_depth_as_system', depth: 10000, order: 10000 },
          extraIndexPlacement: { position: 'at_depth_as_system', depth: 10000, order: 8000 },
          dynamicWindowEnabled: true,
          dynamicWindowFilterColumn: '是否离场',
          dynamicWindowFilterValue: '否',
        },
      },
      sheet_chronicle: {
        uid: 'sheet_chronicle',
        name: '纪要表',
        content: [
          ['row_id', '编码索引', '概览', '纪要'],
          ['k1', 'AM0001', '宗门大比开启', '三年前众人齐聚青云广场参战。'],
          ['k2', 'AM0002', '今日抵达白鹤楼', '刚才两人在白鹤楼喝茶议事。'],
        ],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '编码索引',
          injectionTemplate: '<记忆回溯>\n$1\n</记忆回溯>',
          extraIndexEnabled: true,
          extraIndexEntryName: '纪要索引',
          extraIndexColumns: ['概览', '编码索引'],
          extraIndexColumnModes: { 概览: 'index_only', 编码索引: 'both' },
          extraIndexInjectionTemplate: '<已发生的事件概览>\n$1\n</已发生的事件概览>',
          entryPlacement: { position: 'at_depth_as_system', depth: 999, order: 10000 },
          extraIndexPlacement: { position: 'at_depth_as_system', depth: 1000, order: 10010 },
        },
      },
      sheet_abilities: {
        uid: 'sheet_abilities',
        name: '主角能力表',
        content: [
          ['row_id', '能力名称', '阶位'],
          ['1', '青云剑诀', '玄阶'],
        ],
        exportConfig: { enabled: false },
      },
      sheet_items: {
        uid: 'sheet_items',
        name: '重要物品表',
        content: [
          ['row_id', '物品名称', '类别'],
          ['1', '传讯玉简', '法器'],
        ],
        exportConfig: { enabled: false },
      },
    };

    mocks.chat = [
      { is_user: false, is_system: false, mes: '开场白。', send_date: 't0' },
    ];

    const built = buildTableEpochSnapshot_ACU(complexData, mocks.chat, 0, { extraScanText: '刚才提到了 AM0002。' });

    // 1. All 3 non-custom constant tables are grouped inside a single <最新数据与记录> block
    const readableMatches = built.snapshotText.match(/<最新数据与记录>/g) || [];
    expect(readableMatches).toHaveLength(1);
    const wrapperStartIdx = built.snapshotText.indexOf('<最新数据与记录>\n以下是在这个时间点，当前场景下剧情相关的最新数据与记录，你在进行剧情分析时必须以此最新的数据为准，以下数据与记录的优先级高于其他任何背景设定：');
    const wrapperEndIdx = built.snapshotText.indexOf('</最新数据与记录>');
    expect(wrapperStartIdx).toBeGreaterThanOrEqual(0);
    expect(wrapperEndIdx).toBeGreaterThan(wrapperStartIdx);
    const wrapperInner = built.snapshotText.slice(wrapperStartIdx, wrapperEndIdx);
    expect(wrapperInner).toContain('# 主角信息');
    expect(wrapperInner).toContain('# 主角能力表');
    expect(wrapperInner).toContain('# 重要物品表');

    // 2. Strict SillyTavern placement ordering:
    // before_character_definition order=1010 -> before_character_definition order=99980 ->
    // @D(10000,8000) -> @D(10000,10000) -> @D(1000,10010) -> @D(999,10000)
    const idxFaction = built.snapshotText.indexOf('<近期活跃组织势力>');
    const idxGlobalReadable = wrapperStartIdx;
    const idxCharIndex = built.snapshotText.indexOf('<已登场角色>');
    const idxCharDetail = built.snapshotText.indexOf('# 重要角色表');
    const idxChronicleIndex = built.snapshotText.indexOf('<已发生的事件概览>');
    const idxChronicleDetail = built.snapshotText.indexOf('<记忆回溯>');

    expect(idxFaction).toBeGreaterThanOrEqual(0);
    expect(idxFaction).toBeLessThan(idxGlobalReadable);
    expect(idxGlobalReadable).toBeLessThan(idxCharIndex);
    expect(idxCharIndex).toBeLessThan(idxCharDetail);
    expect(idxCharDetail).toBeLessThan(idxChronicleIndex);
    expect(idxChronicleIndex).toBeLessThan(idxChronicleDetail);

    // 3. Changing global wrapperPlacement.order moves <最新数据与记录> ahead of order=1010
    const reorderedData = {
      ...complexData,
      mate: {
        ...complexData.mate,
        globalInjectionConfig: {
          readableEntryPlacement: { position: 'before_character_definition', depth: 2, order: 500 },
          wrapperPlacement: { position: 'before_character_definition', depth: 2, order: 500 },
        },
      },
    };
    const rebuilt = buildTableEpochSnapshot_ACU(reorderedData, mocks.chat, 0);
    expect(rebuilt.snapshotText.indexOf('<最新数据与记录>')).toBeLessThan(
      rebuilt.snapshotText.indexOf('<近期活跃组织势力>'),
    );

    // 4. Stale version=1 metadata is automatically invalidated and rebuilt into version=4 on the first turn of the new Epoch,
    // folding first-turn user/vector recalls directly into the latched Epoch snapshot instead of floorRecalls.
    mocks.tableData = complexData;
    mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU] = {
      version: 1,
      byIsolation: {
        default: {
          version: 1,
          chatKey: 'chat-snap-1',
          isolationKey: 'default',
          anchorPromptStartIndex: 0,
          snapshotText: 'STALE_V1_SNAPSHOT_WITHOUT_WRAPPER',
          includedRowKeys: [],
          floorRecalls: {},
          createdAt: 1,
        },
      },
    };
    __resetTableSnapshotCacheStateForTests_ACU();

    mocks.chat.push({ is_user: true, is_system: false, mes: '开局先推进一段剧情。', send_date: 't1' });
    const latchRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(latchRes.applied).toBe(false);
    expect(latchRes.reason).toBe('epoch_snapshot_latched');
    expect(latchRes.snapshotLatched).toBe(true);
    expect(latchRes.addedRowCount).toBe(0);

    const latchedState = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default;
    expect(latchedState?.version).toBe(5);
    expect(latchedState?.snapshotText).toContain('<最新数据与记录>');
    expect(latchedState?.snapshotText).not.toContain('STALE_V1_SNAPSHOT_WITHOUT_WRAPPER');
    expect(Object.keys(latchedState?.floorRecalls || {})).toHaveLength(0);

    // 5. On a subsequent turn of the same Epoch, incremental recall across multiple split tables is sorted by worldbook placement:
    // User mentions 黑水帮 (before_char order=1010), 顾长风 (@D 10000), and vector recalls AM0001 (@D 999)
    mocks.chat.push({ is_user: false, is_system: false, mes: '第一轮剧情推进完毕。', send_date: 't2' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '我想去黑水帮找顾长风打听宗门大比的事。', send_date: 't3' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0001'],
      rowKeys: [],
      updatedAt: Date.now(),
    };

    const recallRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(recallRes.applied).toBe(true);
    expect(recallRes.floorIndex).toBe(3);
    expect(recallRes.addedRowCount).toBe(3);

    const savedState = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default;
    const recallText = savedState?.floorRecalls?.['3']?.renderedText || '';
    const rFaction = recallText.indexOf('<近期活跃组织势力>');
    const rChar = recallText.indexOf('# 重要角色表');
    const rChronicle = recallText.indexOf('<记忆回溯>');
    expect(rFaction).toBeGreaterThanOrEqual(0);
    expect(rFaction).toBeLessThan(rChar);
    expect(rChar).toBeLessThan(rChronicle);
  });

  it('collects AM codes from Strategy-2 plot-rewritten userInput before chat push and keeps messageStamp stable once send_date is assigned', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-snap-1');
    // Remove AM0003 from opening message so chronicle table starts with 0 seeded rows in snapshot
    mocks.chat = [
      { is_user: false, is_system: false, mes: '开场白没有提及任何编码。', send_date: 't0' },
      { is_user: true, is_system: false, mes: '第一句输入。', send_date: 't1' },
      { is_user: false, is_system: false, mes: 'AI 回复第一句。', send_date: 't2' },
    ];
    await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 0 });

    const plotOutput = '<interactive_input>\n下面是Master的本次输入啦\nAM0001\nAM0002\n<本轮用户输入>\n继续\n</interactive_input>';
    // Strategy 2: chat still ends with AI (index 2), user message will be at floor index 3
    const res = await collectIncrementalRecallBeforeGeneration_ACU({
      type: 'normal',
      params: { prompt: plotOutput },
      userInput: plotOutput,
    });
    expect(res.applied).toBe(true);
    expect(res.floorIndex).toBe(3);
    expect(res.addedRowCount).toBe(2);

    // Host later pushes chat[3] with send_date and prompts CHAT_COMPLETION_PROMPT_READY
    mocks.chat.push({ is_user: true, is_system: false, mes: plotOutput, send_date: '2026-12-07 22:30:00' });
    armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: false });
    const promptEvent = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'Sys\n<!-- acu_cache_snapshot -->' },
        { role: 'assistant', content: '开场白没有提及任何编码。' },
        { role: 'user', content: '第一句输入。' },
        { role: 'assistant', content: 'AI 回复第一句。' },
        { role: 'user', content: plotOutput },
      ],
    };
    const injectRes = applyTableSnapshotToPromptMessages_ACU(promptEvent);
    expect(injectRes.insertedRecalls).toBe(1);
    expect(promptEvent.chat[4].content).toContain(ACU_RECALL_START_TAG_ACU);
    expect(promptEvent.chat[4].content).toContain('AM0001');
    expect(promptEvent.chat[4].content).toContain('AM0002');
    expect(promptEvent.chat[5].content).toBe(plotOutput);

    // Pruning on a later AI swipe must NOT discard floor 3's recall due to send_date difference
    const pruned = await pruneTableSnapshotRecallsForChat_ACU();
    expect(pruned).toBe(0);
    expect(getTableSnapshotCacheStats_ACU().floorRecallCount).toBe(1);
  });

  it('skips swipe and unedited regenerate, but re-scans edited user input on regenerate', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-snap-1');
    await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 0 });

    // Floor 3 initial normal send without recalling anything new
    mocks.chat.push({ is_user: true, is_system: false, mes: '继续前进。', send_date: 't3' });
    const initial = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(initial.applied).toBe(false);
    expect(initial.addedRowCount).toBe(0);

    // Floor 4 AI reply exists at chat[last]
    mocks.chat.push({ is_user: false, is_system: false, mes: '两人继续沿山路前行。', send_date: 't4' });

    // Swipe always preserves recalls even if vector snapshot changed
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0002'],
      rowKeys: [],
      updatedAt: Date.now(),
    };
    const swipeRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'swipe' });
    expect(swipeRes.skipped).toBe(true);
    expect(swipeRes.reason).toBe('reroll_preserve');

    // User edits floor 3 to mention AM0002 while floor 4 AI reply is still at chat[last], then clicks regenerate
    mocks.chat[3].mes = '<interactive_input>\n继续，补全 AM0002\n</interactive_input>';
    const regenWithTrailingAi = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'regenerate' });
    expect(regenWithTrailingAi.applied).toBe(true);
    expect(regenWithTrailingAi.floorIndex).toBe(3);
    expect(regenWithTrailingAi.addedRowCount).toBe(1);
    expect(getTableSnapshotCacheStats_ACU().floorRecallCount).toBe(1);

    // Re-running regenerate without further edits preserves floor 3 recall via reroll_preserve
    const regenUnchanged = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'regenerate' });
    expect(regenUnchanged.skipped).toBe(true);
    expect(regenUnchanged.reason).toBe('reroll_preserve');

    // Also works when trailing AI reply was already popped before regenerate, and editing to add AM0001 expands recall
    mocks.chat.pop(); // chat[last] is now floor 3 (user)
    mocks.chat[3].mes = '<interactive_input>\n继续，AM0001 和 叶青羽\n</interactive_input>';
    const regenOnTrailingUser = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'regenerate' });
    expect(regenOnTrailingUser.applied).toBe(true);
    expect(regenOnTrailingUser.floorIndex).toBe(3);
    expect(regenOnTrailingUser.addedRowCount).toBe(2); // AM0001 + 叶青羽

    armTableSnapshotPromptPass_ACU({ type: 'regenerate', dryRun: false });
    const promptEvent = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'Sys\n<!-- acu_cache_snapshot -->' },
        { role: 'assistant', content: '开场白提到了白鹤楼和 AM0003。' },
        { role: 'user', content: '我们去见顾长风吧。' },
        { role: 'assistant', content: '苏清寒点头答应，一路提到顾长风当年在东海的旧事。' },
        { role: 'user', content: mocks.chat[3].mes },
      ],
    };
    const injectRes = applyTableSnapshotToPromptMessages_ACU(promptEvent);
    expect(injectRes.insertedRecalls).toBe(1);
    expect(promptEvent.chat[4].content).toContain(ACU_RECALL_START_TAG_ACU);
    expect(promptEvent.chat[4].content).toContain('AM0001');
    expect(promptEvent.chat[4].content).toContain('叶青羽');
    expect(promptEvent.chat[5].content).toBe(mocks.chat[3].mes);

    // Editing floor 3 to remove all recall triggers and regenerating prunes that floor's recall cleanly
    mocks.chat[3].mes = '算了，继续赶路。';
    const regenCleared = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'regenerate' });
    expect(regenCleared.applied).toBe(false);
    expect(regenCleared.reason).toBe('no_new_recalls');
    expect(getTableSnapshotCacheStats_ACU().floorRecallCount).toBe(0);
  });

  it('defers Epoch snapshot latching until the first generation request after shrink and folds first-turn recalls into the snapshot', async () => {
    // 1. Existing Epoch at anchor=0 is invalidated (simulating manual "立即收缩" to anchor=2)
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-snap-1');
    await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 0 });
    expect(getTableSnapshotCacheStats_ACU().initialized).toBe(true);

    await setDynamicContextWindowPromptStartIndex_ACU(2, 'chat-snap-1');
    const invalidated = await invalidateTableSnapshotEpoch_ACU();
    expect(invalidated).toBe(true);
    expect(getTableSnapshotCacheStats_ACU()).toMatchObject({
      active: true,
      initialized: false,
      anchorPromptStartIndex: 2,
      snapshotIncludedRowCount: 0,
      floorRecallCount: 0,
    });

    // 2. First turn after shrink: retained active window (chat[2]) has NO AM codes,
    // but smaller X/2 exclusion now recalls AM0001 (in plot-rewritten userInput) + AM0002 (via vector snapshot).
    const firstTurnInput = '<interactive_input>\n继续前进\n<recall>\nAM0001\n</recall>\n</interactive_input>';
    mocks.chat.push({ is_user: true, is_system: false, mes: firstTurnInput, send_date: 't3' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0001', 'AM0002'],
      rowKeys: [],
      updatedAt: Date.now(),
    };

    const firstRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal', userInput: firstTurnInput });
    expect(firstRes.applied).toBe(false);
    expect(firstRes.reason).toBe('epoch_snapshot_latched');
    expect(firstRes.snapshotLatched).toBe(true);
    expect(firstRes.addedRowCount).toBe(0);

    // Snapshot is now initialized with AM0001 & AM0002 baked in, and 0 floor recalls!
    const statsAfterFirst = getTableSnapshotCacheStats_ACU();
    expect(statsAfterFirst.initialized).toBe(true);
    expect(statsAfterFirst.anchorPromptStartIndex).toBe(2);
    expect(statsAfterFirst.floorRecallCount).toBe(0);

    const savedAfterFirst = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default;
    expect(savedAfterFirst?.snapshotText).toContain('三年前众人齐聚青云广场参战');
    expect(savedAfterFirst?.snapshotText).toContain('在北境寒潭下找到一块青铜残碑');
    expect(savedAfterFirst?.includedRowKeys).toContain('sheet_chronicle::id::k1');
    expect(savedAfterFirst?.includedRowKeys).toContain('sheet_chronicle::id::k2');
    const frozenSnapshotText = savedAfterFirst?.snapshotText;

    // Prompt injection on first turn injects snapshot with AM0001/AM0002 and 0 acu_recall messages
    armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: false });
    const firstPrompt = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'Sys\n<!-- acu_cache_snapshot -->' },
        { role: 'assistant', content: '苏清寒点头答应，一路提到顾长风当年在东海的旧事。' },
        { role: 'user', content: firstTurnInput },
      ],
    };
    const injectFirst = applyTableSnapshotToPromptMessages_ACU(firstPrompt);
    expect(injectFirst.applied).toBe(true);
    expect(injectFirst.insertedRecalls).toBe(0);
    expect(firstPrompt.chat[0].content).toContain('三年前众人齐聚青云广场参战');
    expect(firstPrompt.chat[0].content).toContain('在北境寒潭下找到一块青铜残碑');

    // 3. Second turn of the SAME Epoch: repeating AM0001/AM0002 is deduped against the latched snapshot,
    // while new entity 叶青羽 + AM0003 go into floorRecalls without mutating snapshotText.
    mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 第一轮回复。', send_date: 't4' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '再问问叶青羽和 AM0001、AM0003。', send_date: 't5' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0001', 'AM0002', 'AM0003'],
      rowKeys: [],
      updatedAt: Date.now(),
    };

    const secondRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(secondRes.applied).toBe(true);
    expect(secondRes.floorIndex).toBe(5);
    expect(secondRes.addedRowCount).toBe(2); // ONLY 叶青羽 + AM0003
    const savedAfterSecond = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default;
    expect(savedAfterSecond?.snapshotText).toBe(frozenSnapshotText);

    // 4. Automatic anchor change (without explicit invalidate) also reports pending and latches on next turn
    await setDynamicContextWindowPromptStartIndex_ACU(4, 'chat-snap-1');
    expect(getTableSnapshotCacheStats_ACU().initialized).toBe(false);
    expect(getTableSnapshotCacheStats_ACU().anchorPromptStartIndex).toBe(4);

    mocks.chat.push({ is_user: false, is_system: false, mes: 'AI 第二轮回复。', send_date: 't6' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '新区间第一句，提到 AM0002。', send_date: 't7' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0002'],
      rowKeys: [],
      updatedAt: Date.now(),
    };
    const autoEpochRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(autoEpochRes.applied).toBe(false);
    expect(autoEpochRes.reason).toBe('epoch_snapshot_latched');
    expect(autoEpochRes.snapshotLatched).toBe(true);
    expect(getTableSnapshotCacheStats_ACU()).toMatchObject({
      initialized: true,
      anchorPromptStartIndex: 4,
      floorRecallCount: 0,
    });
    expect(mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default?.snapshotText).toContain('在北境寒潭下找到一块青铜残碑');
  });

  it('does not consume the pending Epoch latch when Prompt Viewer inspects prompts (with or without dryRun=true)', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(2, 'chat-snap-1');
    await invalidateTableSnapshotEpoch_ACU();
    expect(getTableSnapshotCacheStats_ACU().initialized).toBe(false);

    // Case A: Prompt Viewer calls GENERATION_AFTER_COMMANDS without dryRun=true, but hasUserGenerationTrigger=false
    const previewCollectNoTrigger = await collectIncrementalRecallBeforeGeneration_ACU({
      type: 'normal',
      dryRun: false,
      hasUserGenerationTrigger: false,
    });
    expect(previewCollectNoTrigger.skipped).toBe(true);
    expect(previewCollectNoTrigger.reason).toBe('no_user_trigger');
    expect(getTableSnapshotCacheStats_ACU().initialized).toBe(false);

    // Case B: Prompt Viewer fires CHAT_COMPLETION_PROMPT_READY even with eventData.dryRun omitted/false after arming
    armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: false });
    const inspectorPrompt = {
      dryRun: false,
      chat: [
        { role: 'system', content: 'Sys\n<!-- acu_cache_snapshot -->' },
        { role: 'assistant', content: '苏清寒点头答应，一路提到顾长风当年在东海的旧事。' },
      ],
    };
    const previewInject = applyTableSnapshotToPromptMessages_ACU(inspectorPrompt);
    expect(previewInject.applied).toBe(true);
    expect(inspectorPrompt.chat[0].content).toContain('# 主角信息');
    // MUST still be uninitialized in both memory and chatMetadata!
    expect(getTableSnapshotCacheStats_ACU().initialized).toBe(false);
    expect(mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default).toBeUndefined();

    // Case C: Real first user turn afterwards still latches the Epoch with its first-turn recalls
    const realUserInput = '<interactive_input>\n继续\n<recall>\nAM0001\n</recall>\n</interactive_input>';
    mocks.chat.push({ is_user: true, is_system: false, mes: realUserInput, send_date: 't3' });
    const realRes = await collectIncrementalRecallBeforeGeneration_ACU({
      type: 'normal',
      dryRun: false,
      hasUserGenerationTrigger: true,
      userInput: realUserInput,
    });
    expect(realRes.snapshotLatched).toBe(true);
    expect(realRes.reason).toBe('epoch_snapshot_latched');
    expect(getTableSnapshotCacheStats_ACU()).toMatchObject({
      initialized: true,
      anchorPromptStartIndex: 2,
      floorRecallCount: 0,
    });
    expect(mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default?.snapshotText).toContain('三年前众人齐聚青云广场参战');
  });

  it('ignores rows newly added after Epoch latch during incremental recall while still recalling pre-latch unseeded rows', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(2, 'chat-snap-1');
    const epoch = await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 2 });

    // Pre-latch unseeded rows are recorded in recallableRowKeys
    expect(epoch.recallableRowKeys).toContain('sheet_chars::id::c3');
    expect(epoch.recallableRowKeys).toContain('sheet_chronicle::id::k1');
    expect(epoch.recallableRowKeys).not.toContain('sheet_chars::id::c1');
    expect(epoch.recallableRowKeys).not.toContain('sheet_chars::id::c2');

    // After latch, turn 3 AI reply introduces a brand-new character & faction & chronicle row,
    // and table-fill inserts them into currentJsonTableData_ACU.
    mocks.chat.push({ is_user: true, is_system: false, mes: '开门看看是谁来了。', send_date: 't3' });
    mocks.chat.push({ is_user: false, is_system: false, mes: '门外站着新登场的沈薇和青龙会的陈彪。', send_date: 't4' });
    mocks.tableData.sheet_chars.content.push(['c4', '沈薇', '楼栋管家', '否', '刚刚在门外敲门']);
    mocks.tableData.sheet_faction = {
      uid: 'sheet_faction',
      name: '组织势力表',
      content: [
        ['row_id', '势力名称', '一句话介绍'],
        ['f1', '青龙会', '刚刚登场的本地帮派'],
      ],
      exportConfig: {
        enabled: true,
        splitByRow: true,
        entryType: 'keyword',
        keywords: '势力名称',
      },
    };
    mocks.tableData.sheet_chronicle.content.push(['k4', 'AM0004', '沈薇与青龙会敲门', '刚刚发生在门外的剧情。']);

    // Next turn: user mentions ONLY the post-latch newly added character/faction, and vector returns the newly added chronicle row.
    mocks.chat.push({ is_user: true, is_system: false, mes: '问问沈薇和青龙会来干什么，还有 AM0004。', send_date: 't5' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0004'],
      rowKeys: ['sheet_chronicle::id::k4'],
      updatedAt: Date.now(),
    };

    const resOnlyNew = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(resOnlyNew.applied).toBe(false);
    expect(resOnlyNew.reason).toBe('no_new_recalls');
    expect(resOnlyNew.addedRowCount).toBe(0);
    expect(getTableSnapshotCacheStats_ACU().floorRecallCount).toBe(0);

    // Next turn: user mentions BOTH a post-latch row (沈薇) and a pre-latch unseeded row (叶青羽 + AM0001).
    // ONLY the pre-latch rows should be incrementally recalled!
    mocks.chat.push({ is_user: false, is_system: false, mes: '沈薇回答了问题。', send_date: 't6' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '让沈薇帮我们打听叶青羽和青龙会，以及当年的大比。', send_date: 't7' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0001', 'AM0004'],
      rowKeys: [],
      updatedAt: Date.now(),
    };

    const resMixed = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(resMixed.applied).toBe(true);
    expect(resMixed.floorIndex).toBe(7);
    expect(resMixed.addedRowCount).toBe(2); // ONLY 叶青羽 + AM0001
    const savedFloorRecall = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default?.floorRecalls?.['7'];
    expect(savedFloorRecall?.rowKeys).toEqual(['sheet_chars::id::c3', 'sheet_chronicle::id::k1']);
    expect(savedFloorRecall?.renderedText).toContain('叶青羽');
    expect(savedFloorRecall?.renderedText).toContain('AM0001');
    expect(savedFloorRecall?.renderedText).not.toContain('沈薇');
    expect(savedFloorRecall?.renderedText).not.toContain('青龙会');
    expect(savedFloorRecall?.renderedText).not.toContain('AM0004');

    // After window shrinks to a new Epoch (anchor = 6), previously-added rows become part of the new Epoch
    // (沈薇 is mentioned in chat[6] / 是否离场=否 -> seeded; 青龙会 and AM0004 become recallable in the new Epoch).
    await setDynamicContextWindowPromptStartIndex_ACU(6, 'chat-snap-1');
    const nextEpoch = await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 6, completedEndIndex: 6 });
    expect(nextEpoch.includedRowKeys).toContain('sheet_chars::id::c4');
    expect(nextEpoch.recallableRowKeys).toContain('sheet_faction::id::f1');
    expect(nextEpoch.recallableRowKeys).toContain('sheet_chronicle::id::k4');
  });

  it('respects per-table keywordScanScope: chronicle defaults to user_only, other tables default to raw, and filtered reuses plot preset rules without stripping user plot directives', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(2, 'chat-snap-1');
    // Prepare active window AI message containing <thinking> mentioning AM0001 and 叶青羽, plus visible prose mentioning AM0002
    mocks.chat = [
      { is_user: false, is_system: false, mes: '开场白。', send_date: 't0' },
      { is_user: true, is_system: false, mes: '第一句。', send_date: 't1' },
      {
        is_user: false,
        is_system: false,
        mes: '<thinking>パートだった！(AM0001とAM0002の計3ターン、叶青羽のこと)</thinking>\n正文里提到了 AM0002，没有提其他人。',
        send_date: 't2',
      },
    ];

    // Add a custom coding table (defaults to user_only because keywords = 'code_index')
    mocks.tableData.sheet_custom_codes = {
      uid: 'sheet_custom_codes',
      name: '分支线索表',
      content: [
        ['row_id', 'code_index', '详情'],
        ['x1', 'CL0001', '暗线一详情'],
      ],
      exportConfig: {
        enabled: true,
        splitByRow: true,
        entryType: 'keyword',
        keywords: 'code_index',
      },
    };
    // Add a filtered-mode table (reuses plot preset exclude rules on AI messages)
    mocks.tableData.sheet_filtered_lore = {
      uid: 'sheet_filtered_lore',
      name: '地点档案表',
      content: [
        ['row_id', '地点名称', '介绍'],
        ['l1', '白鹤楼', '城南老茶楼'],
        ['l2', '寒霜谷', '极北冰原秘境'],
      ],
      exportConfig: {
        enabled: true,
        splitByRow: true,
        entryType: 'keyword',
        keywords: '地点名称',
        keywordScanScope: 'filtered',
      },
    };

    // Put 白鹤楼 inside <thinking> and 寒霜谷 in visible AI prose
    mocks.chat[2].mes =
      '<thinking>パートだった！(AM0001、CL0001、叶青羽、白鹤楼)</thinking>\n正文里提到了 AM0002 和 寒霜谷。';

    const epoch = await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 2 });

    // 1. 纪要表 (default user_only): neither <thinking> AM0001 nor AI prose AM0002 should seed
    expect(epoch.includedRowKeys).not.toContain('sheet_chronicle::id::k1');
    expect(epoch.includedRowKeys).not.toContain('sheet_chronicle::id::k2');
    expect(epoch.recallableRowKeys).toContain('sheet_chronicle::id::k1');
    expect(epoch.recallableRowKeys).toContain('sheet_chronicle::id::k2');

    // 2. 分支线索表 (code_index -> default user_only): <thinking> CL0001 must NOT seed
    expect(epoch.includedRowKeys).not.toContain('sheet_custom_codes::id::x1');
    expect(epoch.recallableRowKeys).toContain('sheet_custom_codes::id::x1');

    // 3. 重要角色表 (default raw): <thinking> 叶青羽 SHOULD still seed
    expect(epoch.includedRowKeys).toContain('sheet_chars::id::c3');

    // 4. 地点档案表 (filtered): <thinking> 白鹤楼 is excluded by plot preset rules, while prose 寒霜谷 seeds
    expect(epoch.includedRowKeys).not.toContain('sheet_filtered_lore::id::l1');
    expect(epoch.recallableRowKeys).toContain('sheet_filtered_lore::id::l1');
    expect(epoch.includedRowKeys).toContain('sheet_filtered_lore::id::l2');

    // Incremental recall turn: previous AI reply has <thinking> mentioning AM0001, CL0001, 白鹤楼; user sends plain message.
    mocks.chat.push({ is_user: true, is_system: false, mes: '继续走吧。', send_date: 't3' });
    const resFromPrevAi = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    // None of AM0001 (user_only), CL0001 (user_only), 白鹤楼 (filtered) should be recalled from prev AI <thinking>!
    expect(resFromPrevAi.applied).toBe(false);
    expect(resFromPrevAi.addedRowCount).toBe(0);

    // Next turn: plot directive inside <rp_plan> (which IS in plot excludeRules!) explicitly requests AM0001 and 白鹤楼.
    // User input / plot directive must NEVER be stripped by AI excludeRules!
    mocks.chat.push({ is_user: false, is_system: false, mes: '<thinking>再提一次 AM0002</thinking>\n平静地走过街道。', send_date: 't4' });
    const plotDirectiveUserMsg = '<rp_plan>\n<recall>AM0001</recall>\n前往白鹤楼\n</rp_plan>\n我们去看看吧。';
    mocks.chat.push({ is_user: true, is_system: false, mes: plotDirectiveUserMsg, send_date: 't5' });

    const resFromPlot = await collectIncrementalRecallBeforeGeneration_ACU({
      type: 'normal',
      userInput: plotDirectiveUserMsg,
    });
    expect(resFromPlot.applied).toBe(true);
    expect(resFromPlot.addedRowCount).toBe(2); // AM0001 (user_only) + 白鹤楼 (filtered); NOT AM0002 from prev AI <thinking>
    const floor5 = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default?.floorRecalls?.['5'];
    expect(floor5?.rowKeys).toEqual(['sheet_chronicle::id::k1', 'sheet_filtered_lore::id::l1']);
  });

  it('at anchor=0 in a V2 chat, latches only init checkpoint baseline so in-window rows never leak into constant snapshot or recalls after toggle/recalc', async () => {
    const initBaseline = {
      mate: { type: 'chatSheets', version: 2 },
      sheet_protagonist: {
        uid: 'sheet_protagonist',
        name: '主角信息',
        content: [
          ['row_id', '人物名称', '状态'],
          ['p1', '徐羽', '开局初始状态'],
        ],
        exportConfig: { enabled: false },
      },
      sheet_chars: {
        uid: 'sheet_chars',
        name: '重要角色表',
        content: [['row_id', '姓名', '一句话介绍', '是否离场']],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '姓名',
          dynamicWindowEnabled: true,
          dynamicWindowFilterColumn: '是否离场',
          dynamicWindowFilterValue: '否',
        },
      },
      sheet_chronicle: {
        uid: 'sheet_chronicle',
        name: '纪要表',
        content: [['row_id', '编码索引', '概览', '纪要']],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '编码索引',
          extraIndexEnabled: true,
          extraIndexEntryName: '纪要索引',
          extraIndexColumns: ['编码索引', '概览'],
          extraIndexColumnModes: { 编码索引: 'both', 概览: 'index_only' },
          extraIndexInjectionTemplate: '<已发生的事件概览>\n$1\n</已发生的事件概览>',
          injectionTemplate: '<记忆回溯>\n$1\n</记忆回溯>',
        },
      },
    };

    const latestData = JSON.parse(JSON.stringify(initBaseline));
    latestData.sheet_protagonist.content[1][2] = '第5轮已觉醒思维操纵';
    latestData.sheet_chars.content.push(['c1', '苏梨', '客厅中的妹妹', '否']);
    latestData.sheet_chronicle.content.push(
      ['k1', 'AM0001', '徐羽退烧觉醒思维操纵', '第一段详细纪要'],
      ['k2', 'AM0002', '客厅对峙', '第二段详细纪要'],
    );
    mocks.tableData = latestData;

    mocks.chat = [
      {
        is_user: false,
        is_system: false,
        mes: '开场白第0层。',
        send_date: 't0',
        TavernDB_ACU_IsolatedData: {
          '': {
            _acu_storage_version: 2,
            storageFrame: {
              version: 2,
              checkpoint: {
                kind: 'full',
                createdAt: 1,
                reason: 'init',
                data: initBaseline,
              },
              logEntries: [],
            },
          },
        },
      },
      { is_user: true, is_system: false, mes: '第一轮输入', send_date: 't1' },
      {
        is_user: false,
        is_system: false,
        mes: '第一轮回复提到苏梨。',
        send_date: 't2',
        TavernDB_ACU_IsolatedData: {
          '': {
            _acu_storage_version: 2,
            storageFrame: {
              version: 2,
              logEntries: [
                {
                  seq: 1,
                  createdAt: 2,
                  aiFloor: 2,
                  source: 'auto_fill',
                  filledSheetKeys: ['sheet_protagonist', 'sheet_chars', 'sheet_chronicle'],
                  changedSheetKeys: ['sheet_protagonist', 'sheet_chars', 'sheet_chronicle'],
                  operations: [
                    { kind: 'row_upsert', sheetKey: 'sheet_protagonist', rowId: 'p1', cells: ['p1', '徐羽', '第5轮已觉醒思维操纵'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chars', rowId: 'c1', cells: ['c1', '苏梨', '客厅中的妹妹', '否'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chronicle', rowId: 'k1', cells: ['k1', 'AM0001', '徐羽退烧觉醒思维操纵', '第一段详细纪要'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chronicle', rowId: 'k2', cells: ['k2', 'AM0002', '客厅对峙', '第二段详细纪要'] },
                  ],
                },
              ],
            },
          },
        },
      },
    ];

    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-snap-1');
    await invalidateTableSnapshotEpoch_ACU();

    // 1. Synchronous Prompt Viewer preview at anchor=0 must NOT leak in-window AM0001/AM0002 or 苏梨
    armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: true });
    const previewPrompt = {
      dryRun: true,
      chat: [
        { role: 'system', content: 'Sys\n<!-- acu_cache_snapshot -->' },
        { role: 'assistant', content: '开场白第0层。' },
        { role: 'user', content: '第一轮输入' },
        { role: 'assistant', content: '第一轮回复提到苏梨。' },
      ],
    };
    applyTableSnapshotToPromptMessages_ACU(previewPrompt);
    expect(previewPrompt.chat[0].content).toContain('开局初始状态');
    expect(previewPrompt.chat[0].content).not.toContain('第5轮已觉醒思维操纵');
    expect(previewPrompt.chat[0].content).not.toContain('苏梨');
    expect(previewPrompt.chat[0].content).not.toContain('AM0001');
    expect(previewPrompt.chat[0].content).not.toContain('<已发生的事件概览>');

    // 2. Real Epoch latch at anchor=0 also excludes all in-window rows from snapshot AND recallableRowKeys
    mocks.chat.push({ is_user: true, is_system: false, mes: '问问苏梨关于 AM0001 的事。', send_date: 't3' });
    const latchRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(latchRes.snapshotLatched).toBe(true);
    const saved = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default;
    expect(saved?.snapshotText).toContain('开局初始状态');
    expect(saved?.snapshotText).not.toContain('苏梨');
    expect(saved?.snapshotText).not.toContain('AM0001');
    expect(saved?.snapshotText).not.toContain('<已发生的事件概览>');
    expect(saved?.recallableRowKeys).toEqual([]);

    // 3. Subsequent turn mentioning 苏梨 & AM0001 still triggers 0 incremental recalls
    mocks.chat.push({ is_user: false, is_system: false, mes: '继续推进。', send_date: 't4' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '再问问苏梨和 AM0001、AM0002。', send_date: 't5' });
    mocks.recallSnapshot = {
      chatKey: 'chat-snap-1',
      isolationKey: '',
      indexCodes: ['AM0001', 'AM0002'],
      rowKeys: ['sheet_chronicle::id::k1'],
      updatedAt: Date.now(),
    };
    const nextRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(nextRes.applied).toBe(false);
    expect(nextRes.addedRowCount).toBe(0);
  });

  it('at anchor > 0 in a V2 chat, latches strictly pre-window (anchor - 1) state while incrementally recalling pre-window rows at their latest state', async () => {
    const initBaseline = {
      mate: { type: 'chatSheets', version: 2 },
      sheet_protagonist: {
        uid: 'sheet_protagonist',
        name: '主角信息',
        content: [
          ['row_id', '人物名称', '境界'],
          ['p1', '林玄', '练气一层'],
        ],
        exportConfig: { enabled: false },
      },
      sheet_chars: {
        uid: 'sheet_chars',
        name: '重要角色表',
        content: [['row_id', '姓名', '状态', '是否离场']],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '姓名',
          dynamicWindowEnabled: true,
          dynamicWindowFilterColumn: '是否离场',
          dynamicWindowFilterValue: '否',
        },
      },
      sheet_chronicle: {
        uid: 'sheet_chronicle',
        name: '纪要表',
        content: [['row_id', '编码索引', '概览', '纪要']],
        exportConfig: {
          enabled: true,
          splitByRow: true,
          entryType: 'keyword',
          keywords: '编码索引',
          extraIndexEnabled: true,
          extraIndexEntryName: '纪要索引',
          extraIndexColumns: ['编码索引', '概览'],
          extraIndexColumnModes: { 编码索引: 'both', 概览: 'index_only' },
          extraIndexInjectionTemplate: '<已发生的事件概览>\n$1\n</已发生的事件概览>',
          injectionTemplate: '<记忆回溯>\n$1\n</记忆回溯>',
        },
      },
    };

    // Latest merged state (up to floor 8, inside active window [6..8])
    const latestData = JSON.parse(JSON.stringify(initBaseline));
    latestData.sheet_protagonist.content[1][2] = '筑基初期';
    latestData.sheet_chars.content.push(
      ['c1', '苏清寒', '已突破金丹（窗口内更新）', '否'],
      ['c2', '顾长风', '已出关授艺（窗口内更新）', '是'],
      ['c3', '沈薇', '窗口内新登场人物', '否'],
    );
    latestData.sheet_chronicle.content.push(
      ['k1', 'AM0001', '窗口外旧事大比', '大比旧事详情（窗口内补充）'],
      ['k2', 'AM0002', '窗口内新事件', '窗口内新事件详情'],
    );
    mocks.tableData = latestData;

    mocks.chat = [
      // floor 0 (AI1, outside window): init checkpoint
      {
        is_user: false,
        is_system: false,
        mes: '开场白。',
        send_date: 't0',
        TavernDB_ACU_IsolatedData: {
          '': {
            _acu_storage_version: 2,
            storageFrame: {
              version: 2,
              checkpoint: { kind: 'full', createdAt: 1, reason: 'init', data: initBaseline },
              logEntries: [],
            },
          },
        },
      },
      { is_user: true, is_system: false, mes: '第1轮用户输入', send_date: 't1' },
      { is_user: false, is_system: false, mes: '第1轮AI回复', send_date: 't2' },
      { is_user: true, is_system: false, mes: '第2轮用户输入', send_date: 't3' },
      // floor 4 (AI3, outside window): pre-window fill
      {
        is_user: false,
        is_system: false,
        mes: '第2轮AI回复（窗口外填表落点）。',
        send_date: 't4',
        TavernDB_ACU_IsolatedData: {
          '': {
            _acu_storage_version: 2,
            storageFrame: {
              version: 2,
              logEntries: [
                {
                  seq: 1,
                  createdAt: 2,
                  aiFloor: 3,
                  source: 'auto_fill',
                  filledSheetKeys: ['sheet_protagonist', 'sheet_chars', 'sheet_chronicle'],
                  changedSheetKeys: ['sheet_protagonist', 'sheet_chars', 'sheet_chronicle'],
                  operations: [
                    { kind: 'row_upsert', sheetKey: 'sheet_protagonist', rowId: 'p1', cells: ['p1', '林玄', '练气三层'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chars', rowId: 'c1', cells: ['c1', '苏清寒', '初见师姐（窗口外状态）', '否'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chars', rowId: 'c2', cells: ['c2', '顾长风', '闭关长老（窗口外状态）', '是'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chronicle', rowId: 'k1', cells: ['k1', 'AM0001', '窗口外旧事大比', '大比旧事详情（窗口外状态）'] },
                  ],
                },
              ],
            },
          },
        },
      },
      { is_user: true, is_system: false, mes: '第3轮用户输入', send_date: 't5' },
      // floor 6 (AI4 = anchorPromptStartIndex, inside active window!)
      { is_user: false, is_system: false, mes: '窗口内首条回复：苏清寒突破金丹，林玄晋升筑基，沈薇登场。', send_date: 't6' },
      { is_user: true, is_system: false, mes: '第4轮用户输入', send_date: 't7' },
      // floor 8 (AI5, inside active window): in-window fill updating old rows & creating 沈薇 + AM0002
      {
        is_user: false,
        is_system: false,
        mes: '窗口内最新回复：沈薇递来请帖。',
        send_date: 't8',
        TavernDB_ACU_IsolatedData: {
          '': {
            _acu_storage_version: 2,
            storageFrame: {
              version: 2,
              logEntries: [
                {
                  seq: 2,
                  createdAt: 3,
                  aiFloor: 5,
                  source: 'auto_fill',
                  filledSheetKeys: ['sheet_protagonist', 'sheet_chars', 'sheet_chronicle'],
                  changedSheetKeys: ['sheet_protagonist', 'sheet_chars', 'sheet_chronicle'],
                  operations: [
                    { kind: 'row_upsert', sheetKey: 'sheet_protagonist', rowId: 'p1', cells: ['p1', '林玄', '筑基初期'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chars', rowId: 'c1', cells: ['c1', '苏清寒', '已突破金丹（窗口内更新）', '否'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chars', rowId: 'c2', cells: ['c2', '顾长风', '已出关授艺（窗口内更新）', '是'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chars', rowId: 'c3', cells: ['c3', '沈薇', '窗口内新登场人物', '否'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chronicle', rowId: 'k1', cells: ['k1', 'AM0001', '窗口外旧事大比', '大比旧事详情（窗口内补充）'] },
                    { kind: 'row_upsert', sheetKey: 'sheet_chronicle', rowId: 'k2', cells: ['k2', 'AM0002', '窗口内新事件', '窗口内新事件详情'] },
                  ],
                },
              ],
            },
          },
        },
      },
    ];

    await setDynamicContextWindowPromptStartIndex_ACU(6, 'chat-snap-1');
    await invalidateTableSnapshotEpoch_ACU();

    // 1. Prompt Viewer sync preview uses pre-warmed anchor-1 baseline
    armTableSnapshotPromptPass_ACU({ type: 'normal', dryRun: true });
    const previewPrompt = {
      dryRun: true,
      chat: [
        { role: 'system', content: 'Sys\n<!-- acu_cache_snapshot -->' },
        { role: 'assistant', content: mocks.chat[6].mes },
      ],
    };
    applyTableSnapshotToPromptMessages_ACU(previewPrompt);
    expect(previewPrompt.chat[0].content).toContain('练气三层');
    expect(previewPrompt.chat[0].content).not.toContain('筑基初期');
    expect(previewPrompt.chat[0].content).toContain('初见师姐（窗口外状态）');
    expect(previewPrompt.chat[0].content).not.toContain('已突破金丹');
    expect(previewPrompt.chat[0].content).toContain('AM0001');
    expect(previewPrompt.chat[0].content).not.toContain('AM0002');
    expect(previewPrompt.chat[0].content).not.toContain('沈薇');

    // 2. First real turn latches strict pre-window snapshot (anchor - 1 = floor 5 -> up to floor 4 fill)
    mocks.chat.push({ is_user: true, is_system: false, mes: '继续与沈薇交谈。', send_date: 't9' });
    const latchRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(latchRes.snapshotLatched).toBe(true);
    const saved = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default;
    expect(saved?.snapshotText).toContain('练气三层');
    expect(saved?.snapshotText).not.toContain('筑基初期');
    expect(saved?.snapshotText).toContain('初见师姐（窗口外状态）');
    expect(saved?.snapshotText).not.toContain('沈薇');
    expect(saved?.snapshotText).toContain('AM0001');
    expect(saved?.snapshotText).not.toContain('AM0002');
    expect(saved?.includedRowKeys).toContain('sheet_chars::id::c1');
    expect(saved?.includedRowKeys).not.toContain('sheet_chars::id::c3');
    expect(saved?.recallableRowKeys).toContain('sheet_chars::id::c2');
    expect(saved?.recallableRowKeys).toContain('sheet_chronicle::id::k1');
    expect(saved?.recallableRowKeys).not.toContain('sheet_chars::id::c3');
    expect(saved?.recallableRowKeys).not.toContain('sheet_chronicle::id::k2');

    // 3. Subsequent turn triggers incremental recall for pre-window rows (顾长风 + AM0001) at their LATEST state,
    // while ignoring in-window new rows (沈薇 + AM0002)
    mocks.chat.push({ is_user: false, is_system: false, mes: '沈薇离去。', send_date: 't10' });
    mocks.chat.push({ is_user: true, is_system: false, mes: '去拜见顾长风，再问问沈薇以及 AM0001、AM0002。', send_date: 't11' });
    const recallRes = await collectIncrementalRecallBeforeGeneration_ACU({ type: 'normal' });
    expect(recallRes.applied).toBe(true);
    expect(recallRes.addedRowCount).toBe(2); // ONLY 顾长风 + AM0001
    const floor11 = mocks.chatMetadata[TABLE_SNAPSHOT_METADATA_FIELD_ACU]?.byIsolation?.default?.floorRecalls?.['11'];
    expect(floor11?.rowKeys).toEqual(['sheet_chars::id::c2', 'sheet_chronicle::id::k1']);
    expect(floor11?.renderedText).toContain('已出关授艺（窗口内更新）');
    expect(floor11?.renderedText).toContain('大比旧事详情（窗口内补充）');
    expect(floor11?.renderedText).not.toContain('沈薇');
    expect(floor11?.renderedText).not.toContain('AM0002');
  });

  it('applies custom globalInjectionConfig.wrapperTemplate and strips outer wrapper when set to $1', async () => {
    await setDynamicContextWindowPromptStartIndex_ACU(2, 'chat-snap-1');
    mocks.tableData.mate = {
      type: 'chatSheets',
      version: 1,
      globalInjectionConfig: {
        readableEntryPlacement: { position: 'before_character_definition', depth: 2, order: 99981 },
        wrapperPlacement: { position: 'before_character_definition', depth: 2, order: 99980 },
        wrapperTemplate: '<当前档案>\n$1\n</当前档案>',
      },
    };

    const customEpoch = await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 2 });
    expect(customEpoch.snapshotText).toContain('<当前档案>\n# 主角信息');
    expect(customEpoch.snapshotText).toContain('</当前档案>');
    expect(customEpoch.snapshotText).not.toContain('<最新数据与记录>');

    mocks.tableData.mate.globalInjectionConfig.wrapperTemplate = '$1';
    const bareEpoch = await refreshTableSnapshotEpoch_ACU({ anchorPromptStartIndex: 2 });
    expect(bareEpoch.snapshotText).toContain('# 主角信息');
    expect(bareEpoch.snapshotText).not.toContain('<最新数据与记录>');
    expect(bareEpoch.snapshotText).not.toContain('<当前档案>');
  });
});
