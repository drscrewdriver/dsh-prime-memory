/**
 * #96: two concurrent memory_write(add) calls with the same heading used to
 * assign the same name before either hit SQLite. Both returned success, but the
 * second upsert collided with l1_records_name_uidx while both JSONL rows were
 * already appended. A deterministic embedding barrier reproduces that overlap
 * without sleeps; the lock must keep both records searchable and projected.
 */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { L1Store } from '../src/store/l1.js';
import { MemoryDb } from '../src/store/sqlite.js';
import { MdLedgerStore } from '../src/store/memory-md-ledger.js';
import { makeFileSyncHook } from '../src/store/memory-md-sync.js';
import type { EmbeddingService } from '../src/store/embedding.js';
import type { MemoryRecord } from '../src/types.js';

const DIM = 16;
const T = Date.parse('2026-12-24T00:00:00Z');
const dirs: string[] = [];
const dbs: MemoryDb[] = [];

afterAll(async () => {
  for (const db of dbs) {
    try { db.close(); } catch { /* already closed by the restart assertion */ }
  }
  for (const dir of dirs) {
    for (let i = 0; i < 6; i++) {
      try { await rm(dir, { recursive: true, force: true }); break; } catch (err) {
        if (i === 5) throw err;
        await new Promise((resolve) => setTimeout(resolve, 150 * (i + 1)));
      }
    }
  }
});

function vecFor(text: string): Float32Array {
  const v = new Float32Array(DIM);
  for (let i = 0; i < text.length; i++) v[text.charCodeAt(i) % DIM] += 1;
  return v;
}

/** Hold both batch embeddings until both appendNew calls have reached embedBatch. */
function barrierEmbeddingService(): EmbeddingService {
  let arrivals = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return {
    getDimensions: () => DIM,
    getProviderInfo: () => ({ provider: 'probe', model: 'probe', dimensions: DIM }),
    isReady: () => true,
    embed: async (text: string) => vecFor(text),
    embedBatch: async (texts: string[]) => {
      arrivals += 1;
      if (arrivals === 2) release();
      await gate;
      return texts.map(vecFor);
    },
  };
}

function rec(id: string, content: string): MemoryRecord {
  return { id, content, type: 'work_fact', priority: 60, scene_name: 'demo', timestamps: [T], createdAt: T, updatedAt: T };
}

async function until(pred: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return pred();
}

describe('#96 concurrent same-name L1 writes', () => {
  it('both concurrent add calls remain searchable, have unique names, and get separate projection files across restart', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-l1-race-'));
    dirs.push(dataDir);
    const dbPath = join(dataDir, 'race.db');
    const db = new MemoryDb(dbPath, DIM);
    db.init();
    dbs.push(db);
    const store = new L1Store(dataDir, db, barrierEmbeddingService(), 'keyword', undefined, 0, undefined, () => true);
    await store.init();
    const ledger = new MdLedgerStore(dataDir);
    await ledger.init();
    store.setFileSyncHook(makeFileSyncHook({
      getByIds: (ids) => store.getByIds([...ids]),
      exportCfg: () => ({ enabled: true, root: undefined, maxRecords: 2000, timeBudgetMs: 600_000 }),
      dataDir,
      ledger: () => ledger,
    }));

    const alpha = rec('id-alpha', '# shared\nSynthetic fixture scanalpha');
    const bravo = rec('id-bravo', '# shared\nSynthetic fixture scanbravo');
    await Promise.all([store.appendNew([alpha]), store.appendNew([bravo])]);

    const stored = store.getByIds([alpha.id, bravo.id]);
    expect(stored).toHaveLength(2);
    expect(stored.map((r) => r.name).sort()).toEqual(['shared', 'shared-2']);
    expect(new Set(stored.map((r) => r.id)).size).toBe(2);
    expect((await store.search('scanalpha', 10)).map((h) => h.id)).toContain(alpha.id);
    expect((await store.search('scanbravo', 10)).map((h) => h.id)).toContain(bravo.id);

    const recordFiles = (await readdir(join(dataDir, 'records'))).filter((f) => f.endsWith('.jsonl'));
    expect(recordFiles).toHaveLength(1);
    const jsonl = await readFile(join(dataDir, 'records', recordFiles[0]), 'utf-8');
    const rows = jsonl.trim().split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line) as MemoryRecord);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.name).sort()).toEqual(['shared', 'shared-2']);

    const alphaFile = join(dataDir, 'memories', 'work_fact', 'shared.memory.md');
    const bravoFile = join(dataDir, 'memories', 'work_fact', 'shared-2.memory.md');
    expect(await until(() => existsSync(alphaFile) && existsSync(bravoFile))).toBe(true);
    const alphaMd = await readFile(alphaFile, 'utf-8');
    const bravoMd = await readFile(bravoFile, 'utf-8');
    expect(alphaMd).toContain('scanalpha');
    expect(alphaMd).not.toContain('scanbravo');
    expect(bravoMd).toContain('scanbravo');
    expect(bravoMd).not.toContain('scanalpha');

    db.close();
    const reopenedDb = new MemoryDb(dbPath, DIM);
    reopenedDb.init();
    dbs.push(reopenedDb);
    const reopened = new L1Store(dataDir, reopenedDb, undefined, 'keyword', undefined, 0, undefined, () => true);
    await reopened.init();
    expect((await reopened.search('scanalpha', 10)).map((h) => h.id)).toContain(alpha.id);
    expect((await reopened.search('scanbravo', 10)).map((h) => h.id)).toContain(bravo.id);
    expect(reopened.getByIds([alpha.id, bravo.id]).map((r) => r.name).sort()).toEqual(['shared', 'shared-2']);
  }, 30_000);
});
