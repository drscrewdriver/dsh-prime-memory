/**
 * `l1_records_name_uidx` 的批内撞名回归（两条都曾静默丢记录）。
 *
 * 背景：`assignMissingNames` 判“这个名字是不是别人的”只问库（`findRecordIdByName`）。
 * 同一批还没进库的记录**互相看不见**，于是两条同名新记录都觉得自己是合法持有者，
 * 一起带着同一个 `name` 去写库 → 撞部分唯一索引 → `upsertL1Batch` 整批回滚 →
 * 回退逐条写入只落第一条，其余记录留在 JSONL 事实源里却永远进不了检索库。
 *
 * 钉住两件事：
 *   1. `appendNew` 的批内同名会被就地消歧（最小 id 保留裸名，其余拿后缀）；
 *   2. `importLegacy` 同样先起名再 upsert，旧 `l1/records.jsonl` 里的同名行一条不丢，
 *      且导入成功后文件照常改名 `.imported`。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { L1Store } from '../src/store/l1.js';
import { MemoryDb } from '../src/store/sqlite.js';
import type { EmbeddingService } from '../src/store/embedding.js';
import type { MemoryRecord } from '../src/types.js';

const DIM = 16;
const dirs: string[] = [];
const dbs: MemoryDb[] = [];
afterAll(async () => {
  for (const db of dbs) db.close();
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

function vecFor(text: string): Float32Array {
  const v = new Float32Array(DIM);
  for (let i = 0; i < text.length; i++) v[text.charCodeAt(i) % DIM] += 1;
  return v;
}
function fakeEmbed(): EmbeddingService {
  return {
    getDimensions: () => DIM,
    getProviderInfo: () => ({ provider: 'probe', model: 'probe', dimensions: DIM }),
    isReady: () => true,
    embed: async (t: string) => vecFor(t),
    embedBatch: async (ts: string[]) => ts.map(vecFor),
  };
}
function rec(id: string, content: string, extra: Partial<MemoryRecord> = {}): MemoryRecord {
  const t = Date.now();
  return { id, content, type: 'work_fact', priority: 60, scene_name: 's', timestamps: [t], createdAt: t, updatedAt: t, ...extra };
}

async function makeStore(prefix: string) {
  const dataDir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dataDir);
  const db = new MemoryDb(join(dataDir, 'n.db'), DIM);
  db.init();
  dbs.push(db);
  const store = new L1Store(dataDir, db, fakeEmbed(), 'hybrid', undefined, 0, undefined, () => true);
  await store.init();
  return { dataDir, db, store };
}

describe('name 批内撞名', () => {
  it('一批 4 条同名新记录全部入库，名字被就地消歧', async () => {
    const { store } = await makeStore('dsh-l1batch-');
    const batch = [
      rec('b1', '同一段正文洗出同一个 name 的第一条', { name: 'dup-title' }),
      rec('b2', '同一段正文洗出同一个 name 的第二条', { name: 'dup-title' }),
      rec('b3', '同一段正文洗出同一个 name 的第三条', { name: 'dup-title' }),
      rec('b4', '同一段正文洗出同一个 name 的第四条', { name: 'dup-title' }),
    ];
    await store.appendNew(batch);

    const all = store.all();
    expect(all).toHaveLength(4);
    expect(new Set(all.map((r) => r.id)).size).toBe(4);
    // 部分唯一索引要求非空 name 互不相同：消歧后仍必须唯一。
    const names = all.map((r) => (r.name ?? '').trim());
    expect(names.every((n) => n.length > 0)).toBe(true);
    expect(new Set(names).size).toBe(4);
    // 基底不该被丢掉：后缀只是消歧，不是改名换姓。
    expect(names.every((n) => n.startsWith('dup-title'))).toBe(true);
  });

  it('批内同名与库里已有同名叠加时也全部入库', async () => {
    const { store } = await makeStore('dsh-l1batch2-');
    await store.appendNew([rec('c1', '先入库的那条', { name: 'shared' })]);
    await store.appendNew([
      rec('c2', '后一批的第一条', { name: 'shared' }),
      rec('c3', '后一批的第二条', { name: 'shared' }),
    ]);
    const all = store.all();
    expect(all).toHaveLength(3);
    const names = all.map((r) => (r.name ?? '').trim());
    expect(new Set(names).size).toBe(3);
    // 库里已有持有者保留裸名，不被后到的记录抢走。
    expect(all.find((r) => r.id === 'c1')!.name).toBe('shared');
  });
});

describe('importLegacy 起名', () => {
  it('旧 l1/records.jsonl 里的同名行一条不丢，文件照常改名 .imported', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-l1legacy-'));
    dirs.push(dataDir);
    const legacyDir = join(dataDir, 'l1');
    await mkdir(legacyDir, { recursive: true });
    const legacyFile = join(legacyDir, 'records.jsonl');
    // 旧文件没有 name 唯一性约束：三行同一个 name 完全可能（也是丢记录的入口）。
    const rows = [
      rec('l1', '旧文件第一条', { name: 'legacy-dup' }),
      rec('l2', '旧文件第二条', { name: 'legacy-dup' }),
      rec('l3', '旧文件第三条', { name: 'legacy-dup' }),
    ];
    await writeFile(legacyFile, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');

    const db = new MemoryDb(join(dataDir, 'n.db'), DIM);
    db.init();
    dbs.push(db);
    const store = new L1Store(dataDir, db, fakeEmbed(), 'hybrid', undefined, 0, undefined, () => true);
    await store.init();

    const all = store.all();
    expect(all).toHaveLength(3);
    const names = all.map((r) => (r.name ?? '').trim());
    expect(new Set(names).size).toBe(3);
    // 导入完成后才改名：失败就保留原文件下次重试，所以这里必须已经改名。
    expect(existsSync(legacyFile)).toBe(false);
    expect(existsSync(`${legacyFile}.imported`)).toBe(true);
    expect((await readFile(`${legacyFile}.imported`, 'utf8')).length).toBeGreaterThan(0);
  });
});