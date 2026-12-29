import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  chat: [{ is_user: true, mes: 'latest user' } as any],
  config: {} as any,
  rows: [] as any[],
  chunks: [] as any[],
  entries: [] as any[],
  createEmbeddings: vi.fn(),
  callAI: vi.fn(),
  setEntries: vi.fn(),
  createEntries: vi.fn(),
  loadChunks: vi.fn(),
  clearMissing: vi.fn(),
  clearInvalid: vi.fn(),
  enqueueFlush: vi.fn(),
  missingError: false,
  invalidError: false,
  summaryTable: null as any,
  preparedRows: [] as any[],
  snapshot: null as any,
  registry: [] as any[],
  readSnapshot: vi.fn(),
  validateSnapshot: vi.fn(),
  saveChatStrict: vi.fn(),
  tagData: null as any,
  writeTagData: vi.fn(),
}));

vi.mock('../../../src/shared/utils', () => ({ logDebug_ACU: vi.fn(), logWarn_ACU: vi.fn() }));
vi.mock('../../../src/service/chat/chat-service', () => ({ getChatArray_ACU: () => h.chat }));
vi.mock('../../../src/data/gateways/chat-gateway', () => ({ saveChatToHostStrict_ACU: (...a: any[]) => h.saveChatStrict(...a) }));
vi.mock('../../../src/data/repositories/chat-message-data-repo', () => ({
  readIsolatedTagData_ACU: () => h.tagData,
  readIsolatedDataContainer_ACU: (msg: any) => {
    if (!msg || typeof msg.TavernDB_ACU_IsolatedData !== 'object' || Array.isArray(msg.TavernDB_ACU_IsolatedData)) return null;
    return msg.TavernDB_ACU_IsolatedData;
  },
  patchIsolatedTagMetadata_ACU: (msg: any, isolationKey: string, patch: Record<string, any>, options?: { expectedIndexId?: string }) => {
    if (!msg) return { changed: false, tagData: null };
    const container = msg.TavernDB_ACU_IsolatedData && typeof msg.TavernDB_ACU_IsolatedData === 'object'
      ? msg.TavernDB_ACU_IsolatedData
      : {};
    const current = container[isolationKey] || {};
    if (options?.expectedIndexId != null) {
      const currentId = current.summaryVectorIndexManifest?.indexId ?? current.summaryVectorIndexState?.manifest?.indexId ?? current.summaryVectorIndexState?.indexId;
      if (String(currentId || '') !== String(options.expectedIndexId)) {
        const error = new Error('ISOLATED_TAG_METADATA_PATCH_CONFLICT_ACU');
        (error as any).code = 'ISOLATED_TAG_METADATA_PATCH_CONFLICT_ACU';
        throw error;
      }
    }
    const next = { ...current };
    for (const [key, value] of Object.entries(patch || {})) {
      if (value === undefined) continue;
      if (value === null) delete next[key];
      else next[key] = value;
    }
    const nextContainer = { ...container, [isolationKey]: next };
    msg.TavernDB_ACU_IsolatedData = nextContainer;
    return { changed: true, tagData: next };
  },
  cloneIsolatedData_ACU: (msg: any) => JSON.parse(JSON.stringify(msg?.TavernDB_ACU_IsolatedData || {})),
  writeIsolatedTagData_ACU: (...a: any[]) => h.writeTagData(...a),
}));
vi.mock('../../../src/data/storage/vector-index-st-files-storage', () => ({
  loadVectorIndexRegistry_ACU: async () => ({ files: h.registry }),
  readVectorIndexJsonFile_ACU: (...a: any[]) => h.readSnapshot(...a),
}));
vi.mock('../../../src/service/ai/api-call', () => ({callAIWithPreset_ACU: (...a: any[]) => h.callAI(...a) }));
vi.mock('../../../src/data/gateways/vector-embedding-gateway', () => ({ createEmbeddings_ACU: (...a: any[]) => h.createEmbeddings(...a) }));
vi.mock('../../../src/service/settings/settings-readers', () => ({ getCurrentWorldbookConfig_ACU: () => ({ zeroTkOccupyMode: false, summaryVectorIndexModeEnabled: true }) }));
vi.mock('../../../src/data/repositories/profile-repo', () => ({ globalMeta_ACU: { summaryVectorIndexModeGlobal: true } }));
vi.mock('../../../src/service/worldbook/injection-engine', () => ({ getInjectionTargetLorebook_ACU: async () => 'book', getIsolationPrefix_ACU: () => '' }));
vi.mock('../../../src/service/worldbook/worldbook-service', () => ({
  isWorldbookApiAvailable_ACU: () => true,
  getLorebookEntries_ACU: async () => h.entries,
  setLorebookEntries_ACU: (...a: any[]) => h.setEntries(...a),
  createLorebookEntries_ACU: (...a: any[]) => h.createEntries(...a),
}));
vi.mock('../../../src/service/vector/vector-memory-config', () => ({
  getEffectiveSummaryVectorIndexConfig_ACU: () => h.config,
  isTableSnapshotCacheModeActive_ACU: () => false,
  validateSummaryVectorIndexConfig_ACU: () => ({ valid: true, errors: [] }),
}));
vi.mock('../../../src/service/vector/summary-vector-index-state-service', () => ({
  getLatestSummaryVectorIndexSnapshotState_ACU: () => h.snapshot || ({
    summaryVectorIndexState: { rows: h.rows, chunks: h.chunks, manifest: { indexId: 'idx', sourceTableKey: 'summary-source', snapshot: { activeRowKeys: h.rows.map((r) => r.rowKey) } } },
    layers: [{ messageIndex: 0, isolationKey: 'iso-source', summaryVectorIndexState: { manifest: { indexId: 'idx', sourceTableKey: 'summary-source' } } }],
  }),
  assignSummaryVectorIndexStateToTagData_ACU: (tagData: any, state: any, manifest: any) => { tagData.summaryVectorIndexState = state; tagData.summaryVectorIndexManifest = manifest; },
}));
vi.mock('../../../src/service/vector/summary-vector-index-archive-service', () => ({
  findSummaryTable_ACU: () => h.summaryTable,
  buildPreparedRows_ACU: () => h.preparedRows,
}));
vi.mock('../../../src/service/vector/summary-vector-index-storage-service', () => ({
  loadSummaryVectorIndexChunksFromManifest_ACU: (...a: any[]) => h.loadChunks(...a),
  logSummaryVectorIndexIdentityEvent_ACU: vi.fn(),
  validateSingleFileSnapshotIdentity_ACU: (...a: any[]) => h.validateSnapshot(...a),
}));
vi.mock('../../../src/service/vector/summary-vector-index-cache-service', () => ({
  clearLatestSummaryVectorIndexStateForInvalidExternalFiles_ACU: (...a: any[]) => h.clearInvalid(...a),
  clearLatestSummaryVectorIndexStateForMissingExternalFiles_ACU: (...a: any[]) => h.clearMissing(...a),
  isInvalidExternalVectorFileError_ACU: () => h.invalidError,
  isMissingExternalVectorFileError_ACU: () => h.missingError,
}));
vi.mock('../../../src/service/vector/summary-vector-index-flush-queue', () => ({
  enqueueSummaryVectorIndexFlush_ACU: (...a: any[]) => h.enqueueFlush(...a),
}));

