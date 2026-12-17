import { describe, expect, it } from 'vitest';
import {
  EXTRACT_ALL_MEMORIES_SYSTEM_PROMPT,
  EXTRACT_MEMORIES_SYSTEM_PROMPT,
  EXTRACT_WORK_MEMORIES_SYSTEM_PROMPT,
  formatExtractionPrompt,
  getExtractMemoriesSystemPrompt,
} from '../src/prompts/l1-extraction.js';
import {
  ALL_CONFLICT_DETECTION_SYSTEM_PROMPT,
  CONFLICT_DETECTION_SYSTEM_PROMPT,
  WORK_CONFLICT_DETECTION_SYSTEM_PROMPT,
  formatBatchConflictPrompt,
  getConflictDetectionSystemPrompt,
} from '../src/prompts/l1-dedup.js';
import { PERSONA_HEADINGS, buildPersonaPrompt } from '../src/prompts/persona.js';
import { SCENE_HEADINGS, buildScenePrompt } from '../src/prompts/scene.js';
import { buildGraphProjectionPrompt, getGraphProjectionSystemPrompt } from '../src/prompts/graph-projection.js';
import { applyOutputLanguage, languageDirective } from '../src/prompts/output-language.js';
import type { ExtractedMemory, MemoryRecord } from '../src/types.js';

const msg = (id: string, text: string) => ({
  id,
  role: 'user' as const,
  content: text,
  timestamp: 1_700_000_000_000,
});

describe('output-language directive', () => {
  it('is bilingual, names the language, disclaims Chinese prompt, and preserves identifiers', () => {
    const d = languageDirective('en');
    expect(d).toContain('Output language / 输出语言: English');
    expect(d).toContain('不代表输出语言为中文');
    expect(d).toContain('JSON keys');
    expect(d).toContain('ISO timestamps');
    expect(d).toContain('record_id');
    expect(d).toContain('merged_content');
    expect(d).toContain('merged_title');
  });

  it('returns the original text when lang is undefined and replaces the soft line otherwise', () => {
    const original = '**输出语言**：使用输入语言\n\n正文';
    expect(applyOutputLanguage(original, undefined)).toBe(original);
    const out = applyOutputLanguage(original, 'en');
    expect(out.startsWith(languageDirective('en'))).toBe(true);
    expect(out).not.toContain('**输出语言**：使用输入语言');
    expect(out).toContain('正文');
  });
});

describe('L1 extraction prompts', () => {
  it('is byte-identical to base constants when lang is omitted', () => {
    for (const [mode, base] of [
      ['auto', EXTRACT_ALL_MEMORIES_SYSTEM_PROMPT],
      ['work', EXTRACT_WORK_MEMORIES_SYSTEM_PROMPT],
      ['chat', EXTRACT_MEMORIES_SYSTEM_PROMPT],
    ] as const) {
      expect(getExtractMemoriesSystemPrompt(mode, {})).toBe(base);
      expect(getExtractMemoriesSystemPrompt(mode, { lang: undefined })).toBe(base);
    }
  });

  it('puts the English directive at the top and removes the soft line', () => {
    const system = getExtractMemoriesSystemPrompt('auto', { lang: 'en' });
    expect(system.startsWith(languageDirective('en'))).toBe(true);
    expect(system).not.toContain('**输出语言**：所有自由文本字段');
    const user = formatExtractionPrompt({ newMessages: [msg('m1', 'hello')], lang: 'en' });
    expect(user.startsWith(languageDirective('en'))).toBe(true);
    expect(user).not.toContain('**输出语言**：根据下方');
  });
});

