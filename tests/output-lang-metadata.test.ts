import { describe, expect, it } from 'vitest';
import {
  OUTPUT_LANG_METADATA_KEY,
  normalizeOutputLang,
} from '../src/metadata-validators.js';

describe('output language metadata stamp', () => {
  it('uses the reserved key and normalizes only exact valid values', () => {
    expect(OUTPUT_LANG_METADATA_KEY).toBe('dsh_output_lang');
    expect(normalizeOutputLang('en')).toBe('en');
    expect(normalizeOutputLang('zh')).toBe('zh');
    expect(normalizeOutputLang('EN')).toBeUndefined();
    expect(normalizeOutputLang('xx')).toBeUndefined();
    expect(normalizeOutputLang(1)).toBeUndefined();
    expect(normalizeOutputLang(undefined)).toBeUndefined();
  });
});
