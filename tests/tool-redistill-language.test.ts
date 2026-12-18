import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLiveSettings } from '../src/contract.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';
import type { LiveSettingsHandle } from '../src/settings.js';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { EmbeddingService } from '../src/store/embedding.js';

const shared = vi.hoisted(() => ({
  calls: [] as Array<{ user?: string; system?: string }>,
  replies: [] as string[],
}));
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { user?: string; system?: string }) => {
      shared.calls.push(opts);
      return shared.replies.shift() ?? 'null';
    }),
  };
});

const { registerMemoryTools } = await import('../src/tools/index.js');
const { L1Store } = await import('../src/store/l1.js');
const { MemoryDb } = await import('../src/store/sqlite.js');
const { StateStore } = await import('../src/store/state.js');
const { SessionModeStore } = await import('../src/store/session-modes.js');
const { waitForLanguageRedistill } = await import('../src/redistill-language.js');

const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const DIM = 16;
const dirs: string[] = [];
const dbs: InstanceType<typeof MemoryDb>[] = [];
afterAll(async () => {
  for (const db of dbs) {
    try { db.close(); } catch { /* already closed */ }
  }
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  shared.calls.length = 0;
  shared.replies.length = 0;
});

function vecFor(text: string): Float32Array {
  const v = new Float32Array(DIM);
  for (let i = 0; i < text.length; i++) v[text.charCodeAt(i) % DIM] += 1;
  const m = Math.sqrt(Array.from(v).reduce((s, x) => s + x * x, 0));
  if (m > 1e-10) for (let i = 0; i < DIM; i++) v[i] /= m;
  return v;
}
function fakeEmbed(): EmbeddingService {
  return {
    getDimensions: () => DIM,
    getProviderInfo: () => ({ provider: 'probe', model: 'probe', dimensions: DIM }),
    isReady: () => true,
    embed: async (t: string) => vecFor(t),
    embedBatch: async (ts: string[]) => ts.map(vecFor),
  };
}

interface RegisteredTool {
  name: string;
  execute: (args: Record<string, unknown>, exec?: unknown) => Promise<Record<string, unknown>>;
}

async function setup(mutate: boolean) {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-lang-tool-'));
  dirs.push(dataDir);
  const db = new MemoryDb(join(dataDir, 'memory.db'), DIM);
  db.init();
  dbs.push(db);
  const l1 = new L1Store(dataDir, db, fakeEmbed(), 'hybrid', logger, 0);
  await l1.init();
  const now = 1_700_000_000_000;
  const make = (id: string, type: string, family: 'chat' | 'work', content: string, metadata: Record<string, unknown>): MemoryRecord => ({
    id, type, family, content, metadata, priority: 60, scene_name: 's', timestamps: [now],
    createdAt: now, updatedAt: now, version: 0,
  } as MemoryRecord);
  await l1.appendNew([
    make('m1', 'work_fact', 'work', '部署前必须运行 3 次检查。', { dsh_output_lang: 'zh', keep: 'x' }),
    make('m2', 'preference', 'chat', 'Keep me', { dsh_output_lang: 'en' }),
    make('m3', 'work_fact', 'work', '发布到 E:/build/app，共 2 步。', { dsh_output_lang: 'ja', keep: 'y' }),
  ]);
  const state = new StateStore(join(dataDir, 'state.json'), logger);
  await state.load();
  const modes = new SessionModeStore(join(dataDir, 'modes.json'), 'auto');
  const live: LiveSettingsHandle = {
    supported: true,
    get: () => ({
      memoryMutate: mutate,
      toolRoom: true,
      toolGraph: true,
      toolRuminate: true,
      toolConflict: true,
      toolMutate: true,
      toolSkills: false,
      toolLegacy: false,
      toolGraphAdmin: false,
    } as unknown as MemoryLiveSettings),
    update: async () => {},
  };
  const cfg = {
    tools: true,
    recall: { maxResults: 5 },
    skills: { enabled: false },
    backfill: { maxRecords: 300, timeBudgetMs: 900_000, callTimeoutMs: 240_000, concurrency: 1, cancelGraceMs: 15_000 },
  } as unknown as MemoryConfig;
  const registered: RegisteredTool[] = [];
  const ctx = {
    tools: {
      register: (t: ToolDefinition) => {
        registered.push(t as unknown as RegisteredTool);
        return () => {
          const i = registered.findIndex((x) => x.name === (t as unknown as RegisteredTool).name);
          if (i >= 0) registered.splice(i, 1);
        };
      },
    },
  } as unknown as Context;
  registerMemoryTools(
    ctx, cfg,
    { l1, scenes: {} as never, persona: {} as never, state },
    logger, modes, live,
  );
  const tool = registered.find((t) => t.name === 'memory_redistill_language')!;
  return { dataDir, l1, state, tool };
}