import {
  extractCompleteTailSentences_ACU,
  processSummaryVectorIndexBeforeGeneration_ACU,
  stripQueryTags_ACU,
  testSummaryVectorRecallNow_ACU,
} from '../../../src/service/vector/summary-vector-index-runtime';
import {
  clearLatestSummaryVectorRecallSnapshot_ACU,
  getLatestSummaryVectorRecallDiagnostics_ACU,
  getLatestSummaryVectorRecallSnapshot_ACU,
} from '../../../src/service/vector/summary-vector-recall-cache';


function row_ACU(key: string, order: number, summary: string): any {
  return {
    rowKey: key,
    rowOrder: order,
    timeSpan: `t-${order}`,
    location: `loc-${order}`,
    summary,
    indexCode: `IDX-${order}`,
    status: 'active',
  };
}

function chunk_ACU(row: any, text: string, vector: number[] = [0, 1]): any {
  return {
    chunkId: `chunk-${row.rowKey}`,
    rowKey: row.rowKey,
    sequence: 0,
    text,
    textHash: `hash-${row.rowKey}`,
    vector,
  };
}

function defaultConfig_ACU(overrides: Record<string, any> = {}): any {
  return {
    embeddingEndpoint: 'https://embedding.test',
    embeddingApiKey: 'key',
    embeddingModel: 'model',
    keywordContextPairCount: 1,
    keywordPromptGroup: [],
    keywordGenerationMaxAttempts: 1,
    keywordApiPreset: '',
    summaryIndexKeywordMinRows: 1,
    summaryIndexRecentFixedExcludeCount: 0,
    summaryIndexMinScore: 0.95,
    summaryIndexCandidateLimit: 10,
    summaryIndexHybridRetrievalEnabled: true,
    summaryIndexBm25CandidateLimit: 10,
    summaryIndexRrfK: 60,
    topK: 10,
    rerankEndpoint: '',
    rerankModel: '',
    rerankApiKey: '',
    rerankInstruction: '',
    ...overrides,
  };
}

function createdContent_ACU(): string {
  return String(h.createEntries.mock.calls.at(-1)?.[1]?.[0]?.content || '');
}

function setFixture_ACU(overrides: Record<string, any> = {}): void {
  const oldRow = row_ACU('old', 1, 'old sparse summary');
  const denseRow = row_ACU('dense', 2, 'dense summary');
  const recentRow = row_ACU('recent', 3, 'recent fixed summary');
  h.rows = [oldRow, denseRow, recentRow];
  h.chunks = [
    chunk_ACU(oldRow, 'ancient secret relic under bridge', [0, 1]),
    chunk_ACU(denseRow, 'unrelated dense vector row', [1, 0]),
    chunk_ACU(recentRow, 'secret relic but recent row must be fixed only', [0, 1]),
  ];
  h.config = defaultConfig_ACU(overrides);
}


