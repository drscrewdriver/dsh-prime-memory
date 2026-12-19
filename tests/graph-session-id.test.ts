/**
 * #78 会话归属透传测试:job 往返 / 旧库迁移 / rowToRecord / graph 与 L2 的
 * callLLM 归属头 / runner-tools 透传。6 组验收逐条对应 spec §2.1。
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLiveSettings } from '../src/contract.js';
import type { LiveSettingsHandle } from '../src/settings.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';

const llmCalls: Array<{ layer?: string; sessionId?: string }> = [];
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { layer?: string; sessionId?: string }) => {
      llmCalls.push({ layer: opts.layer, sessionId: opts.sessionId });
      if (opts.layer === 'graph') return JSON.stringify({ reason: 'ok', nodes: [], edges: [] });
      return '[]';
    }),
  };
});

const { GraphStore } = await import('../src/store/graph-store.js');
const { MemoryDb } = await import('../src/store/sqlite.js');
const { L1Store } = await import('../src/store/l1.js');
const { SceneStore } = await import('../src/store/scenes.js');
const { PersonaStore } = await import('../src/store/persona.js');
const { SessionModeStore } = await import('../src/store/session-modes.js');
const { GRAPH_FALLBACK_SESSION_ID, runGraphProjection } = await import('../src/pipeline/graph.js');
const { runSceneConsolidation } = await import('../src/pipeline/l2.js');
const { MemoryRunner } = await import('../src/pipeline/runner.js');
const { memorySchema } = await import('../src/config.js');
const { registerMemoryTools } = await import('../src/tools/index.js');

const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const baseCfg = memorySchema({}) as MemoryConfig;

let root = '';
const dbs: MemoryDb[] = [];
afterAll(async () => {
  for (const db of dbs) { try { db.close(); } catch { /* already closed */ } }
  if (root) await rm(root, { recursive: true, force: true });
});

async function ensureRoot(): Promise<string> {
  if (!root) root = await mkdtemp(join(tmpdir(), 'dsh-graph-sid-'));
  return root;
}

async function newDb(name: string): Promise<InstanceType<typeof MemoryDb>> {
  const base = await ensureRoot();
  const db = new MemoryDb(join(base, `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`), 0);
  db.init();
  dbs.push(db);
  return db;
}

function rec(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const t = Date.parse('2026-12-19T00:00:00.000Z');
  return {
    id, content: `记忆 ${id}`, type: 'episodic', priority: 60, scene_name: '默认',
    timestamps: [t], createdAt: t, updatedAt: t, version: 1, metadata: {}, family: 'work',
    ...overrides,
  };
}

describe('#78 1 job 往返', () => {
  it('queueGraphProjection(..., sessionId) → claimNext().job.sessionId 保留;缺省为 undefined', async () => {
    const db = await newDb('job-roundtrip');
    db.upsertL1(rec('r1'));
    db.upsertL1(rec('r2'));
    expect(db.graphStore.queueGraphProjection(['r1'], 100, 'sess-1')).toBe(1);
    const c1 = db.graphStore.claimNext()!;
    expect(c1.job.sessionId).toBe('sess-1');
    db.graphStore.complete(c1.job.id, { reason: 'ok', nodes: [], edges: [] });
    expect(db.graphStore.queueGraphProjection(['r2'], 100)).toBe(1);
    const c2 = db.graphStore.claimNext()!;
    expect(c2.job.sessionId).toBeUndefined();
  });
});