describe('memory_redistill_language 显式入口', () => {
  it('默认只读预览 / 未确认不写盘 / 未开写权限不写盘；返回待办总数与 byLang', async () => {
    const h = await setup(false);
    const dry = await h.tool.execute({ target: 'en' });
    expect(dry).toMatchObject({
      target: 'en', dryRun: true, started: false, running: false, phase: 'idle', total: 2,
    });
    expect(dry.byLang).toEqual({ zh: 1, en: 0, ja: 1, ko: 0, de: 0, es: 0, fr: 0, it: 0, pt: 0, ru: 0 });
    const notConfirmed = await h.tool.execute({ target: 'en', dryRun: false });
    expect(notConfirmed).toMatchObject({ dryRun: true, started: false, total: 2 });

    const denied = await h.tool.execute({ target: 'en', confirm: true });
    expect(denied).toMatchObject({ started: false, running: false });
    expect(String(denied.notice)).toContain('memoryMutate');
    expect(shared.calls).toHaveLength(0);
    const afterDenied = h.l1.getByIds(['m1', 'm2', 'm3']);
    expect(afterDenied.find((r) => r.id === 'm1')!.content).toBe('部署前必须运行 3 次检查。');
    expect(afterDenied.find((r) => r.id === 'm1')!.metadata?.dsh_output_lang).toBe('zh');
    expect(afterDenied.find((r) => r.id === 'm3')!.metadata?.dsh_output_lang).toBe('ja');
    expect(h.state.forFamily('work').l2Dirty).toBe(false);
    expect(h.state.forFamily('work').l3Dirty).toBe(false);

    const badTarget = await h.tool.execute({ target: 'xx', confirm: true });
    expect(badTarget.started).toBe(false);
    expect(String(badTarget.notice)).toContain('target');
    expect(shared.calls).toHaveLength(0);
  });

  it('confirm=true 且已授权：启动单飞任务，写回盖目标戳且 L2/L3 标脏并持久化；status 可轮询', async () => {
    const h = await setup(true);
    shared.replies.push(
      JSON.stringify({ content: 'Before deployment you must run 3 checks.' }),
      JSON.stringify({ content: 'Publish to E:/build/app in 2 steps.' }),
    );
    const started = await h.tool.execute({ target: 'en', confirm: true });
    expect(started.started).toBe(true);
    expect(typeof started.phase).toBe('string');
    expect(typeof started.done).toBe('number');
    expect(typeof started.detail).toBe('string');
    expect(started.dryRun).toBe(false);

    const final = await waitForLanguageRedistill();
    expect(final.phase).toBe('done');
    expect(final).toMatchObject({ target: 'en', running: false, total: 2, done: 2, updated: 2, failed: 0, deferred: 0 });
    expect(shared.calls).toHaveLength(2);

    const after = new Map(h.l1.getByIds(['m1', 'm2', 'm3']).map((r) => [r.id, r]));
    const m1 = after.get('m1')!;
    expect(m1.content).toBe('Before deployment you must run 3 checks.');
    expect(m1.metadata).toMatchObject({ dsh_output_lang: 'en', keep: 'x' });
    expect(m1.version).toBe(1);
    const m2 = after.get('m2')!;
    expect(m2.content).toBe('Keep me');
    expect(m2.version).toBe(0);
    const m3 = after.get('m3')!;
    expect(m3.content).toBe('Publish to E:/build/app in 2 steps.');
    expect(m3.metadata).toMatchObject({ dsh_output_lang: 'en', keep: 'y' });
    expect(m3.version).toBe(1);

    // 写回记录属于 work 族：两条 work 记录都成功 → work 族 L2/L3 标脏并保存到磁盘。
    const workState = h.state.forFamily('work');
    expect(workState.l2Dirty).toBe(true);
    expect(workState.l3Dirty).toBe(true);
    expect(workState.dirtyLanguage).toBe('en');
    const chatState = h.state.forFamily('chat');
    expect(chatState.l2Dirty).toBe(false);
    expect(chatState.l3Dirty).toBe(false);
    const reloaded = new StateStore(join(h.dataDir, 'state.json'), logger);
    await reloaded.load();
    expect(reloaded.forFamily('work')).toMatchObject({ l2Dirty: true, l3Dirty: true, dirtyLanguage: 'en' });

    const status = await h.tool.execute({ status: true });
    expect(status).toMatchObject({ running: false, phase: 'done', target: 'en', updated: 2 });
    expect(String(status.notice)).toContain('写回 2 条');

    const idleCancel = await h.tool.execute({ cancel: true });
    expect(idleCancel.running).toBe(false);
  });

  it('target=zh 时已带 zh 戳的不计入待办；返回剩余 en/ja 条数与分布', async () => {
    const h = await setup(true);
    const dryZh = await h.tool.execute({ target: 'zh' });
    expect(dryZh.total).toBe(2);
    expect(dryZh.byLang).toEqual({ zh: 0, en: 1, ja: 1, ko: 0, de: 0, es: 0, fr: 0, it: 0, pt: 0, ru: 0 });
    expect(String(dryZh.notice)).toContain('en=1, ja=1');
  });
});
