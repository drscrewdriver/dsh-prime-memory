/**
 * 会话持久排除（excluded）闸门单测。
 *
 * 覆盖三件容易回归的事：
 * 1. 写穿/读回/序列化——`false` 必须归一成"无键"，别在文件里留垃圾；
 * 2. 与档位正交——切档/改注入/改锁域都不得把排除标记冲掉；
 * 3. 旧文件兼容——v1（无 excluded）与 version bump 后都必须能读。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionModeStore } from '../src/store/session-modes.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pm-excluded-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fileOf = (d: string) => join(d, 'session-modes.json');

describe('SessionModeStore.excluded', () => {
  it('默认不排除，setExcluded(true) 后写穿并可被新实例读回', async () => {
    const a = new SessionModeStore(dir, 'auto');
    await a.init();
    expect(a.isExcluded('s1')).toBe(false);

    a.setExcluded('s1', true);
    await a.flush();
    expect(a.isExcluded('s1')).toBe(true);
    expect(a.excludedSessions()).toEqual(['s1']);

    const b = new SessionModeStore(dir, 'auto');
    await b.init();
    expect(b.isExcluded('s1')).toBe(true);
  });

  it('setExcluded(false) 归一成无键，不写 excluded:false 垃圾', async () => {
    const s = new SessionModeStore(dir, 'auto');
    await s.init();
    s.setExcluded('s1', true);
    await s.flush();
    s.setExcluded('s1', false);
    await s.flush();

    expect(s.isExcluded('s1')).toBe(false);
    const raw = JSON.parse(readFileSync(fileOf(dir), 'utf8')) as {
      sessions: Record<string, Record<string, unknown>>;
    };
    expect(raw.sessions['s1'] && 'excluded' in raw.sessions['s1']).toBe(false);
  });

  it('setExcluded(undefined) 不动排除态', async () => {
    const s = new SessionModeStore(dir, 'auto');
    await s.init();
    s.setExcluded('s1', true);
    await s.flush();
    s.setExcluded('s1', undefined);
    await s.flush();
    expect(s.isExcluded('s1')).toBe(true);
  });

  it('与档位/注入/锁域正交：切档与改覆盖不冲掉排除', async () => {
    const s = new SessionModeStore(dir, 'auto');
    await s.init();
    s.setExcluded('s1', true);
    await s.flush();

    s.set('s1', 'work');
    s.setRecall('s1', false);
    s.setWing('s1', ['tech']);
    await s.flush();

    expect(s.isExcluded('s1')).toBe(true);
    expect(s.get('s1')).toBe('work');
    expect(s.getRecall('s1')).toBe(false);
  });

  it('旧 v1 文件（无 excluded 键）照常读取且视为不排除', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      fileOf(dir),
      JSON.stringify({ version: 1, sessions: { old: { mode: 'chat', updatedAt: Date.now() } } }),
      'utf8',
    );
    const s = new SessionModeStore(dir, 'auto');
    await s.init();
    expect(s.get('old')).toBe('chat');
    expect(s.isExcluded('old')).toBe(false);
  });

  it('损坏的 excluded 值（非布尔）按不排除处理', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      fileOf(dir),
      JSON.stringify({ version: 2, sessions: { bad: { mode: 'auto', excluded: 'yes', updatedAt: Date.now() } } }),
      'utf8',
    );
    const s = new SessionModeStore(dir, 'auto');
    await s.init();
    expect(s.isExcluded('bad')).toBe(false);
  });
});
