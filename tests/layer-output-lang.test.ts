import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger, MemoryRecord, SceneSummary } from '../src/types.js';

const calls: Array<{ layer?: string; system?: string; user?: string }> = [];
vi.mock('../src/llm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm.js')>();
  return {
    ...actual,
    callLLM: vi.fn(async (_ctx: unknown, _cfg: unknown, opts: { layer?: string; system?: string; user?: string }) => {
      calls.push({ layer: opts.layer, system: opts.system, user: opts.user });
      return opts.layer === 'l3' ? '# Profile\n\nEnglish profile.' : '[]';
    }),
  };
});

const { runSceneConsolidation } = await import('../src/pipeline/l2.js');
const { runPersona } = await import('../src/pipeline/l3.js');
const { layerLanguage } = await import('../src/language.js');
const { buildGraphProjectionPrompt, getGraphProjectionSystemPrompt } = await import('../src/prompts/graph-projection.js');
const { memorySchema } = await import('../src/config.js');

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as MemoryLogger;
const ctx = {} as Context;
const base = memorySchema({}) as MemoryConfig;
const cfg = {
  ...base,
  l2: { ...base.l2, enabled: true },
  l3: { ...base.l3, enabled: true },
} as MemoryConfig;

function record(metadata: Record<string, unknown> = {}, content = 'The user likes coffee.'): MemoryRecord {
  return {
    id: 'r1', content, type: 'work_fact', priority: 60, scene_name: 's', timestamps: [Date.now()],
    metadata, family: 'work', scope: 'global', workspaceId: '', createdAt: 1, updatedAt: 1,
  } as unknown as MemoryRecord;
}

describe('layer prompt language wiring', () => {
  it('L2 passes the newMemories stamp majority into buildScenePrompt', async () => {
    calls.length = 0;
    const scenes = { list: async () => [], read: async () => undefined, write: async () => '' } as never;
    await runSceneConsolidation(ctx, cfg, scenes, [record({ dsh_output_lang: 'en' })], logger, 'work');
    expect(calls[0]?.layer).toBe('l2');
    expect(calls[0]?.system).toContain('Output language / 输出语言: English');
    calls.length = 0;
    await runSceneConsolidation(ctx, cfg, scenes, [record({})], logger, 'work');
    expect(calls[0]?.system).toContain('Output language / 输出语言: 中文');
  });

  it('L3 uses explicit language and session sticky before zh', async () => {
    const summary: SceneSummary = {
      path: 's.md', created: 't', updated: new Date().toISOString(), summary: 's', heat: 1,
    };
    const scenes = { list: async () => [summary], read: async () => undefined } as never;
    const persona = { read: async () => undefined, write: async () => undefined } as never;
    const makeState = () => ({
      lastExtractAt: 0, lastSceneName: '', totalExtracted: 1, newMemoriesSinceL2: 0, lastL2At: 0,
      memoriesSinceL3: 0, lastL3At: 0, hasPersona: false,
    });
    calls.length = 0;
    await runPersona(ctx, { ...cfg, language: { output: 'en' } } as MemoryConfig, scenes, persona, makeState() as never, logger, 'chat');
    expect(calls[0]?.system).toContain('Output language / 输出语言: English');
    calls.length = 0;
    await runPersona(ctx, { ...cfg, language: { output: 'auto' } } as MemoryConfig, scenes, persona, makeState() as never, logger, 'chat', 's1', { sticky: 'en' });
    expect(calls[0]?.system).toContain('Output language / 输出语言: English');
  });

  it('graph uses the records stamp majority while keeping the relation-word heading', () => {
    const records = [record({ dsh_output_lang: 'en' }, 'The user uses GraphX.')];
    const lang = layerLanguage(cfg, records);
    expect(lang).toBe('en');
    const system = getGraphProjectionSystemPrompt(lang);
    const user = buildGraphProjectionPrompt({ records, nodes: [], edges: [], lang });
    expect(system).toContain('Output language / 输出语言: English');
    expect(system).toContain('## 关系词(用规范中文)');
    expect(user).toContain('Output language / 输出语言: English');
  });
});
