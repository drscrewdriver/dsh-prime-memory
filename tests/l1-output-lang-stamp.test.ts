import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';

const calls: Array<{ layer?: string; system?: string; user?: string }> = [];
const extractQueue: string[] = [];
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { layer?: string; system?: string; user?: string }) => {
      calls.push({ layer: opts.layer, system: opts.system, user: opts.user });
      if (opts.layer === 'l1-extract') return extractQueue.shift() ?? '[]';
      if (opts.layer === 'l1-dedup') {
        const ids = [...String(opts.user ?? '').matchAll(/record_id: (mem_[^)]+)\)/g)].map((m) => m[1]);
        return JSON.stringify(ids.map((record_id) => ({ record_id, action: 'store' })));
      }
      return '[]';
    }),
  };
});

const { runExtraction, mergeAxes, toStoreRecord } = await import('../src/pipeline/l1.js');
const { L1Store } = await import('../src/store/l1.js');
const { MemoryDb } = await import('../src/store/sqlite.js');
const { memorySchema } = await import('../src/config.js');

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as MemoryLogger;
const ctx = {} as Context;
let dir: string;
let db: import('../src/store/sqlite.js').MemoryDb | undefined;
afterAll(async () => {
  db?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function states(): never {
  const s = () => ({ lastScene: '', chain: [], lastAt: 0, lastRunAt: 0, warmupThreshold: 0, distilledCount: 0 });
  return { chat: s(), work: s() } as never;
}
function extraction(content = '团队决定使用新的发布流程。'): string {
  return JSON.stringify([
    {
      scene_name: '输出语言验证',
      message_ids: ['m1'],
      memories: [
        { content, type: 'work_fact', priority: 60, family: 'work', source_message_ids: ['m1'], metadata: {} },
      ],
    },
  ]);
}
const msg = (content: string) => ({ id: 'm1', role: 'user' as const, content, timestamp: 1_700_000_000_000 });

async function setup(): Promise<{ store: InstanceType<typeof L1Store>; cfg: MemoryConfig }> {
  dir = await mkdtemp(join(tmpdir(), 'dsh-l1-lang-'));
  const dataDir = join(dir, 'data');
  db = new MemoryDb(join(dataDir, 'memory.db'), 0);
  db.init();
  const store = new L1Store(dataDir, db, undefined, 'keyword', logger, 0);
  await store.init();
  const cfg = { ...(memorySchema({}) as MemoryConfig), dataDir };
  return { store, cfg };
}

describe('L1 output-language stamp', () => {
  it('writes the explicit lang and sends the English directive to extraction and dedup', async () => {
    const { store, cfg } = await setup();
    calls.length = 0;
    extractQueue.push(extraction('The team decided to use the new release process.'));
    const r = await runExtraction(
      ctx, cfg, store, states(), [msg('团队决定使用新的发布流程。')], [], logger, 'work',
      undefined, undefined, undefined, undefined, 'en',
    );
    expect(r.newRecords[0]?.metadata?.dsh_output_lang).toBe('en');
    const extractCall = calls.find((c) => c.layer === 'l1-extract');
    expect(extractCall?.system).toContain('Output language / 输出语言: English');
    expect(extractCall?.user?.startsWith('**Output language / 输出语言: English')).toBe(true);
    const dedupCall = calls.find((c) => c.layer === 'l1-dedup');
    expect(dedupCall?.system).toContain('Output language / 输出语言: English');
    expect(dedupCall?.user?.startsWith('**Output language / 输出语言: English')).toBe(true);
  });

  it('resolves auto from pending user messages when the tail argument is omitted', async () => {
    const { store, cfg } = await setup();
    extractQueue.push(extraction());
    const zh = await runExtraction(ctx, cfg, store, states(), [msg('我喜欢在周末做手冲咖啡，也喜欢研究咖啡豆的产地。')], [], logger, 'work');
    expect(zh.newRecords[0]?.metadata?.dsh_output_lang).toBe('zh');

    extractQueue.push(extraction('The user really likes brewing coffee at home on weekends.'));
    const en = await runExtraction(
      ctx, cfg, store, states(),
      [msg('I really like to brew coffee at home on weekends and try new beans.')],
      [], logger, 'work',
    );
    expect(en.newRecords[0]?.metadata?.dsh_output_lang).toBe('en');
  });

  it('preserves a valid stamp through mergeAxes and drops invalid stamps', () => {
    expect(mergeAxes({}, [{ dsh_output_lang: 'en' }]).metadata.dsh_output_lang).toBe('en');
    expect(mergeAxes({ dsh_output_lang: 'xx' }, [{ dsh_output_lang: 'en' }]).metadata.dsh_output_lang).toBe('en');
    expect(mergeAxes({ dsh_output_lang: 'en' }, []).metadata.dsh_output_lang).toBe('en');
    expect(mergeAxes({ dsh_output_lang: 'xx' }, []).metadata.dsh_output_lang).toBeUndefined();
  });

  it('toStoreRecord writes the resolved output language stamp', () => {
    const m = {
      record_id: 'r1', content: 'c', type: 'work_fact', priority: 60, scene_name: 's',
      family: 'work', scope: 'global', workspaceId: '', repoKeyName: '', repoKeyOwner: '',
      applicability: '', source_message_ids: [], metadata: {}, outputLang: 'en',
    } as never;
    const rec: MemoryRecord = toStoreRecord(m, 1, 1);
    expect(rec.metadata?.dsh_output_lang).toBe('en');
  });
});
