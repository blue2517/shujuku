import { describe, expect, it } from 'vitest';
import { planManualCatchUpWaves_ACU } from '../../../src/service/table/manual-fill-planner';

const aiIndices = Array.from({ length: 70 }, (_value, index) => index * 2 + 1);

function sheet(sheetKey: string, lastCompletedAiFloor: number, overrides: Record<string, unknown> = {}) {
  return {
    sheetKey,
    lastCompletedAiFloor,
    groupId: 0,
    batchSize: 2,
    requestOptions: null,
    ...overrides,
  };
}

describe('planManualCatchUpWaves_ACU', () => {
  it('按后缀缺口切分 wave：A 20~70 后再以 A+B 追平 40~70', () => {
    const plan = planManualCatchUpWaves_ACU(aiIndices, [
      sheet('sheet_a', 19),
      sheet('sheet_b', 39),
    ]);

    expect(plan.targetAiFloor).toBe(70);
    expect(plan.targetMessageIndex).toBe(139);
    expect(plan.waves).toHaveLength(2);
    expect(plan.waves[0]).toMatchObject({
      startAiFloor: 20,
      endAiFloor: 39,
      sheetKeys: ['sheet_a'],
      messageIndices: aiIndices.slice(19, 39),
    });
    expect(plan.waves[1]).toMatchObject({
      startAiFloor: 40,
      endAiFloor: 70,
      sheetKeys: ['sheet_a', 'sheet_b'],
      messageIndices: aiIndices.slice(39, 70),
    });
    expect(plan.waves[1].groups[0].sheetKeys).toEqual(['sheet_a', 'sheet_b']);
  });

  it('表均已追平时不产生 wave', () => {
    const plan = planManualCatchUpWaves_ACU(aiIndices.slice(0, 3), [sheet('sheet_a', 3)]);

    expect(plan.waves).toEqual([]);
  });

  it('相同 groupId 但请求配置不同必须拆组', () => {
    const plan = planManualCatchUpWaves_ACU(aiIndices.slice(0, 2), [
      sheet('sheet_a', 0, { requestOptions: { tableApiPreset: 'fast' } }),
      sheet('sheet_b', 0, { requestOptions: { tableApiPreset: 'slow' } }),
    ]);

    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0].groups).toHaveLength(2);
    expect(plan.waves[0].groups.map(group => group.sheetKeys)).toEqual([['sheet_a'], ['sheet_b']]);
  });

  it('同一输入生成稳定签名，输入排序不影响计划', () => {
    const inputs = [sheet('sheet_b', 1), sheet('sheet_a', 0)];
    const first = planManualCatchUpWaves_ACU(aiIndices.slice(0, 3), inputs);
    const second = planManualCatchUpWaves_ACU(aiIndices.slice(0, 3), [...inputs].reverse());

    expect(second).toEqual(first);
  });

  it('开启 fullBatchesOnly 时，不足 batchSize 的末尾残层留空，不单独发起请求', () => {
    // 聊天共 5 层，两张表都停在第 2 层，每 2 层合并一次：只补第 3~4 层，第 5 层留空
    const plan = planManualCatchUpWaves_ACU(
      aiIndices.slice(0, 5),
      [sheet('sheet_a', 2, { batchSize: 2 }), sheet('sheet_b', 2, { batchSize: 2 })],
      { fullBatchesOnly: true },
    );

    expect(plan.targetAiFloor).toBe(4);
    expect(plan.targetMessageIndex).toBe(aiIndices[3]);
    expect(plan.skippedTailFloors).toBe(1);
    expect(plan.latestAvailableAiFloor).toBe(5);
    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]).toMatchObject({
      startAiFloor: 3,
      endAiFloor: 4,
      messageIndices: aiIndices.slice(2, 4),
    });
  });

  it('开启 fullBatchesOnly 且剩余未填楼层不足一整批时，不生成 wave 并报告留空层数', () => {
    const plan = planManualCatchUpWaves_ACU(
      aiIndices.slice(0, 5),
      [sheet('sheet_a', 4, { batchSize: 2 })],
      { fullBatchesOnly: true },
    );

    expect(plan.waves).toEqual([]);
    expect(plan.skippedTailFloors).toBe(1);
    expect(plan.latestAvailableAiFloor).toBe(5);
  });

  it('多 wave 下开启 fullBatchesOnly：保留前面完整对齐波次，仅丢弃末尾不足整批的波次', () => {
    // A 停在第 1 层，B 停在第 3 层，聊天共 4 层，batchSize=2
    // Wave 1 (2~3, A) 满 2 层保留；Wave 2 (4~4, A+B) 仅 1 层丢弃
    const plan = planManualCatchUpWaves_ACU(
      aiIndices.slice(0, 4),
      [sheet('sheet_a', 1, { batchSize: 2 }), sheet('sheet_b', 3, { batchSize: 2 })],
      { fullBatchesOnly: true },
    );

    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]).toMatchObject({
      startAiFloor: 2,
      endAiFloor: 3,
      sheetKeys: ['sheet_a'],
    });
    expect(plan.targetAiFloor).toBe(3);
    expect(plan.skippedTailFloors).toBe(1);
  });

  it('设置 maxBatches 时按顺序截断本次追平批数，不一口气追平到末尾', () => {
    // 停在第 2 层，最新第 12 层，batchSize=2，最多补 1 批 -> 只补第 3~4 层
    const plan = planManualCatchUpWaves_ACU(
      aiIndices.slice(0, 12),
      [sheet('sheet_a', 2, { batchSize: 2 }), sheet('sheet_b', 2, { batchSize: 2 })],
      { fullBatchesOnly: true, maxBatches: 1 },
    );

    expect(plan.targetAiFloor).toBe(4);
    expect(plan.targetMessageIndex).toBe(aiIndices[3]);
    expect(plan.truncatedByMaxBatches).toBe(true);
    expect(plan.latestAvailableAiFloor).toBe(12);
    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]).toMatchObject({
      startAiFloor: 3,
      endAiFloor: 4,
    });
  });

  it('多 wave 下设置 maxBatches 跨波次累计截断', () => {
    // Wave 1: 2~3 (1 批, A), Wave 2: 4~9 (3 批, A+B) -> maxBatches=2 应覆盖 Wave 1 全量 + Wave 2 的 4~5
    const plan = planManualCatchUpWaves_ACU(
      aiIndices.slice(0, 9),
      [sheet('sheet_a', 1, { batchSize: 2 }), sheet('sheet_b', 3, { batchSize: 2 })],
      { maxBatches: 2 },
    );

    expect(plan.waves).toHaveLength(2);
    expect(plan.waves[0]).toMatchObject({ startAiFloor: 2, endAiFloor: 3, sheetKeys: ['sheet_a'] });
    expect(plan.waves[1]).toMatchObject({ startAiFloor: 4, endAiFloor: 5, sheetKeys: ['sheet_a', 'sheet_b'] });
    expect(plan.targetAiFloor).toBe(5);
    expect(plan.truncatedByMaxBatches).toBe(true);
  });
});