describe('L1 dedup prompts', () => {
  it('is byte-identical to base constants when lang is omitted', () => {
    for (const [mode, base] of [
      ['auto', ALL_CONFLICT_DETECTION_SYSTEM_PROMPT],
      ['work', WORK_CONFLICT_DETECTION_SYSTEM_PROMPT],
      ['chat', CONFLICT_DETECTION_SYSTEM_PROMPT],
    ] as const) {
      expect(getConflictDetectionSystemPrompt(mode, {})).toBe(base);
      expect(getConflictDetectionSystemPrompt(mode, { lang: undefined })).toBe(base);
    }
  });

  it('localizes system and batch prompts', () => {
    const system = getConflictDetectionSystemPrompt('auto', { lang: 'en' });
    expect(system.startsWith(languageDirective('en'))).toBe(true);
    expect(system).not.toContain('**输出语言**：`merged_content` 使用与候选池');
    const candidate = {
      id: 'r1', content: 'existing', type: 'persona', priority: 60, scene_name: 's',
      timestamps: [], metadata: {},
    } as unknown as MemoryRecord;
    const fresh = {
      record_id: 'n1', content: 'new', type: 'persona', scene_name: 's', priority: 60,
      timestamps: [], source_message_ids: [], metadata: {},
    } as unknown as ExtractedMemory & { record_id: string };
    const batch = formatBatchConflictPrompt([{ newMemory: fresh, candidates: [candidate] }], { lang: 'en' });
    expect(batch.startsWith(languageDirective('en'))).toBe(true);
    expect(batch).not.toContain('**输出语言**：`merged_content`');
  });
});

describe('L2/L3/L3 graph prompts', () => {
  const sceneParams = {
    memoriesJson: '[]', sceneSummaries: '', sceneContents: '', currentTimestamp: 't',
    existingSceneFiles: [], maxScenes: 12, family: 'chat' as const,
  };
  const personaParams = {
    mode: 'first' as const, family: 'chat' as const, currentTime: 't', totalProcessed: 0,
    sceneCount: 0, changedSceneCount: 0, changedScenesContent: 'x',
  };

  it('scene: default unchanged; zh/en skeletons; other languages use English skeleton plus translation instruction', () => {
    const base = buildScenePrompt(sceneParams);
    expect(buildScenePrompt({ ...sceneParams, lang: undefined })).toEqual(base);
    const zhPrompt = buildScenePrompt({ ...sceneParams, lang: 'zh' }).systemPrompt;
    for (const h of SCENE_HEADINGS.zh) expect(zhPrompt).toContain(h);
    const enPrompt = buildScenePrompt({ ...sceneParams, lang: 'en' }).systemPrompt;
    for (const h of SCENE_HEADINGS.en) expect(enPrompt).toContain(h);
    expect(enPrompt).not.toContain('## 用户核心特征');
    const dePrompt = buildScenePrompt({ ...sceneParams, lang: 'de' }).systemPrompt;
    expect(dePrompt).toContain('User Core Traits');
    expect(dePrompt).toContain('译为目标语言');
    expect(buildScenePrompt({ ...sceneParams, lang: 'en' }).userPrompt.startsWith(languageDirective('en'))).toBe(true);
  });

  it('persona: default unchanged; zh/en skeleton headings; other languages get translation instruction', () => {
    const base = buildPersonaPrompt(personaParams);
    expect(buildPersonaPrompt({ ...personaParams, lang: undefined })).toEqual(base);
    const zhPrompt = buildPersonaPrompt({ ...personaParams, lang: 'zh' }).systemPrompt;
    for (const h of PERSONA_HEADINGS.zh) expect(zhPrompt).toContain(h);
    const enPrompt = buildPersonaPrompt({ ...personaParams, lang: 'en' }).systemPrompt;
    for (const h of PERSONA_HEADINGS.en) expect(enPrompt).toContain(h);
    const dePrompt = buildPersonaPrompt({ ...personaParams, lang: 'de' }).systemPrompt;
    expect(dePrompt).toContain('译为目标语言');
    expect(buildPersonaPrompt({ ...personaParams, lang: 'en' }).userPrompt.startsWith(languageDirective('en'))).toBe(true);
  });

  it('graph: default unchanged; en adds directive while keeping the Chinese relation-word heading', () => {
    const base = getGraphProjectionSystemPrompt();
    expect(getGraphProjectionSystemPrompt(undefined)).toBe(base);
    const en = getGraphProjectionSystemPrompt('en');
    expect(en.startsWith(languageDirective('en'))).toBe(true);
    expect(en).toContain('## 关系词(用规范中文)');
    const user = buildGraphProjectionPrompt({ records: [], nodes: [], edges: [], lang: 'en' });
    expect(user.startsWith(languageDirective('en'))).toBe(true);
    expect(buildGraphProjectionPrompt({ records: [], nodes: [], edges: [] })).toBe(
      buildGraphProjectionPrompt({ records: [], nodes: [], edges: [], lang: undefined }),
    );
  });
});
