/**
 * 孤儿 Room 候选预标记 + 逐个复查(room-review.ts,73e5f02 地基)单测。
 *
 * 钉死:①候选解析(目录内优先/去重/截断 3/非法丢弃/id 过滤);②候选标注系统
 * prompt 含现有词表与计数;③annotate 选活跃孤儿、跳过 skipped、写 pending;
 * ④next 队列(pending 且有候选,更新时间升序)与 confirm/skip 语义;
 * ⑤confirm 后 invalidateRooms 被调用(计数口径);
 * ⑥annotate 合并词表里**注册条目的计数取自 listRooms()**(issue #27——原先写死 0,
 *   使归类器收到的规模证据与「优先挂靠现有词表」规则反向)。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MemoryDb } from '../src/store/sqlite.js';
import { L1Store } from '../src/store/l1.js';
import { NoopEmbeddingService } from '../src/store/embedding.js';
import {
  annotateOrphanCandidates,
  confirmReview,
  nextReview,
  parseRoomCandidateItems,
  pendingReviewCount,
  roomCandidateSystemPrompt,
  mergeRoomCatalog,
  skipReview,
  ROOM_CANDIDATES_KEY,
  ROOM_REVIEW_KEY,
  type OrphanAnnotateIO,
} from '../src/room-review.js';
import type { MemoryLogger, MemoryRecord } from '../src/types.js';
import type { MemoryConfig } from '../src/config.js';

let dir: string;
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

const logger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const catalog = [
  { room: 'git-commits', count: 2 },
  { room: 'gpu-vram', count: 1 },
];

async function mkL1(): Promise<{ l1: L1Store; db: MemoryDb }> {
  if (!dir) dir = await mkdtemp(join(tmpdir(), 'dsh-roomreview-'));
  const db = new MemoryDb(join(dir, `m-${Math.random().toString(36).slice(2)}.db`), 0);
  db.init();
  dbs.push(db);
  return { l1: new L1Store(dir, db, new NoopEmbeddingService()), db };
}

function seedRecord(db: MemoryDb, id: string, over: Partial<MemoryRecord> = {}): MemoryRecord {
  const now = Date.now();
  const r: MemoryRecord = {
    id,
    content: `内容 ${id}`,
    type: 'work_fact',
    priority: 60,
    scene_name: 's',
    timestamps: [now],
    createdAt: now,
    updatedAt: now,
    version: 0,
    metadata: {},
    family: 'work',
    scope: 'global',
    workspaceId: '',
    ...over,
  };
  db.upsertL1(r);
  return r;
}

const cfg = {
  extract: { enabled: true },
  llm: { maxInputChars: 40_000 },
} as unknown as MemoryConfig;

function io(l1: L1Store): OrphanAnnotateIO {
  return { l1, logger };
}

describe('parseRoomCandidateItems', () => {
  const ids = ['r1', 'r2'];

  it('目录内 slug 优先排前、去重、截断 3、非法丢弃', () => {
    const out = parseRoomCandidateItems(
      [
        { id: 'r1', rooms: ['new-idea', 'GIT-COMMITS', 'git-commits', 'bad slug!', 'gpu-vram', 'extra-1', 'extra-2'] },
      ],
      ids,
      catalog,
    );
    expect(out).toHaveLength(1);
    expect(out[0].rooms).toEqual(['git-commits', 'gpu-vram', 'new-idea']); // 目录内前移 + 截断 3
  });

  it('id 不在批内的候选丢弃', () => {
    const out = parseRoomCandidateItems([{ id: 'zz', rooms: ['git-commits'] }], ids, catalog);
    expect(out).toHaveLength(0);
  });

  it('两级 Room slug（major/minor）不被丢弃（issue #12）', () => {
    // 回归：候选清洗曾用 isTag()，而 `mpu/qos` 这类两级 slug 含 slash 必被判非法 →
    // 注册表收得下、候选却静默丢掉，confirm 也挂不上。判据须与 rooms-registry 同为 isRoomSlug。
    const out = parseRoomCandidateItems(
      [{ id: 'r1', rooms: ['mpu', 'mpu/qos', 'mpu/board'] }],
      ids,
      catalog,
    );
    expect(out[0].rooms).toEqual(['mpu', 'mpu/qos', 'mpu/board']);
  });

  it('两级 slug 仍受形状约束：三段 / 空段 / 尾斜杠都非法', () => {
    const out = parseRoomCandidateItems(
      [{ id: 'r1', rooms: ['a/b/c', '/qos', 'mpu/', 'mpu/qos'] }],
      ids,
      catalog,
    );
    expect(out[0].rooms).toEqual(['mpu/qos']);
  });

  it('系统 prompt 含现有词表与计数', () => {
    const prompt = roomCandidateSystemPrompt(catalog);
    expect(prompt).toContain('git-commits(现有 2 条)');
    expect(prompt).toContain('优先从现有 Room 词表里选');
  });
});

describe('annotateOrphanCandidates(候选预标记)', () => {
  it('选活跃孤儿写 pending;skipped 的不再选;annotator 注入生效', async () => {
    const { l1, db } = await mkL1();
    seedRecord(db, 'r1');
    seedRecord(db, 'r2');
    const seen: string[] = [];
    const r = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async (rec, _catalog) => {
        seen.push(rec.id);
        return ['git-commits'];
      },
    });
    expect(r.selected).toBe(2);
    expect(r.written).toBe(2);
    expect(seen.sort()).toEqual(['r1', 'r2']);
    const meta1 = (db.getL1ByIds(['r1'])[0].metadata ?? {}) as Record<string, unknown>;
    expect(meta1[ROOM_CANDIDATES_KEY]).toEqual(['git-commits']);
    expect(meta1[ROOM_REVIEW_KEY]).toBe('pending');
    // r2 标 skipped 后重跑:r2 不再选中;**r1 已 pending 也不再重标**(issue #64 ——
    // 旧实现只跳过 skipped,已产候选的记录每轮被重新标注一次并再次写回,队列永不收敛)
    skipReview(l1, 'r2');
    const r2 = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async (_rec, _cat) => ['gpu-vram'],
    });
    expect(r2.selected).toBe(0);
    expect(r2.written).toBe(0);
  });

  it('零孤儿零动作', async () => {
    const { l1 } = await mkL1();
    const r = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async () => [],
    });
    expect(r).toEqual({ selected: 0, candidates: 0, written: 0, noCandidate: 0 });
  });

  // issue #27：以下两例钉的是**合并词表的计数来源**。上方两个用例都注入自己的
  // annotator 且忽略 catalog，而 io() 默认不带 registry——所以 count 路径此前零覆盖，
  // 写死 0 能活过 5 个版本正是这个原因。
  it('注册表条目从 listRooms() 回查真计数，而不是恒为 0', async () => {
    const { l1, db } = await mkL1();
    // r_tagged 挂在 dsh-model 上提供真计数；r_orphan 是待标注的孤儿
    seedRecord(db, 'r_tagged', { metadata: { tags: ['dsh-model'] } } as Partial<MemoryRecord>);
    seedRecord(db, 'r_orphan');
    let captured: ReadonlyArray<{ room: string; count: number }> = [];
    await annotateOrphanCandidates({} as never, cfg, {
      l1,
      logger,
      registry: { listActive: () => [{ slug: 'dsh-model', label: 'DSH 模型接入' }] },
    }, 40, {
      annotator: async (_rec, cat) => {
        captured = cat;
        return ['dsh-model'];
      },
    });
    // 修复前这里是 0
    expect(captured.find((r) => r.room === 'dsh-model')?.count).toBe(1);
  });

  it('注册了但确实零绑定的 Room 仍显示 0（保留原语义）', async () => {
    const { l1, db } = await mkL1();
    seedRecord(db, 'r1');
    let captured: ReadonlyArray<{ room: string; count: number }> = [];
    await annotateOrphanCandidates({} as never, cfg, {
      l1,
      logger,
      registry: { listActive: () => [{ slug: 'fresh-room' }] },
    }, 40, {
      annotator: async (_rec, cat) => {
        captured = cat;
        return [];
      },
    });
    expect(captured.find((r) => r.room === 'fresh-room')?.count).toBe(0);
  });

  it('mergeRoomCatalog 是单点取数口径（重复 slug 以末次写入为准）', () => {
    const m = mergeRoomCatalog([
      { room: 'a', count: 3 },
      { room: 'b', count: 1 },
    ]);
    expect(m.get('a')).toBe(3);
    expect(m.get('nope') ?? 0).toBe(0);
  });
});

/**
 * issue #64:标注器收敛(点 3/4)。
 *
 * 修复前 `if (!rooms || rooms.length === 0) continue;` 把「模型判无法归类(`[]`)」与
 * 「调用失败(`null`)」混为一谈:两者都不落标记 → 下轮原样重试,live 库 1152 条
 * `roomReview` 为 null 的活跃孤儿正是这个形态。同时记账写走 `patchMetadata` 连带把
 * `updated_time` 刷成 now,把旧记忆「刷新鲜」。
 *
 * 本组钉死:①`[]` → `no-candidate` 且不写候选、下轮不再选中;②`null` → 零标记、下轮仍选中;
 * ③`retryNoCandidate:true` 重新纳入;④记账写不动 `updatedAt`。
 */
