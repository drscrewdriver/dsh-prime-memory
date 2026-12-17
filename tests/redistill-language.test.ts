import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';
import type { L1Store } from '../src/store/l1.js';

const shared = vi.hoisted(() => ({
  calls: [] as Array<{ system?: string; user?: string; layer?: string; maxTokens?: number; reasoningEffort?: string; signal?: unknown }>,
  replies: [] as Array<string | ((opts: { user?: string }) => string)>,
  holdMs: 0,
}));

vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { system?: string; user?: string; layer?: string; maxTokens?: number; reasoningEffort?: string; signal?: AbortSignal }) => {
      shared.calls.push(opts);
      if (shared.holdMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, shared.holdMs);
          opts.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          }, { once: true });
        });
      }
      const reply = shared.replies.shift();
      return typeof reply === 'function' ? reply(opts) : reply ?? 'null';
    }),
  };
});

const {
  scanLanguageRedistill,
  buildLanguageRedistillSystemPrompt,
  protectedLanguageTokens,
  languageRedistillPassesGate,
  redistillLanguageOne,
  runLanguageRedistillOnce,
  startLanguageRedistill,
  waitForLanguageRedistill,
  languageRedistillState,
} = await import('../src/redistill-language.js');

const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const ctx = {} as Context;
const cfg = {
  backfill: { maxRecords: 300, timeBudgetMs: 900_000, callTimeoutMs: 240_000, concurrency: 1, cancelGraceMs: 15_000 },
} as unknown as MemoryConfig;

type Row = { id: string; type: string; content: string; metadata: Record<string, unknown> };

function makeRecord(row: Row, patch: Partial<MemoryRecord> = {}): MemoryRecord {
  const now = 1_700_000_000_000;
  return {
    id: row.id,
    type: row.type,
    content: row.content,
    metadata: { ...row.metadata },
    priority: 60,
    scene_name: 's',
    timestamps: [now],
    createdAt: now,
    updatedAt: now,
    family: row.type.startsWith('work') ? 'work' : 'chat',
    version: 0,
    ...patch,
  } as MemoryRecord;
}

function fakeL1(rows: Row[], opts: { vectorsReady?: boolean } = {}) {
  const map = new Map(rows.map((r) => [r.id, makeRecord(r)]));
  const activeForSkeleton = vi.fn((limit: number, offset: number) =>
    offset === 0 ? rows.slice(0, limit) : []);
  const getByIds = vi.fn((ids: string[]) => ids.map((id) => map.get(id)).filter((r): r is MemoryRecord => r !== undefined).map((r) => ({ ...r, metadata: { ...(r.metadata ?? {}) } })));
  const appendNew = vi.fn(async (records: MemoryRecord[]) => {
    for (const r of records) map.set(r.id, { ...r, metadata: { ...(r.metadata ?? {}) } });
  });
  return {
    map,
    vectorsReady: vi.fn(() => opts.vectorsReady !== false),
    activeForSkeleton,
    getByIds,
    appendNew,
  } as unknown as Pick<L1Store, 'activeForSkeleton' | 'getByIds' | 'appendNew' | 'vectorsReady'> & {
    map: Map<string, MemoryRecord>;
    vectorsReady: ReturnType<typeof vi.fn>;
    activeForSkeleton: ReturnType<typeof vi.fn>;
    getByIds: ReturnType<typeof vi.fn>;
    appendNew: ReturnType<typeof vi.fn>;
  };
}

beforeEach(() => {
  shared.calls.length = 0;
  shared.replies.length = 0;
  shared.holdMs = 0;
});

describe('存量语言重蒸馏筛选器', () => {
  it('按有效 dsh_output_lang !== target 筛选；缺戳按 zh；返回 total 与 byLang', () => {
    const rows: Row[] = [
      { id: 'a', type: 'work_fact', content: '无戳中文', metadata: {} },
      { id: 'b', type: 'work_fact', content: 'already english', metadata: { dsh_output_lang: 'en' } },
      { id: 'c', type: 'preference', content: '日本語', metadata: { dsh_output_lang: 'ja' } },
      { id: 'd', type: 'work_fact', content: '带戳中文', metadata: { dsh_output_lang: 'zh' } },
      { id: 'e', type: 'work_fact', content: '非法戳', metadata: { dsh_output_lang: 'xx' } },
    ];
    const l1 = fakeL1(rows);
    const toEn = scanLanguageRedistill(l1, 'en');
    expect(toEn.total).toBe(4);
    expect(toEn.items.map((x) => x.id)).toEqual(['a', 'c', 'd', 'e']);
    expect(toEn.byLang).toMatchObject({ zh: 3, en: 0, ja: 1 });
    expect(toEn.scanned).toBe(5);

    const toZh = scanLanguageRedistill(l1, 'zh');
    expect(toZh.total).toBe(2);
    expect(toZh.items.map((x) => `${x.id}:${x.current}`)).toEqual(['b:en', 'c:ja']);
    expect(toZh.byLang).toMatchObject({ zh: 0, en: 1, ja: 1 });
    expect(l1.appendNew).not.toHaveBeenCalled();
  });
});

