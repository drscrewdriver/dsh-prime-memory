import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';

const calls: Array<{ system?: string; user?: string }> = [];
const replies: string[] = [];
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { system?: string; user?: string }) => {
      calls.push({ system: opts.system, user: opts.user });
      return replies.shift() ?? 'null';
    }),
  };
});

const { reshapeOne, reshapePassesGate } = await import('../src/redistill-backfill.js');
const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as MemoryLogger;
const cfg = {} as MemoryConfig;
const ctx = {} as Context;

function record(lang?: string): MemoryRecord {
  return {
    id: 'r1',
    content: 'old content',
    type: 'work_fact',
    metadata: lang === undefined ? {} : { dsh_output_lang: lang },
  } as unknown as MemoryRecord;
}

describe('redistill language guard', () => {
  it('keeps the zh prompt byte-identical and requires English sections for an en record', async () => {
    calls.length = 0;
    replies.push(JSON.stringify({ content: '结论：X。依据：Y。适用范围：Z。', keywords: ['x'], usage_scenario: ['when x'] }));
    await reshapeOne(ctx, cfg, logger, record('zh'));
    const zhSystem = calls[0].system ?? '';

    replies.push(JSON.stringify({ content: '## Finding\nX.\n\n## Evidence\nY.', keywords: ['x'], usage_scenario: ['when x'] }));
    await reshapeOne(ctx, cfg, logger, record('en'));
    const enSystem = calls[1].system ?? '';
    expect(zhSystem).not.toBe(enSystem);
    expect(enSystem).not.toContain('节名**逐字**用在下面列出的类型要素名');
    expect(enSystem).toContain('2–3 markdown sections');
    expect(enSystem).toContain('English');
    expect(enSystem).toContain('## Section Name');

    replies.push(JSON.stringify({ content: '## Finding\nX.\n\n## Evidence\nY.', keywords: [], usage_scenario: [] }));
    await reshapeOne(ctx, cfg, logger, record(undefined));
    expect(calls[2].system).toBe(zhSystem);
  });

  it('applies the structural gate to en and the legacy gate to zh', () => {
    expect(reshapePassesGate('work_fact', 'old', '## Finding\nX.\n\n## Evidence\nY.', 'en')).toBe(true);
    expect(reshapePassesGate('work_fact', 'old', '## Finding\nX.', 'en')).toBe(false);
    expect(reshapePassesGate('work_fact', 'old', '结论：X。依据：Y。适用范围：Z。')).toBe(true);
  });
});