describe('#78 2 旧库迁移', () => {
  it('旧 jobs 表无 session_id → init 补列,入队+claim 正常', () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec(`
      CREATE TABLE l1_records (
        record_id TEXT PRIMARY KEY, content TEXT NOT NULL, type TEXT DEFAULT '', priority INTEGER DEFAULT 50,
        scene_name TEXT DEFAULT '', session_id TEXT DEFAULT 'default', version INTEGER NOT NULL DEFAULT 0,
        timestamp_str TEXT DEFAULT '', created_time TEXT DEFAULT '', updated_time TEXT DEFAULT '',
        metadata_json TEXT DEFAULT '{}', family TEXT NOT NULL DEFAULT 'chat'
      );
      CREATE TABLE graph_projection_jobs (
        job_id TEXT PRIMARY KEY, source_record_ids_json TEXT NOT NULL DEFAULT '[]', priority INTEGER NOT NULL DEFAULT 0,
        projector_version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER, error TEXT, created_time TEXT NOT NULL DEFAULT '', updated_time TEXT NOT NULL DEFAULT ''
      );
    `);
    raw.prepare(`INSERT INTO l1_records (record_id, content, type, created_time, updated_time, timestamp_str, metadata_json, session_id)
      VALUES ('r-old', '旧记忆', 'episodic', '2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z', '', '{}', 'default')`).run();
    const gs = new GraphStore();
    gs.init(raw);
    const cols = (raw.prepare('PRAGMA table_info(graph_projection_jobs)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(cols).toContain('session_id');
    expect(gs.queueGraphProjection(['r-old'], 100, 'legacy-sess')).toBe(1);
    const claim = gs.claimNext()!;
    expect(claim.job.sessionId).toBe('legacy-sess');
    expect(claim.records.map((r) => r.id)).toEqual(['r-old']);
    gs.close();
  });
});

describe('#78 3 rowToRecord 映射', () => {
  it('session_id=sess-1 → record.sessionId;default/空串 → undefined', () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec(`
      CREATE TABLE l1_records (
        record_id TEXT PRIMARY KEY, content TEXT NOT NULL, type TEXT DEFAULT '', priority INTEGER DEFAULT 50,
        scene_name TEXT DEFAULT '', session_id TEXT DEFAULT 'default', version INTEGER NOT NULL DEFAULT 0,
        timestamp_str TEXT DEFAULT '', created_time TEXT DEFAULT '', updated_time TEXT DEFAULT '',
        metadata_json TEXT DEFAULT '{}', family TEXT NOT NULL DEFAULT 'chat'
      );
    `);
    const ins = raw.prepare(`INSERT INTO l1_records (record_id, content, type, created_time, updated_time, timestamp_str, metadata_json, session_id)
      VALUES (?, ?, 'episodic', '2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z', '', '{}', ?)`);
    ins.run('r-real', '真实归属', 'sess-1');
    ins.run('r-default', '默认占位', 'default');
    ins.run('r-empty', '空归属', '');
    const gs = new GraphStore();
    gs.init(raw);
    expect(gs.queueGraphProjection(['r-real', 'r-default', 'r-empty'], 100)).toBe(1);
    const claim = gs.claimNext()!;
    const byId = new Map(claim.records.map((r) => [r.id, r]));
    expect(byId.get('r-real')!.sessionId).toBe('sess-1');
    expect(byId.get('r-default')!.sessionId).toBeUndefined();
    expect(byId.get('r-empty')!.sessionId).toBeUndefined();
    gs.close();
  });
});

describe('#78 4 graph callLLM 归属头', () => {
  it('job.sessionId 优先;无真实归属时回落到非空静态兜底', async () => {
    const db = await newDb('graph-hint');
    db.upsertL1(rec('r-job'));
    db.upsertL1(rec('r-none'));
    db.graphStore.queueGraphProjection(['r-job'], 100, 'sess-graph');
    llmCalls.length = 0;
    await runGraphProjection({} as Context, baseCfg, db.graphStore, logger);
    expect(llmCalls.find((c) => c.layer === 'graph')?.sessionId).toBe('sess-graph');

    db.graphStore.queueGraphProjection(['r-none'], 100);
    llmCalls.length = 0;
    await runGraphProjection({} as Context, baseCfg, db.graphStore, logger);
    expect(llmCalls.find((c) => c.layer === 'graph')?.sessionId).toBe(GRAPH_FALLBACK_SESSION_ID);
    expect(GRAPH_FALLBACK_SESSION_ID).toBe('dsh-memory-distill');
  });
});

