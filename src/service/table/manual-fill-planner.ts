export interface ManualCatchUpSheetPlanInput_ACU {
  sheetKey: string;
  lastCompletedAiFloor: number;
  groupId: number;
  batchSize: number;
  requestOptions?: Record<string, unknown> | null;
  updateMode?: string;
  executionKind?: 'sql' | 'standard';
}

export interface ManualCatchUpGroup_ACU {
  key: string;
  groupId: number;
  batchSize: number;
  sheetKeys: string[];
  requestOptions: Record<string, unknown> | null;
  updateMode: string;
  executionKind: 'sql' | 'standard';
}

export interface ManualCatchUpWave_ACU {
  startAiFloor: number;
  endAiFloor: number;
  messageIndices: number[];
  sheetKeys: string[];
  groups: ManualCatchUpGroup_ACU[];
}

export interface ManualCatchUpPlanOptions_ACU {
  /**
   * 仅补满整批：不足 batchSize 的尾部残层留空，不单独触发一次 AI 请求。
   * 默认 false（向后兼容既有调用）。
   */
  fullBatchesOnly?: boolean;
  /**
   * 本次追平最多推进的楼层批数；0 或未指定表示不限制（追到终点）。
   */
  maxBatches?: number;
}

export interface ManualCatchUpPlan_ACU {
  targetAiFloor: number;
  targetMessageIndex: number | null;
  waves: ManualCatchUpWave_ACU[];
  planSignature: string;
  /** 开启「仅补满整批」时留空未补的末尾残层数。 */
  skippedTailFloors?: number;
  /** 是否因「最多补填批数」而提前截断。 */
  truncatedByMaxBatches?: boolean;
  /** 截断/留空前的聊天最新可用 AI 楼层。 */
  latestAvailableAiFloor?: number;
}

function normalizedPositiveInteger_ACU(value: unknown, fallback: number): number {
  const numberValue = Number(value);
  return Number.isInteger(numberValue) && numberValue > 0 ? numberValue : fallback;
}

function normalizedFloor_ACU(value: unknown): number {
  const numberValue = Number(value);
  return Number.isInteger(numberValue) && numberValue > 0 ? numberValue : 0;
}

function stableValue_ACU(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue_ACU);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => [key, stableValue_ACU(child)]));
}

function stableStringify_ACU(value: unknown): string {
  return JSON.stringify(stableValue_ACU(value));
}

function normalizedAiMessageIndices_ACU(indices: number[]): number[] {
  return indices.filter(index => Number.isInteger(index) && index >= 0);
}

function compatibilityKey_ACU(input: ManualCatchUpSheetPlanInput_ACU): string {
  return stableStringify_ACU({
    groupId: Math.trunc(Number(input.groupId) || -1),
    batchSize: normalizedPositiveInteger_ACU(input.batchSize, 1),
    requestOptions: input.requestOptions || null,
    updateMode: input.updateMode || 'manual_independent',
    executionKind: input.executionKind || 'standard',
  });
}

function buildGroup_ACU(key: string, inputs: ManualCatchUpSheetPlanInput_ACU[]): ManualCatchUpGroup_ACU {
  const first = inputs[0];
  return {
    key,
    groupId: Math.trunc(Number(first.groupId) || -1),
    batchSize: normalizedPositiveInteger_ACU(first.batchSize, 1),
    sheetKeys: inputs.map(input => input.sheetKey).sort(),
    requestOptions: first.requestOptions || null,
    updateMode: first.updateMode || 'manual_independent',
    executionKind: first.executionKind || 'standard',
  };
}

/**
 * 为“追平已选表”生成后缀缺口计划。
 *
 * lastCompletedAiFloor 是已提交的最高连续前沿，不用于推断此前是否存在内部空洞；
 * 这种事实当前没有持久化表示，不能伪装成 planner 已经检查过。
 */
