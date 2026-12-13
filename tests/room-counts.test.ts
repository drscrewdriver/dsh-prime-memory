/**
 * Room 层(标签自生长分类)单测。
 *
 * Room = `metadata.tags` 派生,1 个 slug tag = 1 个 Room;零 schema、零注册表。
 * 本套件钉死聚合口径与边界(空 metadata / 多 tag / 非法 tag / 计数降序)。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryDb } from '../src/store/sqlite.js';
import { L1Store } from '../src/store/l1.js';
import { NoopEmbeddingService } from '../src/store/embedding.js';
import { isTag, normTags } from '../src/metadata-validators.js';
import type { MemoryRecord } from '../src/types.js';

let dir: string;
async function tmp(): Promise<string> {
  if (!dir) dir = await mkdtemp(join(tmpdir(), 'dsh-room-'));
  return dir;
}
const dbs: MemoryDb[] = [];
afterAll(async () => {
  for (const db of dbs) db.close();
  if (!dir) return;
  for (let i = 0; i < 3; i++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
});

async function mkL1(): Promise<{ l1: L1Store; db: MemoryDb }> {
  const root = await tmp();
  const db = new MemoryDb(join(root, `m-${Math.random().toString(36).slice(2)}.db`), 0);
  db.init();
  dbs.push(db);
  return { l1: new L1Store(root, db, new NoopEmbeddingService()), db };
}

const now = Date.now();
const base = { priority: 60, scene_name: 's', timestamps: [now], createdAt: now, updatedAt: now };

describe('l1RoomCounts(Room 分类聚合)', () => {
  it('同 tag 多条记录 → 计数正确并按数降序', async () => {
    const { l1 } = await mkL1();
    await l1.appendNew([
      { id: 'a1', content: 'x', type: 'work_fact', ...base, metadata: { tags: ['git-commits'] } },
      { id: 'a2', content: 'x', type: 'work_fact', ...base, metadata: { tags: ['git-commits'] } },
      { id: 'a3', content: 'x', type: 'work_fact', ...base, metadata: { tags: ['wcag'] } },
    ]);
    const rooms = l1.listRooms();
    expect(rooms[0]).toEqual({ room: 'git-commits', count: 2 });
    expect(rooms.find((r) => r.room === 'wcag')).toEqual({ room: 'wcag', count: 1 });
  });

  it('一条记录多 tag → 每个 tag 各计一次', async () => {
    const { l1 } = await mkL1();
    await l1.appendNew([
      { id: 'b1', content: 'x', type: 'work_fact', ...base, metadata: { tags: ['alpha', 'beta'] } },
    ]);
    const rooms = l1.listRooms();
    expect(rooms).toHaveLength(2);
    expect(rooms.map((r) => r.room).sort()).toEqual(['alpha', 'beta']);
  });

  it('无 tags / 空 metadata 的记录不计入,且不抛异常', async () => {
    const { l1 } = await mkL1();
    await l1.appendNew([
      { id: 'c1', content: 'x', type: 'work_fact', ...base, metadata: {} },
      { id: 'c2', content: 'x', type: 'work_fact', ...base, metadata: { tags: [] } },
      { id: 'c3', content: 'x', type: 'work_fact', ...base, metadata: { hall: 'work' } },
    ]);
    expect(l1.listRooms()).toEqual([]);
    expect(l1.listRooms()).toHaveLength(0); // 缓存命中也不报错
  });

  it('空库 → 空列表(端点在"暂无 tags"时必须返回 [] 而非报错)', async () => {
    const { l1 } = await mkL1();
    expect(l1.listRooms()).toEqual([]);
  });

  it('非法 tag 在写回点已被归一,不会进库', () => {
    // normTags 是唯一写回入口:大写转小写、下划线/前导连字符被剔除
    expect(normTags(['-bad', 'x_9', 'UPPER', 'ok-tag'])).toEqual(['upper', 'ok-tag']);
    expect(isTag('-bad')).toBe(false);
    expect(isTag('x_9')).toBe(false);
    expect(isTag('ok-tag')).toBe(true);
  });

  it('缓存:invalidateRooms 后重算(新 tag 立即成为新 Room)', async () => {
    const { l1 } = await mkL1();
    await l1.appendNew([
      { id: 'd1', content: 'x', type: 'work_fact', ...base, metadata: { tags: ['one'] } },
    ]);
    expect(l1.listRooms()).toHaveLength(1);
    await l1.appendNew([
      { id: 'd2', content: 'x', type: 'work_fact', ...base, metadata: { tags: ['two'] } },
    ]);
    expect(l1.listRooms()).toHaveLength(1); // 仍在 TTL 内 → 命中缓存
    l1.invalidateRooms();
    expect(l1.listRooms()).toHaveLength(2); // 失效后重算 → 自生长生效
  });
});

/**
 * issue #64:孤儿计数的**活跃口径**。
 *
 * `untaggedL1Count()` 曾只判「无 tags」不带退场筛,而它下游的四个消费者
 * (annotate 选记录 / 待复查队列 / 孤儿 CSV 导出)全是
 * `list({untagged:true, retired:false})` —— 面板 chip 与导出按钮因此长期显示
 * 两个不同的数(live 库 2175 vs 1170)。本套件把「同一个数」钉成直接断言:
 * 计数与列表口径恒等,退场孤儿不计数。
 */
describe('untaggedL1Count(孤儿计数活跃口径)', () => {
  it('只数活跃孤儿;退场孤儿不计数,但仍在「全部」口径里', async () => {
    const { l1, db } = await mkL1();
    const rec = (id: string, metadata: Record<string, unknown>): MemoryRecord =>
      ({ id, content: 'x', type: 'work_fact', ...base, metadata } as MemoryRecord);
    db.upsertL1(rec('o-active', {}));
    db.upsertL1(rec('o-retired', { dsh_superseded: { at: new Date(now).toISOString(), reason: 'manual' } }));
    db.upsertL1(rec('g-tagged', { tags: ['alpha'] }));

    // 计数 == 下游列表口径(同一批行)
    expect(l1.untaggedL1Count()).toBe(1);
    expect(l1.list({ untagged: true, retired: false, limit: 50, offset: 0 }).total).toBe(1);
    expect(l1.list({ untagged: true, retired: false, limit: 50, offset: 0 }).items.map((r) => r.id)).toEqual([
      'o-active',
    ]);
    // 不带退场筛的旧口径仍是 2(退场孤儿仍在库里,只是不该被计数)
    expect(l1.list({ untagged: true, limit: 50, offset: 0 }).total).toBe(2);
    // 退场判定是 marker 单源:退场孤儿 1 条
    expect(db.retiredL1Count()).toBe(1);
  });
});
