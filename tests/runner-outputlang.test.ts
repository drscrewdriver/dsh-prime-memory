import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger, ConversationMessage } from '../src/types.js';

const extractQueue: string[] = [];
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { layer?: string; user?: string }) => {
      if (opts.layer === 'l1-extract') return extractQueue.shift() ?? '[]';
      if (opts.layer === 'l1-dedup') {
        const ids = [...String(opts.user ?? '').matchAll(/record_id: (mem_[^)]+)\)/g)].map((m) => m[1]);
        return JSON.stringify(ids.map((record_id) => ({ record_id, action: 'store' })));
      }
      return '[]';
    }),
  };
});

const { MemoryRunner } = await import('../src/pipeline/runner.js');
const { L1Store } = await import('../src/store/l1.js');
const { MemoryDb } = await import('../src/store/sqlite.js');
const { StateStore } = await import('../src/store/state.js');
const { SessionModeStore } = await import('../src/store/session-modes.js');
const { memorySchema } = await import('../src/config.js');

const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
let dir: string;
let db: import('../src/store/sqlite.js').MemoryDb | undefined;
afterAll(async () => {
  db?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function extraction(content: string): string {
  return JSON.stringify([
    {
      scene_name: '输出语言粘住验证',
      message_ids: ['m1'],
      memories: [
        { content, type: 'work_fact', priority: 60, family: 'work', source_message_ids: ['m1'], metadata: {} },
      ],
    },
  ]);
}

function turn(sessionId: string, runner: InstanceType<typeof MemoryRunner>, content: string): Promise<void> {
  const message: ConversationMessage = { id: `m-${Math.random()}`, role: 'user', content, timestamp: Date.now() };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runner turn timed out')), 8000);
    runner.enqueue(sessionId, [message], 'auto', {
      force: true,
      onTurnDone: () => {
        clearTimeout(timer);
        resolve();
      },
    });
  });
}

describe('runner output language stickiness', () => {
  it('writes en on an English slice and keeps it for a following ok', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-runner-lang-'));
    const dataDir = join(dir, 'data');
    db = new MemoryDb(join(dataDir, 'memory.db'), 0);
    db.init();
    const l1 = new L1Store(dataDir, db, undefined, 'keyword', logger, 0);
    await l1.init();
    const state = new StateStore(join(dataDir, 'state.json'));
    const modes = new SessionModeStore(dataDir, 'auto');
    await modes.init();
    const base = memorySchema({}) as MemoryConfig;
    const cfg = {
      ...base,
      dataDir,
      l2: { ...base.l2, enabled: false },
      l3: { ...base.l3, enabled: false },
      graph: { ...base.graph, enabled: false },
      extract: { ...base.extract, enabled: true, minMessages: 1 },
      language: { output: 'auto' },
    } as MemoryConfig;
    const live = { get: () => ({ enabled: true, distill: true, recall: true, capture: true }) } as never;
    const ctx = { effect: () => () => {} } as unknown as Context;
    const runner = new MemoryRunner(
      ctx, cfg,
      { l1, state, scenes: {} as never, persona: {} as never },
      logger, live, modes,
    );
    await runner.init();

    extractQueue.push(extraction('The user likes to brew coffee at home on weekends.'));
    await turn('s-lang', runner, 'I really like to brew coffee at home on weekends and try new beans.');
    expect(modes.outputLangOf('s-lang')).toBe('en');
    const first = l1.list({ limit: 10, offset: 0, retired: false }).items;
    expect(first.at(-1)?.metadata?.dsh_output_lang).toBe('en');

    extractQueue.push(extraction('The user still prefers a quiet morning routine.'));
    await turn('s-lang', runner, 'ok');
    expect(modes.outputLangOf('s-lang')).toBe('en');
    const all = l1.list({ limit: 10, offset: 0, retired: false }).items;
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(all.every((r) => r.metadata?.dsh_output_lang === 'en')).toBe(true);
  });
});
