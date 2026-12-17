import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  OUTPUT_LANGUAGES,
  detectMainLanguage,
  detectMessageLanguage,
  isOutputLanguage,
  stripNonProse,
} from '../src/language.js';

describe('output language enum', () => {
  it('matches the locale files and rejects unknown values', () => {
    const localeDir = fileURLToPath(new URL('../locale/', import.meta.url));
    const fromLocale = readdirSync(localeDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''))
      .sort();
    expect([...OUTPUT_LANGUAGES].sort()).toEqual(fromLocale);
    expect(isOutputLanguage('xx')).toBe(false);
    expect(isOutputLanguage('en')).toBe(true);
  });
});

describe('detectMessageLanguage', () => {
  it('classifies Chinese, English, Japanese, Korean, Russian, and the Latin languages', () => {
    expect(detectMessageLanguage('我喜欢在周末做手冲咖啡，也喜欢研究咖啡豆的产地。')).toBe('zh');
    expect(detectMessageLanguage('I really like to brew coffee at home on weekends.')).toBe('en');
    expect(detectMessageLanguage('Ich möchte bitte am Wochenende zu Hause Kaffee kochen und gerne mehr darüber lernen.')).toBe('de');
    expect(detectMessageLanguage('Je voudrais apprendre à faire du café à la maison ce week-end, s’il vous plaît.')).toBe('fr');
    expect(detectMessageLanguage('Hola, quiero aprender a preparar café en casa este fin de semana, por favor.')).toBe('es');
    expect(detectMessageLanguage('Ciao, vorrei imparare a preparare il caffè a casa questo fine settimana, per favore.')).toBe('it');
    expect(detectMessageLanguage('Olá, eu gostaria de aprender a preparar café em casa neste fim de semana, por favor.')).toBe('pt');
    expect(detectMessageLanguage('週末は家でコーヒーを淹れて、ゆっくり読書をしたいです。')).toBe('ja');
    expect(detectMessageLanguage('週末家庭咖啡読書東京大学')).toBe('zh');
    expect(detectMessageLanguage('주말에 집에서 커피를 내려 마시고 책을 읽고 싶습니다.')).toBe('ko');
    expect(detectMessageLanguage('Я хочу научиться варить кофе дома в выходные дни.')).toBe('ru');
  });

  it('strips fenced logs, inline code, URLs, paths, flags, identifiers, and HTML', () => {
    const log = 'INFO Request received from /Users/alice/project/src/index.ts with --verbose and camelCaseName';
    const text = `我想确认一下这个接口的行为。\n\n\`\`\`\n${log}\n\`\`\`\n\n<code>日志</code>`;
    expect(stripNonProse(text)).not.toContain('<code>');
    expect(stripNonProse(text)).not.toContain('</code>');
    expect(stripNonProse(`\`${log}\``)).not.toContain('Request');
    expect(stripNonProse(log)).not.toContain('/Users/alice');
    expect(stripNonProse(log)).not.toContain('--verbose');
    expect(stripNonProse(log)).not.toContain('camelCaseName');
    expect(detectMessageLanguage(text)).toBe('zh');
  });

  it('abstains on short text, commands, and emoji', () => {
    expect(detectMessageLanguage('/pause')).toBeUndefined();
    expect(detectMessageLanguage('npm run build')).toBeUndefined();
    expect(detectMessageLanguage('git status')).toBeUndefined();
    expect(detectMessageLanguage('🎉🎉🎉')).toBeUndefined();
    expect(detectMessageLanguage('hello')).toBeUndefined();
  });
});

describe('detectMainLanguage', () => {
  it('votes per user message and requires 0.6 confidence', () => {
    expect(
      detectMainLanguage([
        { role: 'user', content: 'I really like to brew coffee at home on weekends.' },
        { role: 'assistant', content: '当然可以，我来帮你整理。' },
        { role: 'user', content: 'Could you recommend a good coffee grinder for my kitchen?' },
        { role: 'user', content: 'This pour over method is simple and reliable for beginners.' },
        { role: 'user', content: '我喜欢在周末做手冲咖啡，也喜欢研究咖啡豆的产地。' },
      ]),
    ).toEqual({ lang: 'en', confidence: 0.75 });
    expect(
      detectMainLanguage([
        { role: 'user', content: 'I really like to brew coffee at home on weekends.' },
        { role: 'user', content: 'Could you recommend a good coffee grinder for my kitchen?' },
        { role: 'user', content: '我喜欢在周末做手冲咖啡，也喜欢研究咖啡豆的产地。' },
        { role: 'user', content: '我喜欢在周末做手冲咖啡，也喜欢研究咖啡豆的产地。' },
      ]),
    ).toBeUndefined();
    expect(detectMainLanguage([{ role: 'user', content: '/pause' }])).toBeUndefined();
    expect(detectMainLanguage([{ role: 'assistant', content: 'I really like to brew coffee at home on weekends.' }])).toBeUndefined();
  });
});