describe('processSummaryVectorIndexBeforeGeneration_ACU hybrid retrieval', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.chat = [{ is_user: true, mes: 'latest user' } as any];
    h.entries = [];
    h.callAI.mockResolvedValue('<keywords>secret relic</keywords>');
    h.createEmbeddings.mockResolvedValue([{ index: 0, embedding: [1, 0] }]);
    h.createEntries.mockResolvedValue(undefined);
    h.setEntries.mockResolvedValue(undefined);
    h.loadChunks.mockImplementation(async () => h.chunks);
    h.clearMissing.mockResolvedValue(true);
    h.clearInvalid.mockResolvedValue({ chatStateCleared: true, cacheCleared: true, flushTaskCountCleared: 1 });
    h.enqueueFlush.mockResolvedValue({ queued: true, scopeKey: 'scope', debounceUntil: Date.now() });
    h.missingError = false;
    h.invalidError = false;
    h.summaryTable = null;
    h.preparedRows = [];
    h.snapshot = null;
    h.registry = [];
    h.readSnapshot.mockReset();
    h.validateSnapshot.mockReset();
    h.saveChatStrict.mockResolvedValue(undefined);
    h.tagData = {};
    h.writeTagData.mockReset();
    clearLatestSummaryVectorRecallSnapshot_ACU();
    vi.stubGlobal('fetch', vi.fn());
    setFixture_ACU();
  });

  it('hybrid 开启时 BM25 能补足 dense 阈值过滤掉的候选', async () => {
    h.config.summaryIndexMinScore = 0.95;
    h.config.summaryIndexRecentFixedExcludeCount = 0;

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'find secret relic', source: 'hybrid-bm25' });

    expect(result.success).toBe(true);
    expect(result.denseCandidateCount).toBe(1);
    expect(result.sparseCandidateCount).toBeGreaterThanOrEqual(1);
    expect(result.fusionCandidateCount).toBeGreaterThanOrEqual(2);
    const content = createdContent_ACU();
    expect(content).toContain('old sparse summary');
    expect(content).toContain('dense summary');
  });

  it('hybrid 关闭时保持纯 dense 路径，不注入 BM25-only 候选', async () => {
    h.config.summaryIndexHybridRetrievalEnabled = false;
    h.config.summaryIndexMinScore = 0.95;

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'find secret relic', source: 'dense-only' });

    expect(result.success).toBe(true);
    expect(result.sparseCandidateCount).toBe(0);
    expect(result.fusionCandidateCount).toBe(1);
    const content = createdContent_ACU();
    expect(content).not.toContain('old sparse summary');
    expect(content).toContain('dense summary');
  });

  it('dense 为空但 BM25 命中时不跳过并正常注入', async () => {
    h.chunks = h.chunks.map((chunk: any) => ({ ...chunk, vector: [0, 1] }));
    h.config.summaryIndexMinScore = 0.95;

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'secret relic', source: 'sparse-only' });

    expect(result.success).toBe(true);
    expect(result.denseCandidateCount).toBe(0);
    expect(result.sparseCandidateCount).toBeGreaterThanOrEqual(1);
    expect(createdContent_ACU()).toContain('old sparse summary');
  });

  it('最近固定排除行既不参与候选池，也不会被注入进覆盖内容', async () => {
    h.config.summaryIndexRecentFixedExcludeCount = 1;
    h.config.topK = 2;
    h.chunks = [
      h.chunks[0],
      { ...h.chunks[1], text: 'plain dense vector row', vector: [0, 1] },
      { ...h.chunks[2], text: 'secret relic exact vector match', vector: [1, 0] },
    ];

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'secret relic', source: 'recent-exclude' });

    expect(result.success).toBe(true);
    expect(result.injectedCount).toBe(1);
    expect(result.diagnostics?.recentExcludedCount).toBe(1);
    const content = createdContent_ACU();
    expect(content).toContain('old sparse summary');
    expect(content).not.toContain('recent fixed summary');
  });

  it('当固定排除条数覆盖全部纪要行时直接跳过，不发起 embedding 请求', async () => {
    h.config.summaryIndexRecentFixedExcludeCount = 3;

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'secret relic', source: 'all-excluded' });

    expect(result).toMatchObject({
      success: false,
      skipped: true,
      reason: 'all_rows_excluded',
    });
    expect(result.diagnostics?.recentExcludedCount).toBe(3);
    expect(h.createEmbeddings).not.toHaveBeenCalled();
    expect(h.createEntries).not.toHaveBeenCalled();
  });

  it('实时纪要表纯新增行时同样判定索引过期，不使用缺行的旧索引', async () => {
    h.summaryTable = { summaryKey: 'summary-source', table: {} };
    h.preparedRows = [
      ...h.rows.map((row: any) => ({ rowKey: row.rowKey })),
      { rowKey: 'new-row', sourceFingerprint: 'new-row-fingerprint' },
    ];

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'secret relic', source: 'stale-runtime-added-row' });

    expect(result).toMatchObject({
      success: false,
      skipped: true,
      reason: 'runtime_stale_rows_rebuild_required',
    });
    expect(h.createEmbeddings).not.toHaveBeenCalled();
    expect(h.enqueueFlush).not.toHaveBeenCalled();
  });

  it('思考块中提及 <keywords> 示例时不会被提前误匹配，仅提取真实 <keywords>', async () => {
    h.callAI.mockResolvedValue('<thinking>示例 <keywords>dense only</keywords></thinking>\n<keywords>secret relic</keywords>');
    h.chunks = h.chunks.map((chunk: any) => ({ ...chunk, vector: [0, 1] }));
    h.config.keywordGenerationEnabled = true;
    h.config.keywordPromptGroup = [{ role: 'user', content: '$RECENT_CONTEXT\n$USER_INPUT' }];
    h.config.summaryIndexMinScore = 0.95;

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'unrelated query', source: 'thinking-keywords-guard' });

    expect(result.success).toBe(true);
    expect(h.callAI).toHaveBeenCalledTimes(1);
    expect(result.diagnostics?.keywords).toEqual(['secret relic']);
    expect(createdContent_ACU()).toContain('old sparse summary');
  });

  it('实时纪要表与索引不一致时交由 UI 走立即构建入口，不再绕过普通重建链路入队', async () => {
    h.summaryTable = { summaryKey: 'summary-source', table: {} };
    h.preparedRows = [
      { rowKey: 'dense', sourceFingerprint: 'changed-dense' },
      { rowKey: 'recent', sourceFingerprint: 'changed-recent' },
    ];

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'secret relic', source: 'stale-runtime' });

    expect(result).toMatchObject({
      success: false,
      skipped: true,
      reason: 'runtime_stale_rows_rebuild_required',
    });
    expect(h.enqueueFlush).not.toHaveBeenCalled();
  });

  it('rerank 失败时回退到原候选排序并继续写入世界书', async () => {
    h.config.rerankEndpoint = 'https://rerank.test';
    h.config.rerankModel = 'rerank-model';
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rerank down'); }));

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'secret relic', source: 'rerank-fallback' });

    expect(result.success).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(createdContent_ACU()).toContain('old sparse summary');
  });

  it('T2：chunk 向量维度与 query 不一致时 cosine 返回 0，混维 chunk 不进入 dense 候选', async () => {
    // query 向量为 2 维（beforeEach: embedding [1, 0]），将 denseRow 的 chunk 改成 3 维。
    // 改动前 cosineSimilarity_ACU 会 Math.min 截断后照常打分；改动后维度不一致直接返回 0，
    // 被 summaryIndexMinScore=0.95 过滤，dense 候选只剩维度一致的 chunk。
    h.chunks = h.chunks.map((chunk: any) =>
      chunk.rowKey === 'dense' ? { ...chunk, vector: [1, 0, 0.5] } : chunk,
    );
    h.config.summaryIndexMinScore = 0.95;

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'secret relic', source: 'mixed-dimension' });

    expect(result.success).toBe(true);
    // 混维 chunk 被剔除：dense 候选不包含该行。
    // （维度一致的 oldRow [0,1] 与 query [1,0] 正交，得分 0 也被 minScore 过滤，故 dense=0）
    expect(result.denseCandidateCount).toBe(0);
    expect(result.sparseCandidateCount).toBeGreaterThanOrEqual(1);
    const content = createdContent_ACU();
    // 混维 denseRow 不进入内容（余弦 0），BM25 命中的 oldRow 兜底注入。
    expect(content).toContain('old sparse summary');
    expect(content).not.toContain('dense summary');
  });


  it('T5：createEmbeddings 抛异常时异常穿透（由上层 init.ts try/catch 兜底），不回退注入近期排除行', async () => {
    h.config.summaryIndexRecentFixedExcludeCount = 1;
    h.createEmbeddings.mockRejectedValueOnce(new Error('Embedding 请求失败 500: boom'));

    await expect(processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'find secret relic', source: 't5-rethrow' }))
      .rejects.toThrow('Embedding 请求失败 500: boom');
    expect(h.createEntries).not.toHaveBeenCalled();
  });

  it('T5：createEmbeddings 返回空向量时返回 empty_query_embedding，不回退注入近期排除行', async () => {
    h.config.summaryIndexRecentFixedExcludeCount = 1;
    h.createEmbeddings.mockResolvedValueOnce([{ index: 0, embedding: [] }]);

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'find secret relic', source: 't5-empty-vector' });

    expect(result.success).toBe(false);
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('empty_query_embedding');
    expect(result.diagnostics?.recentExcludedCount).toBe(1);
    expect(h.createEntries).not.toHaveBeenCalled();
  });

});