describe('#78 5 L2 callLLM 归属头', () => {
  it('ownerSessionId 优先;缺省取记录值,再无则非空兜底', async () => {
    const cfg = { ...baseCfg, l2: { ...baseCfg.l2, enabled: true } } as MemoryConfig;
    const scenes = { list: async () => [], read: async () => undefined, write: async () => '' } as never;
    llmCalls.length = 0;
    await runSceneConsolidation({} as Context, cfg, scenes, [rec('m1')], logger, 'work', undefined, 'owner-sess');
    expect(llmCalls.find((c) => c.layer === 'l2')?.sessionId).toBe('owner-sess');

    llmCalls.length = 0;
    await runSceneConsolidation({} as Context, cfg, scenes, [rec('m2', { sessionId: 'rec-sess' })], logger, 'work');
    expect(llmCalls.find((c) => c.layer === 'l2')?.sessionId).toBe('rec-sess');

    llmCalls.length = 0;
    await runSceneConsolidation({} as Context, cfg, scenes, [rec('m3')], logger, 'work');
    expect(llmCalls.find((c) => c.layer === 'l2')?.sessionId).toBe(GRAPH_FALLBACK_SESSION_ID);
  });
});

describe('#78 6 runner-tools 透传', () => {
  it('runner.enqueueGraphFor / reprojectGraph 把 sessionId 写进 job;runTurn 源点传 sessionId', async () => {
    const db = await newDb('runner');
    db.upsertL1(rec('r1'));
    db.upsertL1(rec('r2'));
    const cfg = {
      ...baseCfg, dataDir: root,
      graph: { ...baseCfg.graph, enabled: true },
    } as MemoryConfig;
    const liveState = { enabled: true, distill: false, graphEnabled: true };
    const ctx = { effect: () => () => {}, on: () => () => {} } as unknown as Context;
    const runner = new MemoryRunner(ctx, cfg, { graph: db.graphStore } as never, logger, { get: () => liveState } as never);
    runner.enqueueGraphFor(['r1'], 'sess-runner');
    expect(db.graphStore.listJobs(10).find((j) => j.sourceRecordIds.includes('r1'))?.sessionId).toBe('sess-runner');
    expect(runner.reprojectGraph(['r2'], 'sess-reproj').queued).toBe(1);
    expect(db.graphStore.listJobs(10).find((j) => j.sourceRecordIds.includes('r2'))?.sessionId).toBe('sess-reproj');
    runner.stop();

    const runnerSrc = await readFileSync(new URL('../src/pipeline/runner.ts', import.meta.url), 'utf8');
    expect(runnerSrc).toContain('this.enqueueGraphFor(newRecords.map((r) => r.id), sessionId);');
    expect(runnerSrc).toMatch(/runSceneConsolidation\([\s\S]{0,260}dirtyL2 \? dirtyLang : undefined,\s*sessionId,\s*\);/);
  });

  it('tools 4 处 enqueueGraph / 3 处 reprojectGraph 传 resolveModeOwner(exec)', async () => {
    const base = await ensureRoot();
    const dataDir = join(base, `tools-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    const db = new MemoryDb(join(dataDir, 'memory.db'), 0);
    db.init();
    dbs.push(db);
    const l1 = new L1Store(dataDir, db, undefined, 'keyword', logger, 0);
    await l1.init();
    const seed = [rec('r-upd'), rec('r-src'), rec('r-from'), rec('r-old'), rec('r-new')];
    await l1.appendNew(seed);
    const scenes = { chat: new SceneStore(dataDir, 'chat'), work: new SceneStore(dataDir, 'work') };
    const persona = { chat: new PersonaStore(dataDir, 'chat'), work: new PersonaStore(dataDir, 'work') };
    const live = {
      enabled: true, capture: true, distill: true, recall: true, memoryMutate: true,
      toolLegacy: true, toolGraphAdmin: true,
    } as unknown as MemoryLiveSettings;
    const liveHandle: LiveSettingsHandle = { supported: true, get: () => live, update: async () => {} };
    const modes = new SessionModeStore('/nonexistent', 'auto');
    const registered: Array<{ name: string; execute: (args: Record<string, unknown>, exec?: { agent?: { id?: string } }) => Promise<unknown> }> = [];
    const ctx = {
      tools: { register: (t: ToolDefinition) => { registered.push(t as unknown as (typeof registered)[number]); return () => {}; } },
    } as unknown as Parameters<typeof registerMemoryTools>[0];
    const cfg = { tools: true, recall: { maxResults: 5 }, graph: { enabled: true } } as unknown as MemoryConfig;
    const calls: Array<{ kind: 'enqueue' | 'reproject'; ids: string[]; sessionId?: string }> = [];
    registerMemoryTools(ctx, cfg, { l1, scenes, persona, graph: db.graphStore }, logger, modes, liveHandle, undefined, undefined, {
      enqueueGraph: (ids, sessionId) => { calls.push({ kind: 'enqueue', ids: [...ids], sessionId }); },
      reprojectGraph: (ids, sessionId) => { calls.push({ kind: 'reproject', ids: [...ids], sessionId }); return { queued: 0, jobIds: [] }; },
    } as never);
    const tool = (name: string) => {
      const t = registered.find((x) => x.name === name);
      if (!t) throw new Error(`tool ${name} not registered`);
      return t;
    };
    const exec = (id: string) => ({ agent: { id } });

    const addRes = await tool('memory_add').execute({ content: '新增归属测试' }, exec('owner-add')) as { id?: string };
    expect(addRes.id).toBeTruthy();
    expect(calls.at(-1)).toMatchObject({ kind: 'enqueue', ids: [addRes.id], sessionId: 'owner-add' });

    const impRes = await tool('memory_import').execute({ records: [{ content: '导入归属测试' }] }, exec('owner-import')) as { ids: string[] };
    expect(impRes.ids).toHaveLength(1);
    expect(calls.at(-1)).toMatchObject({ kind: 'enqueue', ids: impRes.ids, sessionId: 'owner-import' });

    const updRes = await tool('memory_update').execute({ record_id: 'r-upd', content: '修订后的内容' }, exec('owner-update')) as { id?: string; notice?: string };
    expect(updRes.id, updRes.notice).toBeTruthy();
    expect(calls.at(-2)).toMatchObject({ kind: 'enqueue', ids: ['r-upd', updRes.id], sessionId: 'owner-update' });
    expect(calls.at(-1)).toMatchObject({ kind: 'reproject', ids: ['r-upd', updRes.id], sessionId: 'owner-update' });

    await tool('memory_reproject').execute({ record_ids: ['r-src'] }, exec('owner-reproject'));
    expect(calls.at(-1)).toMatchObject({ kind: 'reproject', ids: ['r-src'], sessionId: 'owner-reproject' });

    // 关系迁移:先铸三个节点,再让工具走确定性提案 + 源记录载体。
    db.graphStore.queueGraphProjection(['r-from', 'r-old', 'r-new'], 100);
    const claim = db.graphStore.claimNext()!;
    db.graphStore.complete(claim.job.id, {
      reason: 'seed',
      nodes: ['r-from', 'r-old', 'r-new'].map((id, i) => ({
        ref: `n${i}`, name: `实体${i}`, type: 'tool' as const, sourceRecordIds: [id], status: 'active' as const,
      })),
      edges: [],
    });
    const nodes = db.graphStore.loadGraph().nodes;
    expect(nodes).toHaveLength(3);
    const migRes = await tool('memory_migrate_relation').execute({
      from_node_id: nodes[0]!.id, relation: 'uses', old_to_node_id: nodes[1]!.id,
      new_to_node_id: nodes[2]!.id, source_record_ids: ['r-src'],
    }, exec('owner-migrate')) as { carrier_id?: string; notice?: string };
    expect(migRes.carrier_id, migRes.notice).toBeTruthy();
    expect(calls.at(-2)).toMatchObject({ kind: 'enqueue', ids: [migRes.carrier_id], sessionId: 'owner-migrate' });
    expect(calls.at(-1)).toMatchObject({ kind: 'reproject', ids: [migRes.carrier_id], sessionId: 'owner-migrate' });
  });
});
