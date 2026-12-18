import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';

const calls: Array<{ layer?: string; system?: string; user?: string }> = [];
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { layer?: string; system?: string; user?: string }) => {
      calls.push(opts);
      if (opts.layer === 'l2') return '[]';
      if (opts.layer === 'l3') return '# Profile\n\nEnglish profile refreshed after language migration.';
      return '[]';
    }),
  };
});

const { MemoryRunner } = await import('../src/pipeline/runner.js');
const { L1Store } = await import('../src/store/l1.js');
const { MemoryDb } = await import('../src/store/sqlite.js');
const { StateStore } = await import('../src/store/state.js');
const { SessionModeStore } = await import('../src/store/session-modes.js');
const { SceneStore } = await import('../src/store/scenes.js');
const { PersonaStore } = await import('../src/store/persona.js');
const { memorySchema } = await import('../src/config.js');

const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
let dir = '';
let db: import('../src/store/sqlite.js').MemoryDb | undefined;
afterAll(async () => {
  try { db?.close(); } catch { /* already closed */ }
  if (dir) await rm(dir, { recursive: true, force: true });
});

function forcedTurn(runner: InstanceType<typeof MemoryRunner>, sessionId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runner turn timed out')), 8_000);
    runner.enqueue(sessionId, [], 'auto', {
      force: true,
      onTurnDone: () => {
        clearTimeout(timer);
        resolve();
      },
    });
  });
}

describe('常规管线消费语言重蒸馏 L2/L3 脏标', () => {
  it('无新消息也按脏标与目标语言强制跑 L2/L3，成功后清除脏标', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-runner-dirty-'));
    const dataDir = join(dir, 'data');
    db = new MemoryDb(join(dataDir, 'memory.db'), 0);
    db.init();
    const l1 = new L1Store(dataDir, db, undefined, 'keyword', logger, 0);
    await l1.init();
    const now = Date.now();
    const rec: MemoryRecord = {
      id: 'w1', type: 'work_fact', family: 'work', content: '部署前必须运行 3 次检查。',
      metadata: { dsh_output_lang: 'zh' }, priority: 60, scene_name: '发布',
      timestamps: [now], createdAt: now, updatedAt: now, version: 1,
    } as MemoryRecord;
    await l1.appendNew([rec]);

    const scenes = { chat: new SceneStore(dataDir, 'chat'), work: new SceneStore(dataDir, 'work') };
    await scenes.chat.init();
    await scenes.work.init();
    await scenes.work.write('发布.md', '# 发布\n历史场景内容。\n');
    const persona = { chat: new PersonaStore(dataDir, 'chat'), work: new PersonaStore(dataDir, 'work') };
    await persona.chat.init();
    await persona.work.init();
    await persona.work.write('# Old profile\n\n旧画像。');

    const state = new StateStore(join(dataDir, 'state.json'), logger);
    const modes = new SessionModeStore(join(dataDir, 'modes.json'), 'auto');
    await modes.init();
    const base = memorySchema({}) as MemoryConfig;
    const cfg = {
      ...base,
      dataDir,
      l2: { ...base.l2, enabled: true, minNewMemories: 99 },
      l3: { ...base.l3, enabled: true, interval: 999 },
      graph: { ...base.graph, enabled: false },
      extract: { ...base.extract, enabled: true, minMessages: 50 },
      language: { output: 'auto' },
    } as MemoryConfig;
    const live = { get: () => ({ enabled: true, distill: true, recall: true, capture: true }) } as never;
    const ctx = { effect: () => () => {} } as unknown as Context;
    const runner = new MemoryRunner(
      ctx, cfg,
      { l1, state, scenes, persona },
      logger, live, modes,
    );
    await runner.init();
    const workState = runner.states.work;
    workState.l2Dirty = true;
    workState.l3Dirty = true;
    workState.dirtyLanguage = 'en';
    workState.lastL3At = Date.now();
    workState.hasPersona = true;
    calls.length = 0;

    try {
      await forcedTurn(runner, 'dirty-session');
      const l2 = calls.filter((c) => c.layer === 'l2');
      const l3 = calls.filter((c) => c.layer === 'l3');
      expect(l2, '无新消息且阈值远未达标，但脏标仍触发 L2').toHaveLength(1);
      expect(l2[0].system).toContain('Output language / 输出语言: English');
      expect(l2[0].user).toContain('部署前必须运行 3 次检查。');
      const l3English = l3.filter((c) => c.system?.includes('Output language / 输出语言: English'));
      expect(l3English, 'L3 同样由脏标强制触发并沿用目标语言').toHaveLength(1);
      expect(await persona.work.read()).toContain('English profile refreshed after language migration.');
      expect(workState.l2Dirty).toBe(false);
      expect(workState.l3Dirty).toBe(false);
    } finally {
      runner.stop();
    }
  });
});
