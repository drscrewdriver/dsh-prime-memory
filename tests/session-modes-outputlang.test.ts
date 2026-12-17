import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SessionModeStore } from '../src/store/session-modes.js';

let dir: string;
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('SessionModeStore.outputLang', () => {
  it('round-trips setOutputLang through disk and preserves existing fields', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-modes-lang-'));
    const a = new SessionModeStore(dir, 'auto');
    await a.init();
    expect(a.outputLangOf('s1')).toBeUndefined();
    a.set('s1', 'work');
    a.setRecall('s1', false);
    a.setOutputLang('s1', 'en');
    await a.flush();
    expect(a.outputLangOf('s1')).toBe('en');

    const b = new SessionModeStore(dir, 'auto');
    await b.init();
    expect(b.outputLangOf('s1')).toBe('en');
    expect(b.get('s1')).toBe('work');
    expect(b.getRecall('s1')).toBe(false);

    b.set('s1', 'chat');
    b.setRecall('s1', true);
    b.setExcluded('s1', true);
    await b.flush();
    expect(b.outputLangOf('s1')).toBe('en');
  });

  it('does not write invalid values and does not clobber mode/hall', async () => {
    const s = new SessionModeStore(dir, 'auto');
    await s.init();
    s.set('s2', 'work');
    s.setWing('s2', ['work']);
    s.setOutputLang('s2', 'xx' as never);
    expect(s.outputLangOf('s2')).toBeUndefined();
    s.setOutputLang('s2', 'ja');
    await s.flush();
    expect(s.outputLangOf('s2')).toBe('ja');
    expect(s.get('s2')).toBe('work');
    expect(s.getWing('s2')).toBe('work');
  });
});