describe('processSummaryVectorIndexBeforeGeneration_ACU missing snapshot recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.chat = [{ is_user: false, mes: 'assistant' } as any];
    h.rows = [row_ACU('r1', 1, 'summary')];
    h.chunks = [];
    h.config = defaultConfig_ACU();
    h.loadChunks.mockRejectedValue(new Error('交火向量单文件快照读取失败: missing 读取失败 404: Not Found'));
    h.clearMissing.mockResolvedValue({ chatStateCleared: true, cacheCleared: true });
    h.enqueueFlush.mockResolvedValue({ queued: true, scopeKey: 'scope', debounceUntil: Date.now() });
    h.missingError = true;
    h.invalidError = false;
    h.clearInvalid.mockResolvedValue({ chatStateCleared: true, cacheCleared: true, flushTaskCountCleared: 1 });
    h.summaryTable = null;
    h.preparedRows = [];
  });

  it('删除匹配的失效指针后交给 UI 走普通即时重建路径', async () => {
    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-one', source: 'missing-test' });

    expect(h.clearMissing).toHaveBeenCalledWith({
      messageIndex: 0,
      isolationKey: 'iso-source',
      indexId: 'idx',
      sourceTableKey: 'summary-source',
    });
    expect(h.enqueueFlush).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, skipped: true, reason: 'external_vector_files_missing_rebuild_required' });
  });

  it('失效指针未安全删除时拒绝盲目重建', async () => {
    h.clearMissing.mockResolvedValue({ chatStateCleared: false, cacheCleared: true });
    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-two', source: 'missing-test' });

    expect(h.enqueueFlush).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, skipped: true, reason: 'external_vector_files_missing_state_clear_failed' });
  });

  it('实时行已变化但严格删除失败时不会提前入队 stale rebuild', async () => {
    h.summaryTable = { summaryKey: 'summary-source', table: {} };
    h.preparedRows = [{ rowKey: 'different-row', sourceFingerprint: 'new' }];
    h.clearMissing.mockResolvedValue({ chatStateCleared: false, cacheCleared: true });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-three', source: 'missing-test' });

    expect(h.enqueueFlush).not.toHaveBeenCalled();
    expect(result).toMatchObject({ reason: 'external_vector_files_missing_state_clear_failed' });
  });

  it('严格保存抛错时返回稳定原因且不入队', async () => {
    h.clearMissing.mockRejectedValue(new Error('save failed'));
    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-four', source: 'missing-test' });

    expect(h.enqueueFlush).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, skipped: true, reason: 'external_vector_files_missing_state_clear_save_failed' });
  });
});

function realignManifest_ACU(overrides: Record<string, any> = {}): any {
  const base = {
    indexId: 'idx-current',
    status: 'ready',
    chatKey: 'chat-a',
    isolationKey: 'iso-a',
    sourceTableKey: 'summary-source',
    sourceTableName: '纪要表',
    embeddingModel: 'model',
    dimension: 2,
    manifestFile: 'v2-current',
    rowsFile: 'v2-current',
    tombstoneFile: 'v2-current',
    snapshot: { mode: 'single_file_snapshot', revision: 3, activeRowKeys: [], activeChunkIds: [], parentIndexIds: [], removedRowKeys: [], replacedRowKeys: [], batchIds: [] },
    storageIdentity: { layoutVersion: 2, scopeFingerprint: 'scope:chat-a|iso-a|summary-source', writeGeneration: 'generation-current', revision: 3 },
  };
  return { ...base, ...overrides };
}

