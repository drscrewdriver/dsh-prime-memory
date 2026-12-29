/**
 * issue #97 共享 owner 解析（src/store/session-mode-owner.ts）：
 * 自身显式优先；多级父链取首个显式祖先；环/断链/缺服务回落自身；支持 agent 与 session 两种 subject。
 */
import { describe, expect, it } from 'vitest';
import { parentSessionOf, resolveModeOwner } from '../src/store/session-mode-owner.js';

function lookups(entries: string[], links: Record<string, string> = {}) {
  const set = new Set(entries);
  return {
    hasEntry: (id: string) => set.has(id),
    getAgent: (id: string) => {
      const parent = links[id];
      if (parent === undefined) return undefined;
      return { id, session: { header: { id, parentSession: parent } } };
    },
  };
}

describe('parentSessionOf', () => {
  it('同时接受 agent 与 session 形状，缺失/非字符串返回 undefined', () => {
    expect(parentSessionOf({ session: { header: { parentSession: 'p1' } } })).toBe('p1');
    expect(parentSessionOf({ header: { parentSession: 'p2' } })).toBe('p2');
    expect(parentSessionOf({ session: { header: {} } })).toBeUndefined();
    expect(parentSessionOf({ header: { parentSession: 42 } })).toBeUndefined();
    expect(parentSessionOf({ header: { parentSession: '' } })).toBeUndefined();
    expect(parentSessionOf(undefined)).toBeUndefined();
  });
});

describe('resolveModeOwner', () => {
  it('自身有显式条目优先，即使父链也有显式条目', () => {
    const l = lookups(['child', 'parent']);
    expect(resolveModeOwner('child', { header: { parentSession: 'parent' } }, l)).toBe('child');
  });
  it('父链多级：跳过无显式条目的中间层，返回最近显式祖先', () => {
    const l = lookups(['grand'], { child: 'mid', mid: 'grand', grand: 'root' });
    expect(resolveModeOwner('child', { header: { parentSession: 'mid' } }, l)).toBe('grand');
  });
  it('父链都无显式条目 → 自身', () => {
    const l = lookups([], { child: 'mid', mid: 'grand' });
    expect(resolveModeOwner('child', { header: { parentSession: 'mid' } }, l)).toBe('child');
  });
  it('缺 getAgent（服务缺失）→ 断链回落自身', () => {
    expect(resolveModeOwner('child', { header: { parentSession: 'parent' } }, { hasEntry: () => false })).toBe('child');
  });
  it('链断在中间 → 回落自身', () => {
    const l = lookups(['grand'], { child: 'mid' });
    expect(resolveModeOwner('child', { header: { parentSession: 'mid' } }, l)).toBe('child');
  });
  it('自环与两节点成环都能终止并回落自身', () => {
    const self = lookups([], { a: 'a' });
    expect(resolveModeOwner('a', { header: { parentSession: 'a' } }, self)).toBe('a');
    const two = lookups([], { a: 'b', b: 'a' });
    expect(resolveModeOwner('a', { header: { parentSession: 'b' } }, two)).toBe('a');
  });
  it('根会话无 parentSession → 自身（不调用 getAgent）', () => {
    let calls = 0;
    const owner = resolveModeOwner('root', { header: {} }, { hasEntry: () => false, getAgent: () => { calls += 1; return undefined; } });
    expect(owner).toBe('root');
    expect(calls).toBe(0);
  });
});