describe('语言重蒸馏 prompt 与输出闸门', () => {
  it('系统提示词点名目标语言并声明只换语言、保留事实/标识符/路径/数字', () => {
    for (const [target, name] of [['en', 'English'], ['zh', '中文'], ['ja', '日本語']] as const) {
      const sys = buildLanguageRedistillSystemPrompt(target);
      expect(sys).toContain(name);
      expect(sys).toContain('Do NOT add, remove, infer or alter any fact');
      expect(sys).toContain('Preserve verbatim');
      expect(sys).toContain('code and code fences');
      expect(sys).toContain('file paths');
      expect(sys).toContain('version strings');
      expect(sys).toContain('{"content":"<rewritten memory content>"}');
    }
  });

  it('提取代码/路径/版本/数字与标识符等受保护 token', () => {
    const text = '发布 `dsh_output_lang` 到 E:/build/app，使用 --dry-run，共 3 次，版本 v0.35.0-rc.0。\n```ts\nconst a = 1;\n```';
    const tokens = protectedLanguageTokens(text);
    expect(tokens).toContain('`dsh_output_lang`');
    expect(tokens).toContain('E:/build/app');
    expect(tokens).toContain('--dry-run');
    expect(tokens).toContain('3');
    expect(tokens).toContain('v0.35.0-rc.0');
    expect(tokens).toContain('```ts\nconst a = 1;\n```');
  });

  it('只有实际变化且技术 token 原样保留才过闸；丢标识符/数字或原样返回都拒绝', () => {
    const old = '发布 `dsh_output_lang` 到 E:/build/app，共 3 次，版本 v0.35.0-rc.0。';
    const good = 'Publish `dsh_output_lang` to E:/build/app; 3 attempts, version v0.35.0-rc.0.';
    expect(languageRedistillPassesGate(old, good)).toBe(true);
    expect(languageRedistillPassesGate(old, 'Publish to E:/build/app; 3 attempts, version v0.35.0-rc.0.')).toBe(false);
    expect(languageRedistillPassesGate(old, 'Publish `dsh_output_lang` to E:/build/app; 4 attempts, version v0.35.0-rc.0.')).toBe(false);
    expect(languageRedistillPassesGate(old, old)).toBe(false);
    expect(languageRedistillPassesGate(old, '   ')).toBe(false);
  });

  it('单条请求是一条记忆、显式关思考、自带超时信号并解析 JSON 数组', async () => {
    shared.replies.push(JSON.stringify([{ content: 'Hello 3.' }]));
    const rec = makeRecord({ id: 'r1', type: 'work_fact', content: '你好 3。', metadata: {} });
    const out = await redistillLanguageOne(ctx, cfg, logger, 'en', rec);
    expect(out).toBe('Hello 3.');
    expect(shared.calls).toHaveLength(1);
    expect(shared.calls[0].system).toContain('English');
    expect(shared.calls[0].user).toContain('你好 3。');
    expect(shared.calls[0].user).not.toContain('记忆列表');
    expect(shared.calls[0].layer).toBe('l1-extract');
    expect(shared.calls[0].reasoningEffort).toBe('off');
    expect(shared.calls[0].maxTokens).toBe(2048);
    expect(shared.calls[0].signal).toBeInstanceOf(AbortSignal);
  });
});

