import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  chat: [] as any[],
  chatMetadata: {} as Record<string, any>,
  chatId: 'chat-dyn-1',
  saveMetadata: vi.fn(),
  saveChat: vi.fn(),
  vectorConfig: {
    recentFixedExcludeCount: 5,
    recentFixedExcludeExpression: '',
    dynamicContextWindowEnabled: false,
    dynamicContextWindowMaxAiRounds: 15,
    dynamicContextWindowKeepAiRounds: 5,
    dynamicContextWindowIdleShrinkMinutes: 120,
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
}));

vi.mock('../../../src/service/runtime/state-manager', () => ({
  currentChatFileIdentifier_ACU: 'chat-dyn-1',
  isQuietLikeGeneration_ACU: (type: any, params: any) =>
    type === 'quiet' || (typeof params?.quiet_prompt === 'string' && params.quiet_prompt.trim().length > 0),
}));

import {
  evaluateRecentExcludeExpression_ACU,
  normalizeRecentExcludeExpression_ACU,
  parseRecentExcludeRule_ACU,
} from '../../../src/shared/recent-exclude-expression';
import {
  __resetDynamicContextWindowStateForTests_ACU,
  applyDynamicContextWindowBeforeGeneration_ACU,
  armPromptOnlyDynamicContextWindowMask_ACU,
  computeDynamicContextWindowRecalcAnchor_ACU,
  computeDynamicContextWindowShrinkPlan_ACU,
  disarmPromptOnlyDynamicContextWindowMask_ACU,
  getActiveContextWindowStats_ACU,
  getDynamicContextWindowLastTouchAt_ACU,
  getDynamicContextWindowPromptStartIndex_ACU,
  hasStoredDynamicContextWindowAnchor_ACU,
  initializeDynamicContextWindowIfNeeded_ACU,
  recalculateDynamicContextWindowAnchor_ACU,
  resetDynamicContextWindowAnchor_ACU,
  resolveEffectiveRecentExcludeCount_ACU,
  restoreAllHiddenFloors_ACU,
  setDynamicContextWindowPromptStartIndex_ACU,
  shrinkDynamicContextWindowNow_ACU,
  touchDynamicContextWindowActivity_ACU,
} from '../../../src/service/runtime/dynamic-context-window';

function buildRoundsChat(aiRoundCount: number, opts?: { withOpening?: boolean; trailingUser?: boolean }): any[] {
  const chat: any[] = [];
  if (opts?.withOpening !== false) {
    chat.push({ is_user: false, is_system: false, mes: '开场白第 0 楼', send_date: '2026-12-06T00:00:00Z' });
  }
  for (let i = 1; i <= aiRoundCount; i += 1) {
    chat.push({ is_user: true, is_system: false, mes: `用户输入 ${i}`, send_date: `2026-12-06T00:${String(i).padStart(2, '0')}:00Z` });
    chat.push({ is_user: false, is_system: false, mes: `AI回复 ${i}`, send_date: `2026-12-06T00:${String(i).padStart(2, '0')}:30Z` });
  }
  if (opts?.trailingUser) {
    chat.push({ is_user: true, is_system: false, mes: '待发送的新用户输入' });
  }
  return chat;
}

