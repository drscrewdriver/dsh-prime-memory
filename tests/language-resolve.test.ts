import { describe, expect, it } from 'vitest';
import type { MemoryConfig } from '../src/config.js';
import {
  layerLanguage,
  resolveOutputLanguage,
  type LanguageVoteMessage,
} from '../src/language.js';

const cfg = (output: string): Pick<MemoryConfig, 'language'> =>
  ({ language: { output: output as never } });

const en = 'I really like to brew coffee at home on weekends.';
const zh = '我喜欢在周末做手冲咖啡，也喜欢研究咖啡豆的产地。';
const msgs = (...contents: string[]): LanguageVoteMessage[] =>
  contents.map((content) => ({ role: 'user', content }));

describe('resolveOutputLanguage', () => {
  it('explicit config outranks detection, sticky, and store majority', () => {
    expect(
      resolveOutputLanguage(cfg('ja'), {
        userMessages: msgs(en, en, en, zh),
        sticky: 'fr',
        storeMajority: 'de',
      }),
    ).toBe('ja');
  });

  it('uses a confident current-round detection before sticky', () => {
    expect(
      resolveOutputLanguage(cfg('auto'), {
        userMessages: msgs(en, en, en, zh),
        sticky: 'fr',
        storeMajority: 'de',
      }),
    ).toBe('en');
  });

  it('falls back to sticky when detection is weak or absent', () => {
    expect(
      resolveOutputLanguage(cfg('auto'), {
        userMessages: msgs(en, en, zh, zh),
        sticky: 'fr',
        storeMajority: 'de',
      }),
    ).toBe('fr');
    expect(resolveOutputLanguage(cfg('auto'), { userMessages: msgs('ok'), sticky: 'fr' })).toBe('fr');
  });

  it('uses store majority before the zh fallback', () => {
    expect(
      resolveOutputLanguage(cfg('auto'), { userMessages: msgs('ok'), storeMajority: 'de' }),
    ).toBe('de');
    expect(resolveOutputLanguage(cfg('auto'), {})).toBe('zh');
  });
});

describe('layerLanguage', () => {
  const rec = (lang?: unknown) => ({ metadata: lang === undefined ? {} : { dsh_output_lang: lang } });

  it('explicit config outranks record stamps', () => {
    expect(layerLanguage(cfg('en'), [rec('zh'), rec('zh')])).toBe('en');
  });

  it('takes the majority of valid stamps and ignores invalid ones', () => {
    expect(layerLanguage(cfg('auto'), [rec('en'), rec('en'), rec('zh'), rec('xx'), rec(1)])).toBe('en');
    expect(layerLanguage(cfg('auto'), [rec('en'), rec('zh')])).toBe('zh');
    expect(layerLanguage(cfg('auto'), [rec('xx'), rec(undefined)])).toBe('zh');
  });
});