function realignBlob_ACU(manifest: any): any {
  return {
    schema: 'single_file_snapshot',
    indexId: manifest.indexId,
    chatKey: manifest.chatKey,
    isolationKey: manifest.isolationKey,
    sourceTableKey: manifest.sourceTableKey,
    sourceTableName: manifest.sourceTableName,
    embeddingModel: manifest.embeddingModel,
    dimension: manifest.dimension,
    manifest,
    storageIdentity: manifest.storageIdentity,
    rows: [],
    chunks: [],
  };
}

describe('processSummaryVectorIndexBeforeGeneration_ACU invalid snapshot recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.chat = [{ is_user: false, mes: 'assistant' } as any];
    h.rows = [row_ACU('r1', 1, 'summary')];
    h.chunks = [];
    h.config = defaultConfig_ACU();
    h.loadChunks.mockRejectedValue(new Error('交火向量单文件快照身份不匹配: path field=isolationKey expected=default actual='));
    h.missingError = false;
    h.invalidError = true;
    h.clearInvalid.mockResolvedValue({ chatStateCleared: true, cacheCleared: true, flushTaskCountCleared: 1 });
    h.enqueueFlush.mockResolvedValue({ queued: true, scopeKey: 'scope', debounceUntil: Date.now() });
    h.summaryTable = null;
    h.preparedRows = [];
    h.snapshot = null;
    h.registry = [];
    h.readSnapshot.mockReset();
    h.validateSnapshot.mockReset();
    h.saveChatStrict.mockResolvedValue(undefined);
    h.tagData = {};
    h.writeTagData.mockReset();
  });

  it('严格删除身份无效 pointer 后交由 UI 普通重建，不再入 flush 队列', async () => {
    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-invalid', source: 'invalid-test' });

    expect(h.clearInvalid).toHaveBeenCalledWith({
      messageIndex: 0,
      isolationKey: 'iso-source',
      indexId: 'idx',
      sourceTableKey: 'summary-source',
    });
    expect(h.enqueueFlush).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, skipped: true, reason: 'external_vector_identity_invalid_rebuild_required' });
  });

  it('身份无效 pointer 未安全删除时拒绝盲目重建', async () => {
    h.clearInvalid.mockResolvedValue({ chatStateCleared: false, cacheCleared: true, flushTaskCountCleared: 1 });

    await expect(processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-invalid-2', source: 'invalid-test' }))
      .resolves.toMatchObject({ success: false, skipped: true, reason: 'external_vector_identity_invalid_state_clear_failed' });
    expect(h.enqueueFlush).not.toHaveBeenCalled();
  });

  it('从同 canonical scope 的 published 更高 revision 磁盘 pointer 对齐，registry 顺序不构成权威', async () => {
    const current = realignManifest_ACU();
    const disk = realignManifest_ACU({
      indexId: 'idx-newer',
      manifestFile: 'v2-newer',
      rowsFile: 'v2-newer',
      tombstoneFile: 'v2-newer',
      snapshot: { ...current.snapshot, revision: 4 },
      storageIdentity: { ...current.storageIdentity, writeGeneration: 'generation-newer', revision: 4 },
    });
    h.chat = [{ is_user: false, mes: 'assistant' } as any];
    h.snapshot = {
      summaryVectorIndexState: { rows: [], chunks: [], manifest: current },
      layers: [{ messageIndex: 0, isolationKey: 'iso-a', summaryVectorIndexState: { manifest: current } }],
    };
    h.registry = [{ path: 'v2-newer', publicationState: 'published' }];
    h.readSnapshot.mockResolvedValue({ ok: true, data: realignBlob_ACU(disk) });
    h.loadChunks.mockRejectedValueOnce(new Error('交火向量单文件快照身份不匹配: stale pointer'));
    h.loadChunks.mockResolvedValueOnce([]);

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-realign-newer', source: 'realign-test' });

    expect(h.readSnapshot).toHaveBeenCalledWith('v2-newer');
    // 迁移后：metadata 通过 patch 边界提交，断言 message 上指针已更新。
    expect(h.chat[0].TavernDB_ACU_IsolatedData['iso-a'].summaryVectorIndexState.manifest.indexId).toBe('idx-newer');
    expect(h.saveChatStrict).toHaveBeenCalledTimes(1);
    expect(h.clearInvalid).not.toHaveBeenCalled();
    expect(result.reason).toBe('below_min_rows');
  });

  it('realign 的严格保存失败时恢复消息原字段，不接受未 durable 的磁盘 pointer', async () => {
    const current = realignManifest_ACU();
    const disk = realignManifest_ACU({
      indexId: 'idx-newer', manifestFile: 'v2-newer', rowsFile: 'v2-newer', tombstoneFile: 'v2-newer',
      snapshot: { ...current.snapshot, revision: 4 },
      storageIdentity: { ...current.storageIdentity, writeGeneration: 'generation-newer', revision: 4 },
    });
    const originalIsolatedData = JSON.stringify({ 'iso-a': { preserved: true } });
    h.chat = [{ is_user: false, mes: 'assistant', TavernDB_ACU_IsolatedData: originalIsolatedData } as any];
    h.snapshot = {
      summaryVectorIndexState: { rows: [], chunks: [], manifest: current },
      layers: [{ messageIndex: 0, isolationKey: 'iso-a', summaryVectorIndexState: { manifest: current } }],
    };
    h.registry = [{ path: 'v2-newer', publicationState: 'published' }];
    h.readSnapshot.mockResolvedValue({ ok: true, data: realignBlob_ACU(disk) });
    h.loadChunks.mockRejectedValueOnce(new Error('交火向量单文件快照身份不匹配: stale pointer'));
    h.saveChatStrict.mockRejectedValueOnce(new Error('host save failed'));
    h.writeTagData.mockImplementation((message: any, isolationKey: string, tagData: any) => {
      message.TavernDB_ACU_IsolatedData = { [isolationKey]: tagData };
    });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-realign-save-failure', source: 'realign-test' });

    expect(h.saveChatStrict).toHaveBeenCalledTimes(1);
    // commit helper 在 save 失败后回滚：消息回到原始字符串容器。
    expect(h.chat[0].TavernDB_ACU_IsolatedData).toBe(originalIsolatedData);
    expect(h.clearInvalid).toHaveBeenCalledTimes(1);
    expect(result.reason).toBe('external_vector_identity_invalid_rebuild_required');
  });

  it('拒绝 published 磁盘候选的 revision 回退，不写回更旧 pointer', async () => {
    const current = realignManifest_ACU();
    const stale = realignManifest_ACU({
      indexId: 'idx-stale',
      manifestFile: 'v2-stale',
      rowsFile: 'v2-stale',
      tombstoneFile: 'v2-stale',
      snapshot: { ...current.snapshot, revision: 2 },
      storageIdentity: { ...current.storageIdentity, writeGeneration: 'generation-stale', revision: 2 },
    });
    h.snapshot = {
      summaryVectorIndexState: { rows: [], chunks: [], manifest: current },
      layers: [{ messageIndex: 0, isolationKey: 'iso-a', summaryVectorIndexState: { manifest: current } }],
    };
    h.registry = [{ path: 'v2-stale', publicationState: 'published' }];
    h.readSnapshot.mockResolvedValue({ ok: true, data: realignBlob_ACU(stale) });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-realign-stale', source: 'realign-test' });

    expect(h.writeTagData).not.toHaveBeenCalled();
    expect(h.saveChatStrict).not.toHaveBeenCalled();
    expect(h.clearInvalid).toHaveBeenCalledTimes(1);
    expect(result.reason).toBe('external_vector_identity_invalid_rebuild_required');
  });

  it('拒绝同 scope 同 revision 的多个 published writeGeneration，不能靠 registry 顺序猜测', async () => {
    const current = realignManifest_ACU();
    const first = realignManifest_ACU({
      indexId: 'idx-duplicate-a', manifestFile: 'v2-duplicate-a', rowsFile: 'v2-duplicate-a', tombstoneFile: 'v2-duplicate-a',
      storageIdentity: { ...current.storageIdentity, writeGeneration: 'generation-a' },
    });
    const second = realignManifest_ACU({
      indexId: 'idx-duplicate-b', manifestFile: 'v2-duplicate-b', rowsFile: 'v2-duplicate-b', tombstoneFile: 'v2-duplicate-b',
      storageIdentity: { ...current.storageIdentity, writeGeneration: 'generation-b' },
    });
    h.snapshot = {
      summaryVectorIndexState: { rows: [], chunks: [], manifest: current },
      layers: [{ messageIndex: 0, isolationKey: 'iso-a', summaryVectorIndexState: { manifest: current } }],
    };
    h.registry = [
      { path: 'v2-duplicate-b', publicationState: 'published' },
      { path: 'v2-duplicate-a', publicationState: 'published' },
    ];
    h.readSnapshot.mockImplementation(async (path: string) => ({ ok: true, data: realignBlob_ACU(path === 'v2-duplicate-a' ? first : second) }));

    await processSummaryVectorIndexBeforeGeneration_ACU({ userInput: 'recover-realign-duplicate', source: 'realign-test' });

    expect(h.writeTagData).not.toHaveBeenCalled();
    expect(h.saveChatStrict).not.toHaveBeenCalled();
    expect(h.clearInvalid).toHaveBeenCalledTimes(1);
  });

});

