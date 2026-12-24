/**
 * 进程内只读门面（issue #5）：发布/清理生命周期、四方法白名单等价、无 webServer 可用。
 */
import { describe, expect, it } from 'vitest';

import { buildEndpointDeps, handleEndpoint, primeReadFacade, registerMemoryRpc, type PrimeReadFacade } from '../src/stats.js';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger } from '../src/types.js';

const noopLogger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {} };

function cfg(): MemoryConfig {
  return {
    dataDir: '', family: 'auto',
    capture: { enabled: true, stripCodeBlocks: true, maxMessageChars: 4000 },
    extract: { enabled: true, minMessages: 6, idleSeconds: 300, backgroundMessages: 10, candidatePool: 5 },
    l2: { enabled: true, minNewMemories: 5, maxScenes: 12, sceneContextLimit: 3 },
    l3: { enabled: true, interval: 20 },
    recall: { enabled: true, maxResults: 5, maxCharsPerMemory: 500, maxTotalRecallChars: 2000, timeoutMs: 5000, includePersona: true, includeSceneNav: true, strategy: 'hybrid', scoreThreshold: 0.3, decayHalfLifeDays: 30 },
    embedding: { enabled: false, baseUrl: '', apiKey: '', model: '', dimensions: 0, maxInputChars: 5000, timeoutMs: 10000, allowLocalModels: true, mirror: 'https://hf-mirror.com', proxy: '' },
    llm: { provider: '', model: '', mode: 'host', baseURL: '', apiKey: '', maxTokens: 65536, reasoningEffort: '', maxInputChars: 700000, timeoutMs: 120000 },
    hall: { enabled: ['work'] }, tokenCost: { retentionDays: 365 }, tools: true, benchControl: false,
  } as MemoryConfig;
}

const fakeStores = {
  l0: {}, l1: {}, scenes: { chat: {}, work: {} }, persona: { chat: {}, work: {} }, state: {},
} as never;

function fakeCtx(mode: 'none' | 'web' | 'throw' = 'none'): { ctx: Parameters<typeof registerMemoryRpc>[0]; dispose: () => void } {
  const cleanups: Array<() => void> = [];
  const ctx = {
    get: (name: string) => {
      if (name !== 'webServer' || mode === 'none') return undefined;
      return {
        protocol: 'http:',
        register: () => {
          if (mode === 'throw') throw new Error('route boom');
          return () => {};
        },
      };
    },
    on: () => () => {},
    effect: (fn: () => (() => void) | void) => {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      return () => {};
    },
  } as unknown as Parameters<typeof registerMemoryRpc>[0];
  return {
    ctx,
    dispose: () => {
      while (cleanups.length > 0) cleanups.pop()!();
    },
  };
}

function register(mode: 'none' | 'web' | 'throw' = 'none'): { ctx: Parameters<typeof registerMemoryRpc>[0]; dispose: () => void } {
  const h = fakeCtx(mode);
  registerMemoryRpc(h.ctx, cfg(), fakeStores, noopLogger);
  return h;
}

describe('PrimeReadFacade（issue #5）', () => {
  it('注册前 undefined；注册后四方法与 handleEndpoint 同 stores 结果 deep-equal；dispose 后 undefined', async () => {
    expect(primeReadFacade()).toBeUndefined();
    const h = register('web');
    const facade = primeReadFacade();
    expect(facade).toBeDefined();
    const deps = buildEndpointDeps({ ctx: h.ctx, cfg: cfg(), stores: fakeStores, logger: noopLogger }, {}, undefined);
    const expectedPreview = await handleEndpoint('dsh-memory/graph-preview', {}, deps);
    expect(expectedPreview).toEqual({ seeds: [], stats: { nodes: 0, edges: 0, causalEdges: 0, pendingJobs: 0, jobsTotal: 0 } });
    expect(await facade!.graphPreview()).toEqual(expectedPreview);
    expect(await facade!.graphPreview({ mode: 'full', fullNodeCap: 5 })).toEqual(
      await handleEndpoint('dsh-memory/graph-preview', { mode: 'full', fullNodeCap: 5 }, deps),
    );
    expect(await facade!.graphSearch({ query: '任意词', limit: 3 })).toEqual(
      await handleEndpoint('dsh-memory/graph-search', { query: '任意词', limit: 3 }, deps),
    );
    expect(await facade!.graphNodeGet({ id: 'node-missing' })).toEqual(
      await handleEndpoint('dsh-memory/graph-node-get', { id: 'node-missing' }, deps),
    );
    expect(await facade!.embeddingStateGet()).toEqual(
      await handleEndpoint('dsh-memory/embedding-state-get', {}, deps),
    );
    expect(await facade!.embeddingStateGet()).toEqual({ supported: false });
    h.dispose();
    expect(primeReadFacade()).toBeUndefined();
  });

  it('无 webServer / 路由注册抛错时门面仍发布（不依赖 HTTP 路成功）', async () => {
    for (const mode of ['none', 'throw'] as const) {
      const h = register(mode);
      const facade = primeReadFacade();
      expect(facade).toBeDefined();
      expect(await facade!.embeddingStateGet()).toEqual({ supported: false });
      h.dispose();
      expect(primeReadFacade()).toBeUndefined();
    }
  });

  it('新实例发布后，旧实例清理不得清掉新句柄', () => {
    const h1 = register('none');
    const f1 = primeReadFacade();
    expect(f1).toBeDefined();
    const h2 = register('none');
    const f2 = primeReadFacade();
    expect(f2).toBeDefined();
    expect(f2).not.toBe(f1);
    h1.dispose();
    expect(primeReadFacade()).toBe(f2);
    h2.dispose();
    expect(primeReadFacade()).toBeUndefined();
  });

  it('白名单仅四方法；门面对象不暴露任意 invoke', () => {
    const h = register('none');
    const facade: PrimeReadFacade = primeReadFacade()!;
    expect(Object.keys(facade).sort()).toEqual(['embeddingStateGet', 'graphNodeGet', 'graphPreview', 'graphSearch']);
    expect('invoke' in facade).toBe(false);
    h.dispose();
  });
});