describe('语言重蒸馏批处理（单飞/有界/写回盖戳）', () => {
  it('有界 maxRecords：只处理本批、写回盖目标戳并保留其它元数据，剩余计 deferred', async () => {
    const rows: Row[] = [
      { id: 'm1', type: 'work_fact', content: '部署前必须运行 3 次检查。', metadata: { dsh_output_lang: 'zh', keep: 'x' } },
      { id: 'm2', type: 'work_fact', content: 'Keep me', metadata: { dsh_output_lang: 'en' } },
      { id: 'm3', type: 'preference', content: '毎日 2 杯のコーヒーを飲む。', metadata: {} },
      { id: 'm4', type: 'preference', content: '日曜日は 4 回休む。', metadata: { dsh_output_lang: 'zh' } },
    ];
    const l1 = fakeL1(rows);
    l1.map.get('m1')!.version = 2;
    shared.replies.push(
      JSON.stringify({ content: 'Before deployment you must run 3 checks.' }),
      JSON.stringify({ content: 'Drink 2 cups of coffee every day.' }),
    );
    const committed: MemoryRecord[] = [];
    const state = await runLanguageRedistillOnce(
      { ctx, cfg, l1, logger, onCommitted: (r) => { committed.push(r); } },
      'en',
      { maxRecords: 2 },
    );
    expect(state.phase).toBe('done');
    expect(state.running).toBe(false);
    expect(state).toMatchObject({ total: 2, done: 2, updated: 2, skipped: 0, failed: 0, deferred: 1 });
    expect(shared.calls).toHaveLength(2);
    expect(l1.appendNew).toHaveBeenCalledTimes(2);
    expect(committed.map((r) => r.id)).toEqual(['m1', 'm3']);

    const m1 = l1.map.get('m1')!;
    expect(m1.content).toBe('Before deployment you must run 3 checks.');
    expect(m1.metadata).toMatchObject({ dsh_output_lang: 'en', keep: 'x' });
    expect(m1.version).toBe(3);
    expect(m1.updatedAt).toBeGreaterThan(1_700_000_000_000);
    const m3 = l1.map.get('m3')!;
    expect(m3.content).toBe('Drink 2 cups of coffee every day.');
    expect(m3.metadata?.dsh_output_lang).toBe('en');
    expect(l1.map.get('m2')!.content).toBe('Keep me');
    expect(l1.map.get('m2')!.metadata?.dsh_output_lang).toBe('en');
  });

  it('质量闸不过（丢数字）不写回、不盖戳，计 skipped', async () => {
    const l1 = fakeL1([{ id: 'm1', type: 'work_fact', content: '需要重试 3 次。', metadata: { dsh_output_lang: 'zh' } }]);
    shared.replies.push(JSON.stringify({ content: 'Retry several times.' }));
    const state = await runLanguageRedistillOnce({ ctx, cfg, l1, logger }, 'en');
    expect(state).toMatchObject({ updated: 0, skipped: 1, failed: 0, done: 1, total: 1 });
    expect(l1.appendNew).not.toHaveBeenCalled();
    expect(l1.map.get('m1')!.metadata?.dsh_output_lang).toBe('zh');
  });

  it('向量未就绪 → blocked，不扫描、不写回', async () => {
    const l1 = fakeL1([{ id: 'm1', type: 'work_fact', content: '中文', metadata: {} }], { vectorsReady: false });
    const state = await runLanguageRedistillOnce({ ctx, cfg, l1, logger }, 'en');
    expect(state.phase).toBe('blocked');
    expect(l1.activeForSkeleton).not.toHaveBeenCalled();
    expect(l1.appendNew).not.toHaveBeenCalled();
  });

  it('单飞：运行中再次 start 返回 started=false、不启动第二个任务', async () => {
    const l1 = fakeL1([
      { id: 'a1', type: 'work_fact', content: '甲 1', metadata: {} },
      { id: 'a2', type: 'work_fact', content: '乙 2', metadata: {} },
      { id: 'a3', type: 'work_fact', content: '丙 3', metadata: {} },
    ]);
    shared.holdMs = 30;
    shared.replies.push(
      JSON.stringify({ content: 'A 1' }),
      JSON.stringify({ content: 'B 2' }),
      JSON.stringify({ content: 'C 3' }),
    );
    const first = startLanguageRedistill({ ctx, cfg, l1, logger }, 'en');
    expect(first.started).toBe(true);
    const second = startLanguageRedistill({ ctx, cfg, l1, logger }, 'en');
    expect(second.started).toBe(false);
    expect(second.running).toBe(true);
    const final = await waitForLanguageRedistill();
    expect(final.running).toBe(false);
    expect(final.phase).toBe('done');
    expect(final.updated).toBe(3);
    expect(shared.calls).toHaveLength(3);
    expect(languageRedistillState().done).toBe(3);
  });
});
