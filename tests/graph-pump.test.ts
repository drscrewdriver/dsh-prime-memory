/**
 * #81 图谱泵公平与唤醒验收面。
 *
 * 三组用例(spec §2.3):
 * ① pickNextTaskIndex 交替:lastKind='live' 且队里有 graph → 第一个 graph;其余维持原优先级;
 * ② GraphStore.nextWakeAt:pending/null → now;仅 failed 且未来 → 该时刻;空/dead/超 attempts → null;
 * ③ MemoryRunner(假定时器):启动 / 热开启 / 30 分钟周期三处触发点在 queueMissing()=0 时仍入队泵;
 *    failed 退避到期后自动唤醒并 claim 成功;stop() 清定时器后不再触发。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';

const llmCalls: Array<{ layer?: string }> = [];
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { layer?: string }) => {
      llmCalls.push({ layer: opts.layer });
      if (opts.layer === 'graph') return JSON.stringify({ reason: 'ok', nodes: [], edges: [] });
      return '[]';
    }),
  };
});

const { GraphStore } = await import('../src/store/graph-store.js');
const { MemoryDb } = await import('../src/store/sqlite.js');
const { MemoryRunner, pickNextTaskIndex } = await import('../src/pipeline/runner.js');
const { memorySchema } = await import('../src/config.js');
const { GRAPH_PROJECTOR_VERSION, GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS } = await import('../src/graph/types.js');

const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const T = 1_700_000_000_000;

function rec(id: string): MemoryRecord {
  return {
    id,
    content: `记忆 ${id}`,
    type: 'episodic',
    priority: 50,
    scene_name: '日常',
    timestamps: [T],
    createdAt: T,
    updatedAt: T,
    version: 0,
    metadata: {},
    sessionId: 'default',
    family: 'work',
  };
}

function task(kind: 'live' | 'rebuild' | 'graph' | 'ext-sync') {
  return { kind, run: async () => undefined };
}

describe('pickNextTaskIndex 交替 (#81)', () => {
  it('lastKind=live 且队里有 graph → 返回第一个 graph 下标', () => {
    const tasks = [task('live'), task('live'), task('graph')];
    expect(pickNextTaskIndex(tasks, 'live')).toBe(2);
    expect(pickNextTaskIndex([task('graph'), task('live'), task('live')], 'live')).toBe(0);
  });

  it('lastKind 缺省 / graph → 维持 live > graph > ext-sync > 队首(单参行为不变)', () => {
    const tasks = [task('rebuild'), task('ext-sync'), task('graph'), task('live')];
    expect(pickNextTaskIndex(tasks)).toBe(3);
    expect(pickNextTaskIndex(tasks, undefined)).toBe(3);
    expect(pickNextTaskIndex(tasks, 'graph')).toBe(3);
    expect(pickNextTaskIndex([task('rebuild'), task('ext-sync'), task('graph')], 'live')).toBe(2);
    expect(pickNextTaskIndex([task('rebuild'), task('ext-sync')], 'live')).toBe(1);
    expect(pickNextTaskIndex([task('rebuild'), task('rebuild')], 'live')).toBe(0);
  });
});

function insertJob(
  raw: DatabaseSync,
  id: string,
  status: string,
  attempts: number,
  nextAt: number | null,
  projectorVersion = GRAPH_PROJECTOR_VERSION,
): void {
  raw
    .prepare(
      `INSERT INTO graph_projection_jobs (job_id, source_record_ids_json, priority, projector_version, status, attempts,
         next_attempt_at, error, created_time, updated_time)
       VALUES (?, '[]', 0, ?, ?, ?, ?, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run(id, projectorVersion, status, attempts, nextAt);
}

describe('GraphStore.nextWakeAt (#81)', () => {
  it('pending/null → now；仅 failed 且未来 → 该时刻；空队列 / dead / 超 attempts → null', () => {
    const raw = new DatabaseSync(':memory:');
    const g = new GraphStore();
    g.init(raw);
    const now = 1_800_000_000_000;
    expect(g.nextWakeAt(now)).toBeNull();

    insertJob(raw, 'j-pending', 'pending', 0, null);
    expect(g.nextWakeAt(now)).toBe(now);

    raw.exec('DELETE FROM graph_projection_jobs');
    insertJob(raw, 'j-failed', 'failed', 1, now + 60_000);
    expect(g.nextWakeAt(now)).toBe(now + 60_000);

    // 再混入一条可立即认领的 pending → now 优先
    insertJob(raw, 'j-pending', 'pending', 0, null);
    expect(g.nextWakeAt(now)).toBe(now);

    raw.exec('DELETE FROM graph_projection_jobs');
    insertJob(raw, 'j-dead', 'dead', 1, null);
    expect(g.nextWakeAt(now)).toBeNull();

    insertJob(raw, 'j-capped', 'failed', GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS, now + 60_000);
    expect(g.nextWakeAt(now)).toBeNull();

    insertJob(raw, 'j-oldver', 'pending', 0, null, GRAPH_PROJECTOR_VERSION - 1);
    expect(g.nextWakeAt(now)).toBeNull();
    g.close();
  });
});

interface Harness {
  db: InstanceType<typeof MemoryDb>;
  runner: InstanceType<typeof MemoryRunner>;
  dir: string;
  handlers: Array<(paths: readonly (readonly string[])[]) => void>;
}

async function makeRunner(): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-graph-pump-'));
  const db = new MemoryDb(join(dir, 'memory.db'), 0);
  db.init();
  const baseCfg = memorySchema({}) as MemoryConfig;
  const cfg = { ...baseCfg, dataDir: dir, graph: { ...baseCfg.graph, enabled: true } } as MemoryConfig;
  const liveState = { enabled: true, distill: true, graphEnabled: true };
  const handlers: Array<(paths: readonly (readonly string[])[]) => void> = [];
  const ctx = {
    effect: (fn: () => (() => void) | void) => {
      fn();
      return () => {};
    },
    on: (name: string, cb: (paths: readonly (readonly string[])[]) => void) => {
      if (name === 'loader/volatile-update') handlers.push(cb);
      return () => {};
    },
  } as unknown as Context;
  const stateStub = { load: async () => {}, didMigrate: false, forFamily: () => ({}) };
  const stores = { graph: db.graphStore, l1: { embedText: async () => undefined }, state: stateStub } as never;
  const runner = new MemoryRunner(ctx, cfg, stores, logger, { get: () => liveState } as never);
  return { db, runner, dir, handlers };
}

async function cleanup(h: Harness | undefined): Promise<void> {
  vi.useRealTimers();
  if (!h) return;
  try {
    h.runner.stop();
  } catch {
    /* ignore */
  }
  try {
    h.db.close();
  } catch {
    /* ignore */
  }
  await rm(h.dir, { recursive: true, force: true });
}