describe('stripQueryTags_ACU / extractCompleteTailSentences_ACU / 直出检索与共享上限', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.chat = [{ is_user: true, mes: 'latest user' } as any];
    h.entries = [];
    h.callAI.mockResolvedValue('<keywords>secret relic</keywords>');
    h.createEmbeddings.mockResolvedValue([{ index: 0, embedding: [1, 0] }]);
    h.createEntries.mockResolvedValue(undefined);
    h.setEntries.mockResolvedValue(undefined);
    h.loadChunks.mockImplementation(async () => h.chunks);
    h.snapshot = null;
    clearLatestSummaryVectorRecallSnapshot_ACU();
    setFixture_ACU();
  });

  it('stripQueryTags_ACU 完整剥离标签及其内部内容', () => {
    const raw = '灵灵飘进来问下一站去哪？\n<标签触发>日常·推进·后日谈</标签触发>\n<Summary>隐藏总结</summary>';
    const cleaned = stripQueryTags_ACU(raw, '标签触发, <summary>');
    expect(cleaned).toBe('灵灵飘进来问下一站去哪？');
    expect(cleaned).not.toContain('日常·推进·后日谈');
    expect(cleaned).not.toContain('隐藏总结');
  });

  it('extractCompleteTailSentences_ACU 从末尾截取完整句子，不截断半句', () => {
    const text = '前面是很长的环境描写，交代了大礼堂与走廊的布置。第二句赫敏脸上露出一丝笑意，说完待会儿大礼堂见。第三句灵灵飘进来打了个响指问下一站去哪？';
    const tail = extractCompleteTailSentences_ACU(text, 45);
    expect(tail).not.toContain('环境描写');
    expect(tail.startsWith('第二句') || tail.startsWith('第三句')).toBe(true);
    expect(tail.endsWith('下一站去哪？')).toBe(true);
  });

  it('keywordGenerationEnabled=false 时跳过小模型，先剥离标签再拼接末尾完整句与用户输入', async () => {
    h.chat = [
      {
        is_user: false,
        mes: '远景铺垫非常多无关的文字内容，不应该被带入检索文本里。赫敏转身离开走廊。灵灵飘进窗框问下一站选哪个盲盒？\n<标签触发>日常·推进·后日谈</标签触发>',
      },
      { is_user: true, mes: '打开盲盒看看' },
    ] as any;
    h.config = defaultConfig_ACU({
      keywordGenerationEnabled: false,
      queryStripTags: '标签触发',
      queryTailCharLimit: 32,
      summaryIndexRecentFixedExcludeCount: 0,
    });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({
      userInput: '打开盲盒看看',
      source: 'direct-query-test',
    });

    expect(result.success).toBe(true);
    expect(result.keywordCount).toBe(0);
    expect(h.callAI).not.toHaveBeenCalled();
    const sentInput = String(h.createEmbeddings.mock.calls[0]?.[0]?.input?.[0] || '');
    expect(sentInput).toContain('打开盲盒看看');
    expect(sentInput).toContain('灵灵飘进窗框问下一站选哪个盲盒？');
    expect(sentInput.indexOf('灵灵飘进窗框问下一站选哪个盲盒？')).toBeLessThan(sentInput.indexOf('打开盲盒看看'));
    expect(sentInput).not.toContain('日常·推进·后日谈');
    expect(sentInput).not.toContain('远景铺垫');
  });

  it('extractCompleteTailSentences_ACU 不会把句末右引号「」误留到下一句开头', () => {
    const text = '她犹豫了一下问道：「虽然伦敦老街区寄信可能还是猫头鹰方便点，不过这上头……能留个电话吗？」赫敏手指抓着挎包带子，看着窗外空荡荡的草坪，从包里摸出一张便签纸递过来。';
    const tail = extractCompleteTailSentences_ACU(text, 55);
    expect(tail.startsWith('」')).toBe(false);
    expect(tail).toBe('赫敏手指抓着挎包带子，看着窗外空荡荡的草坪，从包里摸出一张便签纸递过来。');
  });

  it('topK 约束向量召回总数，且固定排除的近期行既不占位也不注入', async () => {
    const r1 = row_ACU('r1', 1, 'summary 1');
    const r2 = row_ACU('r2', 2, 'summary 2');
    const r3 = row_ACU('r3', 3, 'summary 3');
    const r4 = row_ACU('r4', 4, 'summary 4');
    const r5 = row_ACU('r5', 5, 'summary 5');
    h.rows = [r1, r2, r3, r4, r5];
    h.chunks = [
      chunk_ACU(r1, 'match alpha', [1, 0]),
      chunk_ACU(r2, 'match beta', [1, 0]),
      chunk_ACU(r3, 'match gamma', [1, 0]),
      chunk_ACU(r4, 'match recent 4', [1, 0]),
      chunk_ACU(r5, 'match recent 5', [1, 0]),
    ];
    h.config = defaultConfig_ACU({
      keywordGenerationEnabled: false,
      summaryIndexKeywordMinRows: 1,
      summaryIndexRecentFixedExcludeCount: 2,
      topK: 2,
      recallCandidateLimit: 10,
      summaryIndexMinScore: 0,
    });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({
      userInput: 'match',
      source: 'shared-cap-test',
    });

    expect(result.success).toBe(true);
    expect(result.injectedCount).toBe(2);
    expect(result.diagnostics?.recentExcludedCount).toBe(2);
    expect(result.selectedIndexCodes).toHaveLength(2);
    expect(result.selectedIndexCodes).not.toContain('IDX-4');
    expect(result.selectedIndexCodes).not.toContain('IDX-5');
    const snapshot = getLatestSummaryVectorRecallSnapshot_ACU();
    expect(snapshot?.indexCodes).toEqual(result.selectedIndexCodes);
  });

  it('keywordGenerationEnabled=true 时传给关键词 AI 的上下文同样会按 queryStripTags 剥离标签', async () => {
    h.chat = [
      {
        is_user: false,
        mes: '赫敏在走廊嘱咐复习事项。\n<标签触发>日常·推进·后日谈</标签触发>',
      },
      { is_user: true, mes: '打开盲盒看看' },
    ] as any;
    h.config = defaultConfig_ACU({
      keywordGenerationEnabled: true,
      keywordPromptGroup: [{ role: 'user', content: '$RECENT_CONTEXT\n$USER_INPUT' }],
      queryStripTags: '标签触发',
      summaryIndexRecentFixedExcludeCount: 0,
    });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({
      userInput: '打开盲盒看看',
      source: 'keyword-strip-tags-test',
    });

    expect(result.success).toBe(true);
    expect(h.callAI).toHaveBeenCalledTimes(1);
    const callPayload = JSON.stringify(h.callAI.mock.calls[0]);
    expect(callPayload).toContain('赫敏在走廊嘱咐复习事项');
    expect(callPayload).not.toContain('日常·推进·后日谈');
  });

  it('关闭数据隔离时（层键为空串、manifest 为 default），剧情推进按空串查询仍能命中交火初筛缓存', async () => {
    const r1 = row_ACU('r1', 1, 'summary 1');
    const r2 = row_ACU('r2', 2, 'summary 2');
    const r3 = row_ACU('r3', 3, 'summary 3');
    h.rows = [r1, r2, r3];
    h.chunks = [
      chunk_ACU(r1, 'match alpha', [1, 0]),
      chunk_ACU(r2, 'unrelated beta', [0, 1]),
      chunk_ACU(r3, 'recent 3', [0, 1]),
    ];
    h.snapshot = {
      summaryVectorIndexState: {
        rows: h.rows,
        chunks: h.chunks,
        manifest: {
          indexId: 'idx-default',
          chatKey: 'my-chat',
          isolationKey: 'default',
          sourceTableKey: 'summary-source',
          snapshot: { activeRowKeys: h.rows.map((r) => r.rowKey) },
        },
      },
      layers: [{
        messageIndex: 0,
        isolationKey: '',
        summaryVectorIndexState: { manifest: { indexId: 'idx-default', sourceTableKey: 'summary-source' } },
      }],
    };
    h.config = defaultConfig_ACU({
      keywordGenerationEnabled: false,
      summaryIndexKeywordMinRows: 1,
      summaryIndexRecentFixedExcludeCount: 1,
      topK: 1,
      recallCandidateLimit: 5,
      summaryIndexMinScore: 0,
    });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({
      userInput: 'match alpha',
      source: 'default-isolation-cache-match',
    });

    expect(result.success).toBe(true);
    expect(result.selectedIndexCodes).toEqual(['IDX-1']);
    const matched = getLatestSummaryVectorRecallSnapshot_ACU('my-chat', '');
    expect(matched?.indexCodes).toEqual(['IDX-1']);
    expect(getLatestSummaryVectorRecallSnapshot_ACU('other-chat', '')).toBeNull();
    expect(getLatestSummaryVectorRecallSnapshot_ACU('my-chat', 'iso-other')).toBeNull();
  });

  it('testSummaryVectorRecallNow_ACU 试跑记录完整检索文本、分数与命中分片，且不写世界书或覆盖线上初筛缓存', async () => {
    const r1 = row_ACU('r1', 1, 'summary alpha');
    const r2 = row_ACU('r2', 2, 'summary recent');
    h.rows = [r1, r2];
    h.chunks = [
      chunk_ACU(r1, '古堡地窖发现旧日记本，线索指向密室。', [1, 0]),
      chunk_ACU(r2, '回到大厅吃晚餐。', [0, 1]),
    ];
    h.chat = [
      { is_user: false, mes: '灵灵提醒我们去查密室线索。\n<标签触发>探索·分支</标签触发>' },
    ] as any;
    h.config = defaultConfig_ACU({
      keywordGenerationEnabled: false,
      queryStripTags: '标签触发',
      queryTailCharLimit: 100,
      summaryIndexKeywordMinRows: 1,
      summaryIndexRecentFixedExcludeCount: 1,
      topK: 1,
      recallCandidateLimit: 5,
      summaryIndexMinScore: 0,
    });

    const result = await testSummaryVectorRecallNow_ACU('去查密室线索');

    expect(result.success).toBe(true);
    expect(h.createEntries).not.toHaveBeenCalled();
    expect(h.setEntries).not.toHaveBeenCalled();
    expect(getLatestSummaryVectorRecallSnapshot_ACU()).toBeNull();
    expect(result.diagnostics?.dryRun).toBe(true);
    expect(result.diagnostics?.recentExcludedCount).toBe(1);
    expect(result.diagnostics?.queryText).toContain('去查密室线索');
    expect(result.diagnostics?.queryText).toContain('灵灵提醒我们去查密室线索。');
    expect(result.diagnostics?.queryText).not.toContain('探索·分支');
    expect(result.diagnostics?.items).toHaveLength(1);
    const rankedDiag = result.diagnostics?.items[0];
    expect(rankedDiag?.indexCode).toBe('IDX-1');
    expect(rankedDiag?.matchedChunkText).toContain('古堡地窖发现旧日记本');
    expect(rankedDiag?.denseScore).toBe(1);
    expect(getLatestSummaryVectorRecallDiagnostics_ACU()?.queryText).toBe(result.diagnostics?.queryText);
  });

  it('当配置 recentFixedExcludeExpression 为 X-1 时，按当前未隐藏活跃 AI 轮数动态排除最新条目', async () => {
    const r1 = row_ACU('r1', 1, 'summary old');
    const r2 = row_ACU('r2', 2, 'summary mid');
    const r3 = row_ACU('r3', 3, 'summary latest');
    h.rows = [r1, r2, r3];
    h.chunks = [
      chunk_ACU(r1, '最早事件', [1, 0]),
      chunk_ACU(r2, '中段事件', [1, 0]),
      chunk_ACU(r3, '最新事件', [1, 0]),
    ];
    h.chat = [
      { is_user: false, is_system: true, mes: '已隐藏楼层' },
      { is_user: true, is_system: false, mes: 'u1' },
      { is_user: false, is_system: false, mes: 'a1' },
      { is_user: true, is_system: false, mes: 'u2' },
      { is_user: false, is_system: false, mes: 'a2' },
      { is_user: true, is_system: false, mes: 'u3' },
      { is_user: false, is_system: false, mes: 'a3' },
    ] as any;
    h.config = defaultConfig_ACU({
      keywordGenerationEnabled: false,
      summaryIndexKeywordMinRows: 1,
      summaryIndexRecentFixedExcludeCount: 0,
      recentFixedExcludeExpression: 'X-1',
      topK: 5,
      recallCandidateLimit: 5,
      summaryIndexMinScore: 0,
    });

    const result = await processSummaryVectorIndexBeforeGeneration_ACU({
      userInput: '测试动态排除',
      source: 'dynamic-expression',
    });

    expect(result.success).toBe(true);
    // 活跃 AI 轮数 X = 3，X-1 = 2，因此排除最新 2 条（r3, r2），仅命中 r1
    expect(result.selectedIndexCodes).toEqual(['IDX-1']);
    expect(getLatestSummaryVectorRecallDiagnostics_ACU()?.recentExcludedCount).toBe(2);
  });
});