describe('annotateOrphanCandidates(收敛与记账写)', () => {
  it('[] → roomReview=no-candidate、不写候选、updatedAt 不变、下轮不再选中', async () => {
    const { l1, db } = await mkL1();
    seedRecord(db, 'n1', { updatedAt: 100, createdAt: 100 });
    const r = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async () => [],
    });
    expect(r.selected).toBe(1);
    expect(r.candidates).toBe(0);
    expect(r.noCandidate).toBe(1);
    const after = db.getL1ByIds(['n1'])[0];
    const meta = (after.metadata ?? {}) as Record<string, unknown>;
    expect(meta[ROOM_REVIEW_KEY]).toBe('no-candidate');
    expect(meta[ROOM_CANDIDATES_KEY]).toBeUndefined();
    // 纯记账写不得刷新 updated_time(它是 aging/排序/快照哈希/巡检游标的输入)
    expect(after.updatedAt).toBe(100);
    // 下轮:no-candidate 默认不入选(否则「判无法归类」等于每轮都重问一次)
    let called = 0;
    const r2 = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async () => {
        called++;
        return ['git-commits'];
      },
    });
    expect(called).toBe(0);
    expect(r2.selected).toBe(0);
  });

  it('null(调用失败)→ 零标记、下轮仍选中重试', async () => {
    const { l1, db } = await mkL1();
    seedRecord(db, 'n2', { updatedAt: 100, createdAt: 100 });
    const r = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async () => null,
    });
    expect(r.selected).toBe(1);
    expect(r.written).toBe(0);
    expect(r.noCandidate).toBe(0);
    const after = db.getL1ByIds(['n2'])[0];
    const meta = (after.metadata ?? {}) as Record<string, unknown>;
    // 失败是瞬时的:不落任何标记,否则一条「只是这次没答上」的记录被永久放弃
    expect(meta[ROOM_REVIEW_KEY]).toBeUndefined();
    expect(meta[ROOM_CANDIDATES_KEY]).toBeUndefined();
    expect(after.updatedAt).toBe(100);
    // 下轮仍被选中(重试)
    const r2 = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async () => ['git-commits'],
    });
    expect(r2.selected).toBe(1);
    expect(r2.written).toBe(1);
  });

  it('retryNoCandidate:true 把 no-candidate 重新纳入(词表会长大,不能永久钉死)', async () => {
    const { l1, db } = await mkL1();
    seedRecord(db, 'n3', { updatedAt: 100, createdAt: 100 });
    await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async () => [],
    });
    expect(((db.getL1ByIds(['n3'])[0].metadata ?? {}) as Record<string, unknown>)[ROOM_REVIEW_KEY]).toBe(
      'no-candidate',
    );
    const r = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      retryNoCandidate: true,
      annotator: async () => ['git-commits'],
    });
    expect(r.selected).toBe(1);
    expect(r.written).toBe(1);
    expect(((db.getL1ByIds(['n3'])[0].metadata ?? {}) as Record<string, unknown>)[ROOM_REVIEW_KEY]).toBe('pending');
  });

  it('写 pending 同样不刷 updatedAt', async () => {
    const { l1, db } = await mkL1();
    seedRecord(db, 'p1', { updatedAt: 500, createdAt: 500 });
    const r = await annotateOrphanCandidates({} as never, cfg, io(l1), 40, {
      annotator: async () => ['git-commits'],
    });
    expect(r.written).toBe(1);
    const after = db.getL1ByIds(['p1'])[0];
    expect(after.updatedAt).toBe(500);
    expect(((after.metadata ?? {}) as Record<string, unknown>)[ROOM_REVIEW_KEY]).toBe('pending');
  });
});