async function seedFailedBackoff(h: Harness): Promise<{ id: string; due: number }> {
  h.db.upsertL1(rec('r1'));
  expect(h.db.graphStore.queueGraphProjection(['r1'], 100)).toBe(1);
  const claimed = h.db.graphStore.claimNext()!;
  expect(claimed).not.toBeNull();
  h.db.graphStore.fail(claimed.job.id, 'llm aborted: timeout', { transient: true });
  const job = h.db.graphStore.listJobs(5).find((j) => j.id === claimed.job.id)!;
  expect(job.status).toBe('failed');
  expect(job.attempts).toBe(1);
  const due = h.db.graphStore.nextWakeAt()!;
  expect(due).toBeGreaterThan(Date.now());
  return { id: claimed.job.id, due };
}

describe('MemoryRunner 图谱泵唤醒 (#81, fake timers)', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await cleanup(h);
    h = undefined;
    llmCalls.length = 0;
  });

  it('启动触发点:queueMissing()=0 仍入队泵；failed 退避到期后自动唤醒并 claim 成功', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
    h = await makeRunner();
    const { id, due } = await seedFailedBackoff(h);
    llmCalls.length = 0;
    await h.runner.init();
    // 作业 mapping 仍在 → queueMissing 不会新建作业(旧实现此处泵根本不会被拉起)
    expect(h.db.graphStore.countMissing()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000); // 启动补跑到点
    expect(llmCalls.filter((c) => c.layer === 'graph')).toHaveLength(0); // 退避中 claim 落空
    await vi.advanceTimersByTimeAsync(Math.max(0, due - Date.now()) + 200); // 退避到期 → 唤醒
    const after = h.db.graphStore.listJobs(5).find((j) => j.id === id)!;
    expect(after.status).toBe('completed');
    expect(after.attempts).toBe(2);
    expect(llmCalls.filter((c) => c.layer === 'graph')).toHaveLength(1);
  });

  it('热开启触发点:queueMissing()=0 仍入队泵并 claim', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
    h = await makeRunner();
    h.db.upsertL1(rec('r1'));
    expect(h.db.graphStore.queueGraphProjection(['r1'], 100)).toBe(1);
    h.runner.startGraphBackfillTimer();
    expect(h.handlers).toHaveLength(1);
    llmCalls.length = 0;
    h.handlers[0]([['live']]);
    await vi.advanceTimersByTimeAsync(0);
    const job = h.db.graphStore.listJobs(5)[0];
    expect(job.status).toBe('completed');
    expect(job.attempts).toBe(1);
    expect(llmCalls.filter((c) => c.layer === 'graph')).toHaveLength(1);
  });

  it('30 分钟周期触发点:queueMissing()=0 仍入队泵并 claim', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
    h = await makeRunner();
    h.db.upsertL1(rec('r1'));
    expect(h.db.graphStore.queueGraphProjection(['r1'], 100)).toBe(1);
    h.runner.startGraphBackfillTimer();
    llmCalls.length = 0;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    const job = h.db.graphStore.listJobs(5)[0];
    expect(job.status).toBe('completed');
    expect(job.attempts).toBe(1);
    expect(llmCalls.filter((c) => c.layer === 'graph')).toHaveLength(1);
  });

  it('stop() 清掉退避唤醒定时器:到期不再 claim / 不再调用 LLM', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
    h = await makeRunner();
    const { id } = await seedFailedBackoff(h);
    llmCalls.length = 0;
    await h.runner.init();
    await vi.advanceTimersByTimeAsync(20_000); // 已排上退避唤醒定时器
    h.runner.stop();
    await vi.advanceTimersByTimeAsync(120_000); // 超过 60s 退避 + 50ms
    const job = h.db.graphStore.listJobs(5).find((j) => j.id === id)!;
    expect(job.status).toBe('failed');
    expect(job.attempts).toBe(1);
    expect(llmCalls.filter((c) => c.layer === 'graph')).toHaveLength(0);
  });
});