describe('recent-exclude-expression & prompt-only dynamic-context-window', () => {
  beforeEach(() => {
    mocks.chat = [];
    mocks.chatMetadata = {};
    mocks.chatId = 'chat-dyn-1';
    mocks.saveMetadata = vi.fn(async () => {});
    mocks.saveChat = vi.fn(async () => {});
    mocks.vectorConfig = {
      recentFixedExcludeCount: 5,
      recentFixedExcludeExpression: '',
      dynamicContextWindowEnabled: false,
      dynamicContextWindowMaxAiRounds: 15,
      dynamicContextWindowKeepAiRounds: 5,
      dynamicContextWindowIdleShrinkMinutes: 120,
    };
    __resetDynamicContextWindowStateForTests_ACU();
  });

  it('parseRecentExcludeRule_ACU 与 normalizeRecentExcludeExpression_ACU 支持非负整数及含 X 的安全四则运算（向下取整）', () => {
    expect(parseRecentExcludeRule_ACU(0)).toEqual({ valid: true, mode: 'static', count: 0, normalizedText: '0' });
    expect(parseRecentExcludeRule_ACU(' 5 ')).toEqual({ valid: true, mode: 'static', count: 5, normalizedText: '5' });

    const expectDynamic = (raw: string, expectedNormalized: string, cases: Array<[number, number]>) => {
      const parsed = parseRecentExcludeRule_ACU(raw);
      expect(parsed.valid).toBe(true);
      if (parsed.valid && parsed.mode === 'dynamic') {
        expect(parsed.normalizedText).toBe(expectedNormalized);
        for (const [x, expected] of cases) {
          expect(parsed.evaluate(x)).toBe(expected);
          expect(evaluateRecentExcludeExpression_ACU(raw, x)).toBe(expected);
        }
      } else {
        throw new Error(`Expected dynamic rule for ${raw}`);
      }
    };

    expectDynamic('x', 'X', [[0, 0], [5, 5]]);
    expectDynamic('X-2', 'X-2', [[0, 0], [2, 0], [7, 5]]);
    expectDynamic(' x - 4 ', 'X-4', [[3, 0], [7, 3]]);
    expectDynamic('x/2-1', 'X/2-1', [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [4, 1],
      [5, 1],
      [6, 2],
      [15, 6],
    ]);
    expectDynamic(' ( x - 2 ) / 2 ', '(X-2)/2', [[1, 0], [5, 1], [6, 2]]);
    expectDynamic('X + 2', 'X+2', [[0, 2], [5, 7]]);
    expectDynamic('X * 0.5 - 1', 'X*0.5-1', [[5, 1], [6, 2]]);
    expectDynamic('2 * (X - 1) / 3', '2*(X-1)/3', [[1, 0], [5, 2], [7, 4]]);
    // 浮点精度补偿（100 * 0.29 在 IEEE-754 中约为 28.999999999999996）
    expectDynamic('X*0.29', 'X*0.29', [[100, 29]]);
    // 运行时变量做除数时除 0 安全降级为 0
    expectDynamic('10/X', '10/X', [[0, 0], [3, 3]]);

    expect(parseRecentExcludeRule_ACU('')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU(-1)).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('-1')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('1+2')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('2.5')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('X/0')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('X/(2-2)')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('2X')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('X+')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('(X-1')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('abc')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('X^2')).toEqual({ valid: false });
    expect(parseRecentExcludeRule_ACU('X+2.')).toEqual({ valid: false });

    expect(normalizeRecentExcludeExpression_ACU('x - 2')).toBe('X-2');
    expect(normalizeRecentExcludeExpression_ACU(' ( x / 2 ) - 1 ')).toBe('(X/2)-1');
    expect(normalizeRecentExcludeExpression_ACU('5')).toBe('');
    expect(normalizeRecentExcludeExpression_ACU('invalid')).toBe('');
    expect(normalizeRecentExcludeExpression_ACU('X/0')).toBe('');
    expect(evaluateRecentExcludeExpression_ACU('invalid', 5)).toBeNull();
  });

  it('getActiveContextWindowStats_ACU 与 resolveEffectiveRecentExcludeCount_ACU 支持 anchor 与手动隐藏边界下的 X-2 / X/2-1 / (X-2)/2 求值', async () => {
    mocks.chat = buildRoundsChat(6, { withOpening: true, trailingUser: true });
    // 第0楼开场白 + 6轮AI = 7 个 AI 楼层
    const statsBefore = getActiveContextWindowStats_ACU(mocks.chat);
    expect(statsBefore.activeAiRounds).toBe(7);
    expect(statsBefore.activeFloorCount).toBe(13);
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: 'X-2' }, mocks.chat).count).toBe(5);
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: 'X/2-1' }, mocks.chat)).toEqual({
      count: 2,
      mode: 'dynamic',
      expression: 'X/2-1',
      activeAiRounds: 7,
    });
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: '(X-2)/2' }, mocks.chat).count).toBe(2);

    // 将提示词锚点推进到索引 7（省略前 0..6 层），但不修改任何消息的 is_system
    await setDynamicContextWindowPromptStartIndex_ACU(7);
    const statsAfterAnchor = getActiveContextWindowStats_ACU(mocks.chat);
    expect(statsAfterAnchor.promptStartIndex).toBe(7);
    expect(statsAfterAnchor.promptExcludedFloorCount).toBe(7);
    expect(statsAfterAnchor.activeAiRounds).toBe(3);
    expect(mocks.chat.every((m) => m.is_system === false)).toBe(true);

    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeCount: 4 }, mocks.chat)).toEqual({
      count: 4,
      mode: 'static',
      expression: '',
      activeAiRounds: 0,
    });
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: 'X' }, mocks.chat)).toEqual({
      count: 3,
      mode: 'dynamic',
      expression: 'X',
      activeAiRounds: 3,
    });
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: 'X-2' }, mocks.chat)).toEqual({
      count: 1,
      mode: 'dynamic',
      expression: 'X-2',
      activeAiRounds: 3,
    });
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: 'X/2-1' }, mocks.chat).count).toBe(0);
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: 'X-9' }, mocks.chat).count).toBe(0);

    // 若用户自己用 /hide 隐藏了第 8 层（AI回复 4），活跃窗口会在索引 8 处断开，仅剩第 5、6 轮（2 轮 AI）
    mocks.chat[8].is_system = true;
    const statsWithManualHide = getActiveContextWindowStats_ACU(mocks.chat);
    expect(statsWithManualHide.activeAiRounds).toBe(2);
    expect(resolveEffectiveRecentExcludeCount_ACU({ recentFixedExcludeExpression: 'X-1' }, mocks.chat).count).toBe(1);
  });

  it('活跃 AI 轮次 <= N 且未超时不推进锚点；超过 N 时仅推进 chatMetadata 锚点（含第 0 楼），绝不修改 chat[i].is_system 或触发 saveChat', async () => {
    mocks.vectorConfig.dynamicContextWindowEnabled = true;
    mocks.vectorConfig.dynamicContextWindowMaxAiRounds = 15;
    mocks.vectorConfig.dynamicContextWindowKeepAiRounds = 5;
    mocks.chat = buildRoundsChat(15, { withOpening: false, trailingUser: true });

    const withinRes = await applyDynamicContextWindowBeforeGeneration_ACU({
      type: 'normal',
      params: {},
      dryRun: false,
      source: 'generation_after_commands',
      now: 10_000,
    });
    expect(withinRes.applied).toBe(false);
    expect(withinRes.reason).toBe('within_window');
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(0);
    expect(mocks.saveMetadata).not.toHaveBeenCalled();

    // 带第 0 楼开场白 + 15 轮 = 16 个活跃 AI 楼层，超过 maxAiRounds=15，触发收缩回 M=5
    __resetDynamicContextWindowStateForTests_ACU();
    mocks.chat = buildRoundsChat(15, { withOpening: true, trailingUser: true });

    const shrinkRes = await applyDynamicContextWindowBeforeGeneration_ACU({
      type: 'normal',
      params: {},
      dryRun: false,
      source: 'generation_after_commands',
      now: 20_000,
    });

    expect(shrinkRes.applied).toBe(true);
    expect(shrinkRes.reason).toBe('max_floors');
    expect(shrinkRes.activeAiRoundsBefore).toBe(16);
    expect(shrinkRes.activeAiRoundsAfter).toBe(5);
    expect(shrinkRes.hiddenCount).toBe(22);
    expect(shrinkRes.promptStartIndex).toBe(22);
    expect(mocks.chat[shrinkRes.promptStartIndex].is_user).toBe(false);
    expect(mocks.chatMetadata.TavernDB_ACU_DynamicWindowPromptStartIndex).toBe(22);
    expect(mocks.saveMetadata).toHaveBeenCalledTimes(1);
    expect(mocks.saveChat).not.toHaveBeenCalled();
    // UI 侧所有楼层均未持久化隐藏
    expect(mocks.chat.every((m) => m.is_system === false)).toBe(true);
  });

  it('armPromptOnlyDynamicContextWindowMask_ACU 仅在内存临时标记 [0..promptStartIndex-1]，disarm 完整恢复且保留用户手动隐藏楼层', async () => {
    mocks.vectorConfig.dynamicContextWindowEnabled = true;
    mocks.chat = buildRoundsChat(8, { withOpening: true, trailingUser: true });
    // 模拟用户在第 3 层早就手动 /hide 过
    mocks.chat[3].is_system = true;
    await setDynamicContextWindowPromptStartIndex_ACU(9);

    const armed = armPromptOnlyDynamicContextWindowMask_ACU({ type: 'normal', params: {}, dryRun: false });
    expect(armed).toEqual({ armed: true, maskedCount: 8, promptStartIndex: 9 });
    for (let i = 0; i < 9; i += 1) {
      expect(mocks.chat[i].is_system).toBe(true);
    }
    expect(mocks.chat[9].is_system).toBe(false);

    // 在内存屏蔽激活期间统计活跃轮数，仍正确反映 [9..16]
    expect(getActiveContextWindowStats_ACU(mocks.chat).activeAiRounds).toBe(4);

    // 提示词组装完毕后 disarm：恢复动态屏蔽的 8 层，保留第 3 层用户原有手动隐藏
    const restored = disarmPromptOnlyDynamicContextWindowMask_ACU('chat_completion_prompt_ready');
    expect(restored).toBe(8);
    expect(mocks.chat[0].is_system).toBe(false);
    expect(mocks.chat[3].is_system).toBe(true);
    expect(mocks.chat[8].is_system).toBe(false);
  });

  it('空闲超时 >= 120 分钟且活跃 > M 时顺手收缩；未超 120 分钟或 idle=0 时不触发', () => {
    const chat = buildRoundsChat(8, { withOpening: true, trailingUser: false });
    const t0 = 1_000_000;

    expect(
      computeDynamicContextWindowShrinkPlan_ACU(chat, {
        maxAiRounds: 15,
        keepAiRounds: 5,
        idleShrinkMinutes: 120,
        lastTouchAt: t0,
        now: t0 + 119 * 60_000,
      }).shouldShrink,
    ).toBe(false);

    expect(
      computeDynamicContextWindowShrinkPlan_ACU(chat, {
        maxAiRounds: 15,
        keepAiRounds: 5,
        idleShrinkMinutes: 0,
        lastTouchAt: t0,
        now: t0 + 180 * 60_000,
      }).shouldShrink,
    ).toBe(false);

    const timedOut = computeDynamicContextWindowShrinkPlan_ACU(chat, {
      maxAiRounds: 15,
      keepAiRounds: 5,
      idleShrinkMinutes: 120,
      lastTouchAt: t0,
      now: t0 + 120 * 60_000,
    });
    expect(timedOut.shouldShrink).toBe(true);
    expect(timedOut.reason).toBe('idle_timeout');
    expect(timedOut.keepStartIndex).toBe(8);
    expect(timedOut.newlyExcludedCount).toBe(8);
    expect(chat[timedOut.keepStartIndex].is_user).toBe(false);
  });

  it('apply 跳过 dryRun/regenerate/swipe/quiet/automatic/防重；arm 为 dryRun/regenerate/swipe 生效但跳过 quiet/automatic/_acu_plot_aborted', async () => {
    mocks.vectorConfig.dynamicContextWindowEnabled = true;
    mocks.vectorConfig.dynamicContextWindowMaxAiRounds = 4;
    mocks.vectorConfig.dynamicContextWindowKeepAiRounds = 2;
    mocks.chat = buildRoundsChat(6, { withOpening: true, trailingUser: true });

    expect((await applyDynamicContextWindowBeforeGeneration_ACU({ type: 'normal', params: {}, dryRun: true })).skipped).toBe(true);
    expect((await applyDynamicContextWindowBeforeGeneration_ACU({ type: 'quiet', params: {} })).skipped).toBe(true);
    expect((await applyDynamicContextWindowBeforeGeneration_ACU({ type: 'normal', params: { quiet_prompt: 'bg' } })).skipped).toBe(true);
    expect((await applyDynamicContextWindowBeforeGeneration_ACU({ type: 'normal', params: { automatic_trigger: true } })).skipped).toBe(true);
    expect((await applyDynamicContextWindowBeforeGeneration_ACU({ type: 'regenerate', params: {} })).skipped).toBe(true);
    expect((await applyDynamicContextWindowBeforeGeneration_ACU({ type: 'swipe', params: {} })).skipped).toBe(true);
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(0);

    const first = await applyDynamicContextWindowBeforeGeneration_ACU({
      type: 'tavernhelper',
      params: {},
      dryRun: false,
      now: 50_000,
    });
    expect(first.applied).toBe(true);
    expect(first.promptStartIndex).toBeGreaterThan(0);

    const second = await applyDynamicContextWindowBeforeGeneration_ACU({
      type: 'normal',
      params: {},
      dryRun: false,
      now: 50_500,
    });
    expect(second.skipped).toBe(true);
    expect(second.reason).toBe('deduped_pre_gen');
    expect(getDynamicContextWindowLastTouchAt_ACU()).toBe(50_000);

    // 验证 arm 跳过条件
    expect(armPromptOnlyDynamicContextWindowMask_ACU({ type: 'quiet', params: {} }).armed).toBe(false);
    expect(armPromptOnlyDynamicContextWindowMask_ACU({ type: 'normal', params: { automatic_trigger: true } }).armed).toBe(false);
    expect(armPromptOnlyDynamicContextWindowMask_ACU({ type: 'normal', params: { _acu_plot_aborted: true } }).armed).toBe(false);

    // 验证 dryRun / regenerate / swipe 依然挂载现有锚点屏蔽，以便提示词预览或重生成保持一致前缀
    expect(armPromptOnlyDynamicContextWindowMask_ACU({ type: 'normal', params: {}, dryRun: true }).armed).toBe(true);
    disarmPromptOnlyDynamicContextWindowMask_ACU('test');
    expect(armPromptOnlyDynamicContextWindowMask_ACU({ type: 'regenerate', params: {}, dryRun: false }).armed).toBe(true);
    disarmPromptOnlyDynamicContextWindowMask_ACU('test');
    expect(armPromptOnlyDynamicContextWindowMask_ACU({ type: 'swipe', params: {}, dryRun: false }).armed).toBe(true);
    disarmPromptOnlyDynamicContextWindowMask_ACU('test');
  });

  it('支持手动立即收缩与重置提示词窗口，且全程不改变聊天消息的 is_system', async () => {
    mocks.vectorConfig.dynamicContextWindowMaxAiRounds = 15;
    mocks.vectorConfig.dynamicContextWindowKeepAiRounds = 3;
    mocks.chat = buildRoundsChat(6, { withOpening: true });

    touchDynamicContextWindowActivity_ACU('chat-dyn-1', 123_456);
    expect(getDynamicContextWindowLastTouchAt_ACU('chat-dyn-1')).toBe(123_456);

    const shrink = await shrinkDynamicContextWindowNow_ACU();
    expect(shrink.ok).toBe(true);
    expect(shrink.activeAiRoundsAfter).toBe(3);
    expect(shrink.hiddenCount).toBe(8);
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(8);
    expect(mocks.chat[8].is_user).toBe(false);
    expect(mocks.chat.every((m) => m.is_system === false)).toBe(true);

    // 兼容旧版遗留在用户楼层上的锚点（如索引 7）：手动立即收缩会将其对齐到保留 AI 楼层（索引 8）
    await setDynamicContextWindowPromptStartIndex_ACU(7);
    const alignLegacy = await shrinkDynamicContextWindowNow_ACU();
    expect(alignLegacy).toEqual({
      ok: true,
      hiddenCount: 1,
      activeAiRoundsBefore: 3,
      activeAiRoundsAfter: 3,
    });
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(8);

    const reset = await resetDynamicContextWindowAnchor_ACU();
    expect(reset).toEqual({ ok: true, restoredCount: 8 });
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(0);
    expect(await restoreAllHiddenFloors_ACU()).toEqual({ ok: true, restoredCount: 0 });
  });

  it('computeDynamicContextWindowRecalcAnchor_ACU 与 recalculateDynamicContextWindowAnchor_ACU 按满 N 截回 M 周期反推活跃轮数并保留手动隐藏边界', async () => {
    mocks.vectorConfig.dynamicContextWindowMaxAiRounds = 15;
    mocks.vectorConfig.dynamicContextWindowKeepAiRounds = 5;

    // 15 轮（无开场白）：未超限，全部活跃，起点 0
    expect(
      computeDynamicContextWindowRecalcAnchor_ACU(buildRoundsChat(15, { withOpening: false }), {
        maxAiRounds: 15,
        keepAiRounds: 5,
      }),
    ).toEqual({
      totalAiRounds: 15,
      targetActiveAiRounds: 15,
      targetPromptStartIndex: 0,
      boundaryStartIndex: 0,
    });

    // N=15, M=5（step=11）下的锯齿周期：16->5, 23->12, 26->15, 27->5
    expect(
      computeDynamicContextWindowRecalcAnchor_ACU(buildRoundsChat(16, { withOpening: false }), {
        maxAiRounds: 15,
        keepAiRounds: 5,
      }).targetActiveAiRounds,
    ).toBe(5);
    expect(
      computeDynamicContextWindowRecalcAnchor_ACU(buildRoundsChat(23, { withOpening: false }), {
        maxAiRounds: 15,
        keepAiRounds: 5,
      }),
    ).toEqual({
      totalAiRounds: 23,
      targetActiveAiRounds: 12,
      // 保留最新 12 轮（第 12..23 轮），起点直接落入第 12 轮 AI 回复（索引 23）
      targetPromptStartIndex: 23,
      boundaryStartIndex: 0,
    });
    expect(
      computeDynamicContextWindowRecalcAnchor_ACU(buildRoundsChat(26, { withOpening: false }), {
        maxAiRounds: 15,
        keepAiRounds: 5,
      }).targetActiveAiRounds,
    ).toBe(15);
    expect(
      computeDynamicContextWindowRecalcAnchor_ACU(buildRoundsChat(27, { withOpening: false }), {
        maxAiRounds: 15,
        keepAiRounds: 5,
      }).targetActiveAiRounds,
    ).toBe(5);

    // 存在手动 /hide 时仅统计其后的 AI 轮次
    const manualChat = buildRoundsChat(23, { withOpening: false });
    // 手动隐藏索引 25（第 13 轮 AI），其后仅剩第 14..23 共 10 轮 AI <= 15
    manualChat[25].is_system = true;
    expect(
      computeDynamicContextWindowRecalcAnchor_ACU(manualChat, {
        maxAiRounds: 15,
        keepAiRounds: 5,
      }),
    ).toEqual({
      totalAiRounds: 10,
      targetActiveAiRounds: 10,
      targetPromptStartIndex: 0,
      boundaryStartIndex: 26,
    });

    // 手动「重算窗口」vs「重置窗口」：先把 23 轮聊天收缩成 5 轮，再重算应回到 12 轮，再重置应回到 0（23 轮）
    mocks.chat = buildRoundsChat(23, { withOpening: false, trailingUser: true });
    await shrinkDynamicContextWindowNow_ACU();
    expect(getActiveContextWindowStats_ACU(mocks.chat).activeAiRounds).toBe(5);

    const recalcRes = await recalculateDynamicContextWindowAnchor_ACU();
    expect(recalcRes).toEqual({
      ok: true,
      changed: true,
      prevPromptStartIndex: 37,
      promptStartIndex: 23,
      activeAiRoundsBefore: 5,
      activeAiRoundsAfter: 12,
      totalAiRounds: 23,
    });
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(23);

    const fullReset = await resetDynamicContextWindowAnchor_ACU();
    expect(fullReset).toEqual({ ok: true, restoredCount: 23 });
    expect(getActiveContextWindowStats_ACU(mocks.chat).activeAiRounds).toBe(23);
  });

  it('删楼导致原锚点越界时自动按当前总轮数重算，而非粗暴归零', async () => {
    mocks.vectorConfig.dynamicContextWindowMaxAiRounds = 15;
    mocks.vectorConfig.dynamicContextWindowKeepAiRounds = 5;
    // 假设原先聊到 40 轮，锚点在 71（只保留 36..40）
    await setDynamicContextWindowPromptStartIndex_ACU(71);

    // 玩家删除了大量旧楼/回档后仅剩 23 轮（46 层 + 1 待发送用户楼层 = 47 层），71 已越界
    mocks.chat = buildRoundsChat(23, { withOpening: false, trailingUser: true });
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(23);
    expect(getActiveContextWindowStats_ACU(mocks.chat).activeAiRounds).toBe(12);

    // 删到只剩 10 轮（<= 15）时，重算应回到 0
    mocks.chat = buildRoundsChat(10, { withOpening: false });
    expect(getDynamicContextWindowPromptStartIndex_ACU(mocks.chat)).toBe(0);
    expect(getActiveContextWindowStats_ACU(mocks.chat).activeAiRounds).toBe(10);
  });

  it('首次对未初始化锚点的长对话启用或首轮生成时，按规则自动重算窗口而非直接一刀切到 M', async () => {
    mocks.vectorConfig.dynamicContextWindowEnabled = true;
    mocks.vectorConfig.dynamicContextWindowMaxAiRounds = 15;
    mocks.vectorConfig.dynamicContextWindowKeepAiRounds = 5;
    mocks.chat = buildRoundsChat(23, { withOpening: false, trailingUser: true });

    expect(hasStoredDynamicContextWindowAnchor_ACU()).toBe(false);
    const initRes = await initializeDynamicContextWindowIfNeeded_ACU({ now: 90_000 });
    expect(initRes).toEqual({
      initialized: true,
      promptStartIndex: 23,
      activeAiRoundsBefore: 23,
      activeAiRoundsAfter: 12,
      totalAiRounds: 23,
    });
    expect(hasStoredDynamicContextWindowAnchor_ACU()).toBe(true);
    // 再次调用不会重复覆盖已有锚点
    expect((await initializeDynamicContextWindowIfNeeded_ACU()).initialized).toBe(false);

    // 若之前未手动走初始化，首次发送消息前也会按 initial_recalc 初始化为 12 轮
    __resetDynamicContextWindowStateForTests_ACU();
    mocks.chatMetadata = {};
    mocks.chat = buildRoundsChat(23, { withOpening: false, trailingUser: true });
    const preGenRes = await applyDynamicContextWindowBeforeGeneration_ACU({
      type: 'normal',
      params: {},
      dryRun: false,
      now: 95_000,
    });
    expect(preGenRes).toEqual({
      applied: true,
      reason: 'initial_recalc',
      hiddenCount: 23,
      promptStartIndex: 23,
      activeAiRoundsBefore: 23,
      activeAiRoundsAfter: 12,
    });
  });

  it('多楼层合填跨边界时自动对齐窗口起点到最近的填表落点（优先向前回退多保留 1 轮，且幂等不循环）', async () => {
    const attachV2FillFrame = (msg: any, aiFloor: number, isInit = false) => {
      msg.TavernDB_ACU_IsolatedData = {
        '': {
          _acu_storage_version: 2,
          storageFrame: {
            version: 2,
            ...(isInit
              ? {
                  checkpoint: {
                    kind: 'full',
                    createdAt: 1,
                    reason: 'init',
                    data: { mate: { type: 'chatSheets', version: 2 } },
                  },
                }
              : {}),
            logEntries: isInit
              ? []
              : [
                  {
                    seq: aiFloor,
                    createdAt: aiFloor * 1000,
                    aiFloor,
                    source: 'auto_fill',
                    filledSheetKeys: ['sheet_chronicle', 'sheet_chars'],
                    changedSheetKeys: ['sheet_chronicle'],
                    operations: [],
                  },
                ],
          },
        },
      };
    };

    // 开场白(AI1=chat[0])为 init，后续每 2 层合填落在奇数 AI 楼层：AI 3, 5, 7, ..., 27
    mocks.chat = buildRoundsChat(26, { withOpening: true, trailingUser: false });
    attachV2FillFrame(mocks.chat[0], 1, true);
    for (let aiFloor = 3; aiFloor <= 27; aiFloor += 2) {
      attachV2FillFrame(mocks.chat[(aiFloor - 1) * 2], aiFloor, false);
    }

    // 总计 27 轮 AI（chat[0], chat[2], ..., chat[52]），N=15, M=5：
    // 理论重算保留 5 轮 -> AI 23..27 (rawStart=chat[44])；
    // 但紧邻窗口前的 AI 22 (chat[42]) 未填表（与 AI 23 合填并存在 chat[44]），
    // 因此自动向前回退 1 轮对齐到 AI 22 (chat[42])，保留 6 轮（AI 22..27），窗口外最后一层 AI 21 (chat[40]) 恰好为填表落点！
    const recalc = computeDynamicContextWindowRecalcAnchor_ACU(mocks.chat, {
      maxAiRounds: 15,
      keepAiRounds: 5,
    });
    expect(recalc.totalAiRounds).toBe(27);
    expect(recalc.targetPromptStartIndex).toBe(42); // AI 22
    expect(recalc.targetActiveAiRounds).toBe(6);

    // 收缩同样对齐到 chat[42]，且当锚点已在 chat[42] 时（活跃 6 轮 > M=5），空闲/手动收缩不会再次劈开合填批次（幂等）
    await setDynamicContextWindowPromptStartIndex_ACU(22); // AI 12 (上一轮收缩位置，活跃 16 轮 > 15)
    const shrinkPlan = computeDynamicContextWindowShrinkPlan_ACU(mocks.chat, {
      maxAiRounds: 15,
      keepAiRounds: 5,
      idleShrinkMinutes: 120,
      lastTouchAt: 0,
    });
    expect(shrinkPlan.shouldShrink).toBe(true);
    expect(shrinkPlan.keepStartIndex).toBe(42); // AI 22

    await setDynamicContextWindowPromptStartIndex_ACU(42);
    const idempotentIdlePlan = computeDynamicContextWindowShrinkPlan_ACU(mocks.chat, {
      maxAiRounds: 15,
      keepAiRounds: 5,
      idleShrinkMinutes: 120,
      lastTouchAt: 1_000,
      now: 1_000 + 200 * 60_000,
    });
    expect(idempotentIdlePlan.shouldShrink).toBe(false);
    expect(idempotentIdlePlan.keepStartIndex).toBe(42);

    // 极端配置 N=6, M=5（向前回退 1 轮会达到 maxAiRounds=6，没有增长余量）：
    // 兜底向前对齐到 AI 24 (chat[46])，使窗口外最后一层落在 AI 23 (chat[44]，已完成填表)，保留 4 轮
    await setDynamicContextWindowPromptStartIndex_ACU(38); // AI 20..27 (8 轮 > 6)
    const tightShrinkPlan = computeDynamicContextWindowShrinkPlan_ACU(mocks.chat, {
      maxAiRounds: 6,
      keepAiRounds: 5,
      idleShrinkMinutes: 0,
      lastTouchAt: 0,
    });
    expect(tightShrinkPlan.shouldShrink).toBe(true);
    expect(tightShrinkPlan.keepStartIndex).toBe(46); // AI 24

    // 保护机制：若用户很久以前停用自动填表（最后填表在 AI 11，之后 16 轮全无填表），不会把窗口拖回 AI 12
    const staleChat = buildRoundsChat(26, { withOpening: true, trailingUser: false });
    attachV2FillFrame(staleChat[0], 1, true);
    for (let aiFloor = 3; aiFloor <= 11; aiFloor += 2) {
      attachV2FillFrame(staleChat[(aiFloor - 1) * 2], aiFloor, false);
    }
    const staleRecalc = computeDynamicContextWindowRecalcAnchor_ACU(staleChat, {
      maxAiRounds: 15,
      keepAiRounds: 5,
    });
    expect(staleRecalc.targetPromptStartIndex).toBe(44); // 保持原 M=5，不回拖 11 轮
    expect(staleRecalc.targetActiveAiRounds).toBe(5);
  });
});