describe('nextReview / confirmReview / skipReview', () => {
  it('pending 队列升序取最旧;confirm 写 tags 清候选标 confirmed 并失效计数', async () => {
    const { l1, db } = await mkL1();
    const a = seedRecord(db, 'a', { updatedAt: 100 });
    const b = seedRecord(db, 'b', { updatedAt: 200 });
    const meta = (r: MemoryRecord): Record<string, unknown> => {
      const m = { ...(r.metadata ?? {}) } as Record<string, unknown>;
      m[ROOM_CANDIDATES_KEY] = ['git-commits'];
      m[ROOM_REVIEW_KEY] = 'pending';
      return m;
    };
    db.upsertL1({ ...a, metadata: meta(a) });
    db.upsertL1({ ...b, metadata: meta(b) });
    const invalidate = vi.spyOn(l1, 'invalidateRooms');

    const first = nextReview(l1);
    expect(first?.id).toBe('a'); // 升序:最旧优先
    expect(first?.remaining).toBe(2);
    expect(first?.candidates).toEqual(['git-commits']);

    const done = confirmReview(l1, 'a', ['Git-Commits', 'new-topic']);
    expect(done?.tags).toEqual(['git-commits', 'new-topic']);
    const after = db.getL1ByIds(['a'])[0];
    expect((after.metadata ?? {}).tags).toEqual(['git-commits', 'new-topic']);
    expect((after.metadata ?? {})[ROOM_CANDIDATES_KEY]).toBeUndefined();
    expect((after.metadata ?? {})[ROOM_REVIEW_KEY]).toBe('confirmed');
    expect(invalidate).toHaveBeenCalled();
    expect(nextReview(l1)?.id).toBe('b');
    expect(pendingReviewCount(l1)).toBe(1);
  });

  it('confirm 防重复(已 confirmed 返回 null);rooms 全非法返回 null;skip 生效', async () => {
    const { l1, db } = await mkL1();
    const r = seedRecord(db, 'r1');
    const meta = { ...(r.metadata ?? {}) } as Record<string, unknown>;
    meta[ROOM_CANDIDATES_KEY] = ['git-commits'];
    meta[ROOM_REVIEW_KEY] = 'pending';
    db.upsertL1({ ...r, metadata: meta });
    expect(confirmReview(l1, 'r1', ['###'])).toBeNull(); // 全非法
    expect(confirmReview(l1, 'r1', ['gpu-vram'])).not.toBeNull();
    expect(confirmReview(l1, 'r1', ['again'])).toBeNull(); // 已确认防重
    expect(skipReview(l1, 'r1')).toBe(false); // confirmed 不受 skip 影响(记录存在,id 命中仍 true)
    seedRecord(db, 'r2');
    expect(skipReview(l1, 'r2')).toBe(true);
    expect(nextReview(l1)).toBeNull(); // r2 无 pending 候选,不进队列
  });

  it('confirm 接受两级 slug（major/minor）（issue #12）', async () => {
    // 回归：此路径曾用 isTag()，`mpu/qos` 被判非法 → confirm 返回 null，
    // 工具层再把它包装成"id 不存在、已被确认过、或 rooms 全部非法"，指向完全错误的方向。
    const { l1, db } = await mkL1();
    seedRecord(db, 'r1');
    const done = confirmReview(l1, 'r1', ['mpu', 'mpu/qos']);
    expect(done?.tags).toEqual(['mpu', 'mpu/qos']);
    const after = db.getL1ByIds(['r1'])[0];
    expect((after.metadata ?? {}).tags).toEqual(['mpu', 'mpu/qos']);
  });
});
