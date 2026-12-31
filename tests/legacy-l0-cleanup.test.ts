/**
 * 旧冻结 L0 清理：统计预演、单事务清空三表 + VACUUM、L1 不受影响。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryDb } from '../src/store/sqlite.js';
import type { MemoryRecord } from '../src/types.js';

const T = 1_700_000_000_000;

function l1Record(id: string, content: string): MemoryRecord {
  return {
    id,
    content,
    type: 'episodic',
    priority: 50,
    scene_name: '日常',
    timestamps: [T],
    createdAt: T,
    updatedAt: T,
    version: 0,
    metadata: {},
    sessionId: 'default',
    family: 'chat',
  } as MemoryRecord;
}

describe('MemoryDb legacy L0 retire', () => {
  it('stats 预演只读；retire 清空三表并 VACUUM，L1 记录与检索不变', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-legacy-l0-'));
    const db = new MemoryDb(join(dir, 'memory.db'), 0);
    db.init();
    try {
      db.upsertL1(l1Record('l1_keep', '保留的记忆 alpha'));
      const big = 'L0 相当长的旧冻结正文 '.repeat(400);
      db.upsertL0Batch(Array.from({ length: 60 }, (_, i) => ({
        sessionId: 's1',
        recordedAt: new Date(T + i).toISOString(),
        id: `old_${i}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `${big}${i}`,
        timestamp: T + i,
      })));
      const before = db.legacyL0Stats();
      expect(before.conversations).toBe(60);
      expect(before.fts).toBe(60);
      expect(before.estimatedBytes).toBeGreaterThan(10_000);
      expect(before.dbBytes).toBeGreaterThan(0);
      // 预演不改任何东西
      expect(db.legacyL0Stats()).toEqual(before);
      expect(db.retireLegacyL0().retired).toBe(true);
      const after = db.legacyL0Stats();
      expect(after.conversations).toBe(0);
      expect(after.fts).toBe(0);
      expect(after.vec).toBe(0);
      expect(after.dbBytes).toBeLessThan(before.dbBytes);
      expect(db.getAllL1().map((r) => r.id)).toEqual(['l1_keep']);
      expect(db.searchL1Fts('alpha', 5).map((h) => h.id)).toContain('l1_keep');
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('保留旧 ID / 结果幂等：重复 retire 不抛', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-legacy-l0-empty-'));
    const db = new MemoryDb(join(dir, 'memory.db'), 0);
    db.init();
    try {
      expect(db.legacyL0Stats().conversations).toBe(0);
      expect(db.retireLegacyL0().retired).toBe(true);
      expect(db.retireLegacyL0().retired).toBe(true);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