export function planManualCatchUpWaves_ACU(
  aiMessageIndices: number[],
  inputs: ManualCatchUpSheetPlanInput_ACU[],
  options: ManualCatchUpPlanOptions_ACU = {},
): ManualCatchUpPlan_ACU {
  const normalizedIndices = normalizedAiMessageIndices_ACU(aiMessageIndices);
  const latestAvailableAiFloor = normalizedIndices.length;
  const fullBatchesOnly = options?.fullBatchesOnly === true;
  const rawMaxBatches = Number(options?.maxBatches);
  const maxBatches = Number.isInteger(rawMaxBatches) && rawMaxBatches > 0 ? rawMaxBatches : 0;
  const eligibleInputs = inputs
    .filter(input => typeof input.sheetKey === 'string' && input.sheetKey.length > 0)
    .sort((left, right) => left.sheetKey.localeCompare(right.sheetKey));

  const ranges = eligibleInputs
    .map(input => ({ input, start: normalizedFloor_ACU(input.lastCompletedAiFloor) + 1, end: latestAvailableAiFloor }))
    .filter(range => range.start <= range.end);
  const boundaries = [...new Set(ranges.flatMap(range => [range.start, range.end + 1]))].sort((left, right) => left - right);
  const rawWaves: ManualCatchUpWave_ACU[] = [];

  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const startAiFloor = boundaries[index];
    const endAiFloor = boundaries[index + 1] - 1;
    const active = ranges.filter(range => range.start <= startAiFloor && range.end >= endAiFloor);
    if (!active.length) continue;
    const byCompatibility = new Map<string, ManualCatchUpSheetPlanInput_ACU[]>();
    active.forEach(({ input }) => {
      const key = compatibilityKey_ACU(input);
      const group = byCompatibility.get(key) || [];
      group.push(input);
      byCompatibility.set(key, group);
    });
    const groups = [...byCompatibility.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, groupInputs]) => buildGroup_ACU(key, groupInputs));
    rawWaves.push({
      startAiFloor,
      endAiFloor,
      messageIndices: normalizedIndices.slice(startAiFloor - 1, endAiFloor),
      sheetKeys: active.map(range => range.input.sheetKey).sort(),
      groups,
    });
  }

  let waves = rawWaves;
  let skippedTailFloors = 0;
  if (fullBatchesOnly && waves.length > 0) {
    const lastWave = waves[waves.length - 1];
    const waveStep = Math.max(1, ...lastWave.groups.map(group => normalizedPositiveInteger_ACU(group.batchSize, 1)));
    const remainder = lastWave.messageIndices.length % waveStep;
    if (remainder > 0) {
      skippedTailFloors = remainder;
      const usableLen = lastWave.messageIndices.length - remainder;
      if (usableLen <= 0) {
        waves = waves.slice(0, -1);
      } else {
        waves = [
          ...waves.slice(0, -1),
          {
            ...lastWave,
            endAiFloor: lastWave.startAiFloor + usableLen - 1,
            messageIndices: lastWave.messageIndices.slice(0, usableLen),
          },
        ];
      }
    }
  }

  let truncatedByMaxBatches = false;
  if (maxBatches > 0 && waves.length > 0) {
    const cappedWaves: ManualCatchUpWave_ACU[] = [];
    let remainingBatches = maxBatches;
    for (const wave of waves) {
      if (remainingBatches <= 0) {
        truncatedByMaxBatches = true;
        break;
      }
      const waveStep = Math.max(1, ...wave.groups.map(group => normalizedPositiveInteger_ACU(group.batchSize, 1)));
      const waveBatches = Math.ceil(wave.messageIndices.length / waveStep);
      if (waveBatches <= remainingBatches) {
        cappedWaves.push(wave);
        remainingBatches -= waveBatches;
      } else {
        const allowedFloors = remainingBatches * waveStep;
        cappedWaves.push({
          ...wave,
          endAiFloor: wave.startAiFloor + allowedFloors - 1,
          messageIndices: wave.messageIndices.slice(0, allowedFloors),
        });
        remainingBatches = 0;
        truncatedByMaxBatches = true;
        break;
      }
    }
    waves = cappedWaves;
  }

  const lastWave = waves.length > 0 ? waves[waves.length - 1] : null;
  const targetAiFloor = lastWave ? lastWave.endAiFloor : latestAvailableAiFloor;
  const targetMessageIndex = lastWave
    ? (lastWave.messageIndices[lastWave.messageIndices.length - 1] ?? null)
    : (normalizedIndices.length > 0 ? normalizedIndices[normalizedIndices.length - 1] : null);
  return {
    targetAiFloor,
    targetMessageIndex,
    waves,
    planSignature: stableStringify_ACU({
      targetAiFloor,
      targetMessageIndex,
      waves: waves.map(wave => ({ startAiFloor: wave.startAiFloor, endAiFloor: wave.endAiFloor, sheetKeys: wave.sheetKeys, groups: wave.groups })),
    }),
    ...(skippedTailFloors > 0 ? { skippedTailFloors } : {}),
    ...(truncatedByMaxBatches ? { truncatedByMaxBatches } : {}),
    latestAvailableAiFloor,
  };
}
