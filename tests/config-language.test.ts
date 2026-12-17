import { describe, expect, it } from 'vitest';
import { memorySchema } from '../src/config.js';
import { OUTPUT_LANGUAGES } from '../src/language.js';

describe('language.output config', () => {
  it('defaults to auto', () => {
    const parsed = memorySchema({}) as { language: { output: string } };
    expect(parsed.language.output).toBe('auto');
  });

  it('accepts auto and all ten languages', () => {
    for (const value of ['auto', ...OUTPUT_LANGUAGES]) {
      const parsed = memorySchema({ language: { output: value } }) as { language: { output: string } };
      expect(parsed.language.output).toBe(value);
    }
  });

  it('rejects invalid values and tolerates unknown keys', () => {
    expect(() => memorySchema({ language: { output: 'xx' } })).toThrow();
    expect(() => memorySchema({ language: { output: 1 } })).toThrow();
    expect(() => memorySchema({ unknownKey: true })).not.toThrow();
  });

  it('parses a real nested config tree', () => {
    const parsed = memorySchema({
      dataDir: 'C:/tmp/memory',
      language: { output: 'en' },
      extract: { minMessages: 2 },
    }) as { language: { output: string }; extract: { minMessages: number } };
    expect(parsed.language.output).toBe('en');
    expect(parsed.extract.minMessages).toBe(2);
  });
});
