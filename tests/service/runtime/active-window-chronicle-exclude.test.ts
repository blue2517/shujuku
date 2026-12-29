import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  chat: [] as any[],
  chatMetadata: {} as Record<string, any>,
  tableData: null as any,
  vectorConfig: {
    dynamicContextWindowEnabled: true,
    dynamicContextWindowMaxAiRounds: 15,
    dynamicContextWindowKeepAiRounds: 4,
    dynamicContextWindowIdleShrinkMinutes: 120,
    dynamicContextWindowTableSnapshotEnabled: true,
    recentFixedExcludeCount: 1,
    recentFixedExcludeExpression: 'X/2-1',
    recentExcludeFollowActiveWindow: true,
  } as Record<string, any>,
  settings: {
    dataIsolationEnabled: false,
    dataIsolationCode: '',
    autoUpdateFrequency: 2,
  } as Record<string, any>,
}));

vi.mock('../../../src/shared/host-api', () => ({
  SillyTavern_API_ACU: {
    get chat() { return mocks.chat; },
    get chatMetadata() { return mocks.chatMetadata; },
  },
}));

vi.mock('../../../src/service/chat/chat-service', () => ({
  getChatArray_ACU: () => mocks.chat,
  saveChatMetadataToHost_ACU: vi.fn(async () => {}),
}));

vi.mock('../../../src/service/runtime/state-manager', () => ({
  get settings_ACU() { return mocks.settings; },
  get currentJsonTableData_ACU() { return mocks.tableData; },
  get currentChatFileIdentifier_ACU() { return 'chat-exclude-test'; },
  getCurrentIsolationKey_ACU: () => (mocks.settings.dataIsolationEnabled ? mocks.settings.dataIsolationCode : ''),
  independentTableStates_ACU: {},
}));

vi.mock('../../../src/service/vector/vector-memory-config', () => ({
  getCurrentVectorMemoryConfig_ACU: () => mocks.vectorConfig,
  isTableSnapshotCacheModeActive_ACU: () => true,
}));

vi.mock('../../../src/shared/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/shared/utils')>();
  return {
    ...actual,
    logDebug_ACU: vi.fn(),
    logWarn_ACU: vi.fn(),
    logError_ACU: vi.fn(),
  };
});

import {
  filterExcludedCodesFromRecallTagContent_ACU,
  resolveActiveWindowExcludedChronicleCodes_ACU,
} from '../../../src/service/runtime/active-window-chronicle-exclude';
import {
  __resetDynamicContextWindowStateForTests_ACU,
  setDynamicContextWindowPromptStartIndex_ACU,
} from '../../../src/service/runtime/dynamic-context-window';

function makeChronicleTable(codes: string[]) {
  return {
    mate: { type: 'chatSheets', version: 1 },
    sheet_chronicle: {
      uid: 'sheet_chronicle',
      name: '纪要表',
      content: [
        ['row_id', '编码索引', '概览'],
        ...codes.map((code, idx) => [`k${idx + 1}`, code, `${code} 概要`]),
      ],
    },
  };
}

function makeV2InitMsg(mes: string, initCodes: string[] = []) {
  return {
    is_user: false,
    is_system: false,
    mes,
    TavernDB_ACU_IsolatedData: {
      '': {
        _acu_storage_version: 2,
        storageFrame: {
          version: 2,
          checkpoint: {
            kind: 'full',
            createdAt: 1,
            reason: 'init',
            data: makeChronicleTable(initCodes),
          },
          logEntries: [],
        },
      },
    },
  };
}

function makeV2FillMsg(mes: string, aiFloor: number, addedCodes: Array<{ id: string; code: string }>) {
  return {
    is_user: false,
    is_system: false,
    mes,
    TavernDB_ACU_IsolatedData: {
      '': {
        _acu_storage_version: 2,
        storageFrame: {
          version: 2,
          logEntries: [
            {
              seq: aiFloor,
              createdAt: aiFloor * 10,
              aiFloor,
              source: 'auto_fill',
              filledSheetKeys: ['sheet_chronicle'],
              changedSheetKeys: ['sheet_chronicle'],
              operations: addedCodes.map(({ id, code }) => ({
                kind: 'row_upsert',
                sheetKey: 'sheet_chronicle',
                rowId: id,
                cells: [id, code, `${code} 概要`],
              })),
            },
          ],
        },
      },
    },
  };
}

