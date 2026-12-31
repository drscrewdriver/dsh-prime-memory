/**
 * 事实源抽象测试：LocalL0FactSource（旧冻结 L0）+ OfficialFactSource（0.4 默认）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalL0FactSource, OfficialFactSource, groupL0Sessions, type OfficialFactClient } from '../src/pipeline/fact-source.js';
import { MemoryDb } from '../src/store/sqlite.js';
import { planPreserve } from '../src/pipeline/rebuild-preserve.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';

const T = 1_700_000_000_000;
const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

async function withDb<T>(fn: (db: MemoryDb) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-fact-source-'));
  const db = new MemoryDb(join(dir, 'memory.db'), 0);
  db.init();
  try {
    return await fn(db);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

describe('LocalL0FactSource：同步门 + 只读 id + 按会话流', () => {
  it('estimate() 同步且 known=true；coverage 报出 L0 水位', async () => {
    await withDb(async (db) => {
      db.upsertL0Batch([{ sessionId: 's1', recordedAt: new Date(T).toISOString(), id: 'm1', role: 'user', content: '你好', timestamp: T }]);
      const p = new LocalL0FactSource(db, logger);
      const est = p.estimate();
      expect(est.known).toBe(true);
      expect(est.sessions).toBe(1);
      expect(est.messages).toBe(1);
      expect(p.coverage().untilIso).toBe(new Date(T).toISOString());
      await expect(p.prepare()).resolves.toMatchObject({ sessions: 1, known: true });
    });
  });

  it('snapshotIds() 只取 id 集（判 post-watermark 用）', async () => {
    await withDb(async (db) => {
      db.upsertL0Batch([
        { sessionId: 's1', recordedAt: new Date(T).toISOString(), id: 'm1', role: 'user', content: 'a', timestamp: T },
        { sessionId: 's1', recordedAt: new Date(T + 1).toISOString(), id: 'm2', role: 'assistant', content: 'b', timestamp: T + 1 },
      ]);
      expect([...await new LocalL0FactSource(db, logger).snapshotIds()].sort()).toEqual(['m1', 'm2']);
    });
  });

  it('chunks() 按首条消息时间升序产会话块，且丢弃非法行', async () => {
    await withDb(async (db) => {
      db.upsertL0Batch([
        { sessionId: 's_early', recordedAt: new Date(T).toISOString(), id: 'e1', role: 'user', content: '早', timestamp: T },
        { sessionId: 's_late', recordedAt: new Date(T + 100).toISOString(), id: 'l1', role: 'user', content: '晚', timestamp: T + 100 },
        { sessionId: 's_early', recordedAt: new Date(T + 200).toISOString(), id: 'e2', role: 'assistant', content: '  ', timestamp: T + 200 },
      ]);
      const chunks = await collect(new LocalL0FactSource(db, logger).chunks());
      expect(chunks.map((c) => c.sessionId)).toEqual(['s_early', 's_late']);
      expect(chunks[0]!.messages.map((m) => m.id)).toEqual(['e1']);
    });
  });

  it('groupL0Sessions 与流式 chunks 给出同一分组', async () => {
    await withDb(async (db) => {
      db.upsertL0Batch([
        { sessionId: 'a', recordedAt: new Date(T).toISOString(), id: 'a1', role: 'user', content: 'x', timestamp: T },
        { sessionId: 'b', recordedAt: new Date(T + 50).toISOString(), id: 'b1', role: 'assistant', content: 'y', timestamp: T + 50 },
      ]);
      const p = new LocalL0FactSource(db, logger);
      const viaChunks = await collect(p.chunks());
      const viaSnapshot = groupL0Sessions(await collect(p.snapshot()));
      expect(viaChunks.map((c) => [c.sessionId, c.messages.map((m) => m.id)]))
        .toEqual(viaSnapshot.map((c) => [c.sessionId, c.messages.map((m) => m.id)]));
    });
  });
});

function officialClient(createdAt: Record<string, number> = { early: 100, late: 200 }): OfficialFactClient & { calls: string[] } {
  const calls: string[] = [];
  const snapshots: Record<string, unknown> = {
    early: {
      session: { id: 'early' },
      events: [
        { type: 'step/start', seq: 0, time: 10, data: { turn: 1, step: 0 } },
        { type: 'user/message', seq: 1, time: 10, data: { content: '早问 sk-proj-ABCDEFGHIJKLMNOP1234' } },
        { type: 'tool/call', seq: 2, time: 11, data: { message: { content: [{ type: 'text', text: '工具噪声' }] } } },
        { type: 'assistant/message', seq: 3, time: 12, data: { message: { content: [{ type: 'text', text: '早答' }] } } },
      ],
    },
    late: {
      session: { id: 'late' },
      events: [
        { type: 'step/start', seq: 0, time: 200, data: { turn: 1, step: 0 } },
        { type: 'user/message', seq: 1, time: 200, data: { content: '晚问' } },
      ],
    },
  };
  return {
    calls,
    listSessions: async () => [
      { header: { id: 'late', createdAt: createdAt.late } },
      { header: { id: 'early', createdAt: createdAt.early } },
    ],
    readSession: async (sessionId: string) => {
      calls.push(sessionId);
      return snapshots[sessionId];
    },
  };
}

describe('OfficialFactSource：0.4 默认事实源', () => {
  it('estimate() known=false；prepare() 枚举并缓存会话，chunks 按 createdAt 升序且只留 user/assistant', async () => {
    const client = officialClient();
    const p = new OfficialFactSource(client, logger);
    expect(p.estimate().known).toBe(false);
    const est = await p.prepare();
    expect(est).toMatchObject({ sessions: 2, known: true });
    const chunks = await collect(p.chunks());
    expect(chunks.map((c) => c.sessionId)).toEqual(['early', 'late']);
    expect(chunks[0]!.messages.map((m) => m.id)).toEqual(['session:early:1', 'session:early:3']);
    expect(client.calls.filter((c) => c === 'early')).toHaveLength(1);
  });

  it('消息文本出口脱敏 + 消息 ID session:<sid>:<seq>', async () => {
    const client = officialClient();
    const snap = await collect(new OfficialFactSource(client, logger).snapshot());
    const first = snap.find((m) => m.sessionId === 'early')!;
    expect(first.id).toBe('session:early:1');
    expect(first.content).toContain('[REDACTED:API_KEY]');
    expect(first.content).not.toContain('sk-proj-ABCDEFGHIJKLMNOP1234');
  });

  it('snapshotIds() 含同域消息 ID；旧域来源不在集合内 → planPreserve 保守保留', async () => {
    const ids = await new OfficialFactSource(officialClient(), logger).snapshotIds();
    expect([...ids].sort()).toEqual(['session:early:1', 'session:early:3', 'session:late:1']);
    const rec = (id: string, source: string): MemoryRecord => ({
      id, content: 'x', type: 'fact', priority: 50, scene_name: '', sessionId: 's', version: 1,
      createdAt: T, updatedAt: T, source_message_ids: [source],
    } as unknown as MemoryRecord);
    const plan = planPreserve([rec('r1', 'session:early:1'), rec('r2', 'legacy-old-id')], [rec('r1', 'session:early:1'), rec('r2', 'legacy-old-id')], { snapshotIds: ids });
    expect(plan.rederivable).toBe(1);
    expect(plan.preserved.map((p) => p.record.id)).toEqual(['r2']);
  });

  it('官方 listSessions/readSession 缺席 → prepare/chunks 抛错，不静默空', async () => {
    const p = new OfficialFactSource({}, logger);
    await expect(p.prepare()).rejects.toThrow(/listSessions/);
    await expect(collect(p.chunks())).rejects.toThrow(/listSessions/);
  });
});