describe('active-window-chronicle-exclude', () => {
  beforeEach(() => {
    __resetDynamicContextWindowStateForTests_ACU();
    mocks.chat = [];
    mocks.chatMetadata = {};
    mocks.tableData = null;
    mocks.vectorConfig.recentExcludeFollowActiveWindow = true;
    mocks.vectorConfig.dynamicContextWindowEnabled = true;
  });

  it('returns disabled when recentExcludeFollowActiveWindow is false', async () => {
    mocks.tableData = makeChronicleTable(['AM0001', 'AM0002']);
    const result = await resolveActiveWindowExcludedChronicleCodes_ACU({
      configInput: { recentExcludeFollowActiveWindow: false },
    });
    expect(result.active).toBe(false);
    expect(result.source).toBe('disabled');
    expect(result.excludedCodes).toEqual([]);
  });

  it('excludes exact in-window chronicle codes (AM0007, AM0008) for 16 AI turns with anchor at AI 13', async () => {
    // 16 AI turns, filled every 2 AI turns -> AM0001..AM0008
    // chat[0]=AI1(init), chat[1]=U1, chat[2]=AI2(AM0001), ..., chat[22]=AI12(AM0006),
    // chat[23]=U12, chat[24]=AI13, chat[25]=U13, chat[26]=AI14(AM0007), chat[27]=U14, chat[28]=AI15, chat[29]=U15, chat[30]=AI16(AM0008)
    const chat: any[] = [makeV2InitMsg('AI1')];
    for (let ai = 2; ai <= 16; ai += 1) {
      chat.push({ is_user: true, is_system: false, mes: `U${ai - 1}` });
      if (ai % 2 === 0) {
        const idx = ai / 2;
        const code = `AM${String(idx).padStart(4, '0')}`;
        chat.push(makeV2FillMsg(`AI${ai}`, ai, [{ id: `k${idx}`, code }]));
      } else {
        chat.push({ is_user: false, is_system: false, mes: `AI${ai}` });
      }
    }
    mocks.chat = chat;
    mocks.tableData = makeChronicleTable(['AM0001', 'AM0002', 'AM0003', 'AM0004', 'AM0005', 'AM0006', 'AM0007', 'AM0008']);

    // Anchor at index 24 (AI13..AI16 active = 4 AI rounds; AI1..AI12 omitted = AM0001..AM0006)
    await setDynamicContextWindowPromptStartIndex_ACU(24, 'chat-exclude-test');

    const result = await resolveActiveWindowExcludedChronicleCodes_ACU({
      configInput: mocks.vectorConfig,
    });

    expect(result.active).toBe(true);
    expect(result.source).toBe('v2_pre_window');
    expect(result.windowStartIndex).toBe(24);
    expect(result.activeAiRounds).toBe(4);
    expect(result.totalCodeCount).toBe(8);
    expect(result.preWindowCodeCount).toBe(6);
    expect(result.excludedCodes).toEqual(['AM0007', 'AM0008']);
  });

  it('excludes all non-init chronicle codes when anchor is 0 (full chat in active window)', async () => {
    mocks.chat = [
      makeV2InitMsg('AI1', ['AM0000']),
      { is_user: true, is_system: false, mes: 'U1' },
      makeV2FillMsg('AI2', 2, [{ id: 'k1', code: 'AM0001' }]),
    ];
    mocks.tableData = makeChronicleTable(['AM0000', 'AM0001']);
    await setDynamicContextWindowPromptStartIndex_ACU(0, 'chat-exclude-test');

    const result = await resolveActiveWindowExcludedChronicleCodes_ACU({
      configInput: mocks.vectorConfig,
    });

    expect(result.active).toBe(true);
    expect(result.source).toBe('anchor_zero');
    expect(result.preWindowCodeCount).toBe(1);
    expect(result.excludedCodes).toEqual(['AM0001']);
  });

  it('falls back gracefully on non-V2 chats', async () => {
    mocks.chat = [
      { is_user: false, is_system: false, mes: 'AI1' },
      { is_user: true, is_system: false, mes: 'U1' },
      { is_user: false, is_system: false, mes: 'AI2' },
    ];
    mocks.tableData = makeChronicleTable(['AM0001', 'AM0002']);

    const result = await resolveActiveWindowExcludedChronicleCodes_ACU({
      configInput: mocks.vectorConfig,
    });

    expect(result.active).toBe(false);
    expect(result.source).toBe('fallback_non_v2');
    expect(result.excludedCodes).toEqual([]);
  });
});

describe('filterExcludedCodesFromRecallTagContent_ACU', () => {
  it('strips excluded codes from comma/Chinese-comma lists and drops empty result cleanly', () => {
    expect(
      filterExcludedCodesFromRecallTagContent_ACU('AM0001, AM0002, AM0007, AM0008', ['AM0007', 'AM0008']),
    ).toBe('AM0001, AM0002');

    expect(
      filterExcludedCodesFromRecallTagContent_ACU('AM0007, AM0008', ['AM0007', 'AM0008']),
    ).toBe('');

    expect(
      filterExcludedCodesFromRecallTagContent_ACU('AM0001、AM0007、AM0002', ['AM0007']),
    ).toBe('AM0001, AM0002');
  });

  it('preserves non-matching codes with shared prefixes and removes emptied grouped lines', () => {
    expect(
      filterExcludedCodesFromRecallTagContent_ACU('AM0001, AM00010, AM0002', ['AM0001']),
    ).toBe('AM00010, AM0002');

    expect(
      filterExcludedCodesFromRecallTagContent_ACU('days: AM0001, AM0002\nnow: AM0007, AM0008\n- AM0007', ['AM0007', 'AM0008']),
    ).toBe('days: AM0001, AM0002');
  });
});
