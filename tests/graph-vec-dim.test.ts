/**
 * #80 图谱向量维度重建与回填验收面。
 *
 * 三组用例（见 .agents/plans/pm-dclass-5/spec.md §2.2）：
 * ① 同库 768 → 4096 重新 init：两表 DDL 的 float[N] 跟随配置维度，写入 + 检索可用；
 * ② swapProvider({dimensions:4096}) 活切换：两表重建为新维度且向量路就绪；
 * ③ backfillGraphVectors：3 节点 2 概念写入 3/2 行；embed 返回 undefined / 抛错跳过且不抛。
 *
 * vec0 相关用例用 `it.runIf(VEC0_OK)` 门控（可见的 skipped，不是静默跳过）；探针照抄
 * tests/graph-node-vec.test.ts 的 probeVec0/openVecDb。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { GraphStore } from '../src/store/graph-store.js';
import { MemoryDb } from '../src/store/sqlite.js';
import { backfillGraphVectors } from '../src/pipeline/graph.js';
import type { MemoryLogger } from '../src/types.js';

const require = createRequire(import.meta.url);

function probeVec0(): boolean {
  const db = new DatabaseSync(':memory:', { allowExtension: true });
  try {
    const sqliteVec = require('sqlite-vec') as { load(d: unknown): void };
    db.enableLoadExtension(true);
    sqliteVec.load(db);
    db.exec('CREATE VIRTUAL TABLE probe USING vec0(v float[2])');
    return true;
  } catch {
    return false;
  } finally {
    try {
      db.enableLoadExtension(false);
    } catch {
      /* ignore */
    }
    db.close();
  }
}

function openVecDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { allowExtension: true });
  try {
    const sqliteVec = require('sqlite-vec') as { load(d: unknown): void };
    db.enableLoadExtension(true);
    sqliteVec.load(db);
    db.enableLoadExtension(false);
  } catch {
    /* 无扩展 → 裸连接（由 VEC0_OK 门控） */
  }
  return db;
}

const VEC0_OK = probeVec0();

function tableSql(dbPath: string, table: string): string {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as
      | { sql?: string }
      | undefined;
    return row?.sql ?? '';
  } finally {
    db.close();
  }
}

function rawNode(db: DatabaseSync, id: string, name: string, status = 'active'): void {
  db.prepare(
    `INSERT INTO graph_nodes (node_id, name, type, aliases_json, tags_json, current_state, facts_json,
       status, confidence, source_record_ids_json, families_json, created_time, updated_time)
     VALUES (?, ?, 'concept', '[]', '[]', '', '[]', ?, 0.8, '[]', '["work"]', '', '2026-01-01T00:00:00.000Z')`,
  ).run(id, name, status);
}

function rawConcept(db: DatabaseSync, id: string, name: string, definition: string, status = 'active'): void {
  db.prepare(
    `INSERT INTO graph_concepts (concept_id, name, category, aliases_json, definition, facts_json,
       status, confidence, source_record_ids_json, families_json, created_time, updated_time)
     VALUES (?, ?, 'other', '[]', ?, '[]', ?, 0.8, '[]', '[]', '', '2026-01-01T00:00:00.000Z')`,
  ).run(id, name, definition, status);
}

function rows(db: DatabaseSync, table: 'graph_node_vec' | 'graph_concept_vec'): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return Number(row.n);
}

function fakeLogger(): MemoryLogger & { infos: string[]; warns: string[] } {
  const infos: string[] = [];
  const warns: string[] = [];
  return { infos, warns, info: (m) => infos.push(m), warn: (m) => warns.push(m), error: (m) => warns.push(m) };
}

describe('graph vector dimension rebuild on init (#80)', () => {
  it.runIf(VEC0_OK)('768 → 4096：两表 DDL 跟随新维度，写入 + 检索可用', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-gvec-'));
    const path = join(dir, 'g.db');
    try {
      const db1 = new MemoryDb(path, 768);
      db1.init();
      expect(db1.getCapabilities().vectorSearch).toBe(true);
      expect(tableSql(path, 'graph_node_vec')).toContain('float[768]');
      expect(tableSql(path, 'graph_concept_vec')).toContain('float[768]');
      db1.close();

      const db2 = new MemoryDb(path, 4096);
      db2.init();
      expect(db2.getCapabilities().vectorSearch).toBe(true);
      expect(tableSql(path, 'graph_node_vec')).toContain('float[4096]');
      expect(tableSql(path, 'graph_concept_vec')).toContain('float[4096]');
      expect(db2.graphStore.nodeVecReady).toBe(true);
      expect(db2.graphStore.conceptVecReady).toBe(true);

      const raw = new DatabaseSync(path);
      try {
        rawNode(raw, 'n1', 'Rust 语言');
        rawConcept(raw, 'c1', '内存安全', '所有权与借用检查');
      } finally {
        raw.close();
      }

      const v = new Float32Array(4096);
      v[0] = 1;
      expect(db2.graphStore.upsertNodeVectors([{ nodeId: 'n1', embedding: v }])).toBe(1);
      expect(db2.graphStore.upsertConceptVectors([{ conceptId: 'c1', embedding: v }])).toBe(1);
      expect(db2.graphStore.searchNodesByVector(v, 5).map((h) => h.node.id)).toEqual(['n1']);
      expect(db2.graphStore.searchConceptsByVector(v, 5).map((h) => h.concept.id)).toEqual(['c1']);
      db2.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('graph vector dimension rebuild on swapProvider (#80)', () => {
  it.runIf(VEC0_OK)('活切换 768 → 4096：两表 DDL 为 float[4096]，nodeVecReady && conceptVecReady', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-gvec-'));
    const path = join(dir, 'g.db');
    try {
      const db = new MemoryDb(path, 768);
      db.init();
      expect(db.getCapabilities().vectorSearch).toBe(true);
      expect(tableSql(path, 'graph_node_vec')).toContain('float[768]');
      expect(tableSql(path, 'graph_concept_vec')).toContain('float[768]');

      const swap = db.swapProvider({ provider: 'remote', model: 'm2', dimensions: 4096 });
      expect(swap.ok).toBe(true);
      expect(swap.needsReindex).toBe(true);
      expect(tableSql(path, 'graph_node_vec')).toContain('float[4096]');
      expect(tableSql(path, 'graph_concept_vec')).toContain('float[4096]');
      expect(db.graphStore.nodeVecReady).toBe(true);
      expect(db.graphStore.conceptVecReady).toBe(true);

      // 新维度向量真的能写入并检索（旧维度表做不到这一步）
      const raw = new DatabaseSync(path);
      try {
        rawNode(raw, 'n1', 'Rust 语言');
      } finally {
        raw.close();
      }
      const v = new Float32Array(4096);
      v[1] = 1;
      expect(db.graphStore.upsertNodeVectors([{ nodeId: 'n1', embedding: v }])).toBe(1);
      expect(db.graphStore.searchNodesByVector(v, 5).map((h) => h.node.id)).toEqual(['n1']);
      db.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('backfillGraphVectors (#80)', () => {
  it.runIf(VEC0_OK)('3 节点 2 概念 → 写入 3/2 行；归档条目跳过；覆盖缺口清零', async () => {
    const db = openVecDb();
    const g = new GraphStore();
    const logger = fakeLogger();
    g.init(db, logger, { dimensions: 4 });
    try {
      rawNode(db, 'n1', 'NodeA');
      rawNode(db, 'n2', 'NodeB', 'disputed');
      rawNode(db, 'n3', 'NodeC');
      rawNode(db, 'n-archived', 'OldNode', 'archived');
      rawConcept(db, 'c1', 'ConceptA', 'definition A');
      rawConcept(db, 'c2', 'ConceptB', 'definition B', 'disputed');
      rawConcept(db, 'c-archived', 'OldConcept', 'old definition', 'archived');

      const before = g.vecCoverage();
      expect(before.nodes).toEqual({ expected: 3, actual: 0, missing: 3 });
      expect(before.concepts).toEqual({ expected: 2, actual: 0, missing: 2 });

      const seen: string[] = [];
      const embed = async (text: string): Promise<Float32Array | undefined> => {
        seen.push(text);
        return new Float32Array([1, 0, 0, 0]);
      };
      const out = await backfillGraphVectors(g, embed, logger);
      expect(out).toEqual({ nodes: 3, concepts: 2 });
      expect(rows(db, 'graph_node_vec')).toBe(3);
      expect(rows(db, 'graph_concept_vec')).toBe(2);
      // 只嵌入 active/disputed 条目，归档的不进 embed
      expect(seen.some((t) => t.includes('OldNode') || t.includes('OldConcept'))).toBe(false);
      const after = g.vecCoverage();
      expect(after.nodes.missing).toBe(0);
      expect(after.concepts.missing).toBe(0);
      // 回填后的向量可被检索
      expect(g.searchNodesByVector(new Float32Array([1, 0, 0, 0]), 10).length).toBe(3);
      expect(g.searchConceptsByVector(new Float32Array([1, 0, 0, 0]), 10).length).toBe(2);
    } finally {
      db.close();
    }
  });

  it.runIf(VEC0_OK)('embed 返回 undefined 或抛错：跳过该条且不抛，其余照常写入', async () => {
    const db = openVecDb();
    const g = new GraphStore();
    const logger = fakeLogger();
    g.init(db, logger, { dimensions: 4 });
    try {
      rawNode(db, 'n1', 'Alpha');
      rawNode(db, 'n2', 'Beta');
      rawNode(db, 'n3', 'Gamma');
      rawConcept(db, 'c1', 'ConceptA', 'definition A');
      rawConcept(db, 'c2', 'ConceptB', 'definition B');

      const embed = async (text: string): Promise<Float32Array | undefined> => {
        if (text.includes('Beta')) return undefined; // 嵌入返回空 → 跳过
        if (text.includes('ConceptB')) throw new Error('boom'); // 嵌入抛错 → 跳过
        return new Float32Array([1, 0, 0, 0]);
      };
      const out = await backfillGraphVectors(g, embed, logger);
      expect(out).toEqual({ nodes: 2, concepts: 1 });
      expect(rows(db, 'graph_node_vec')).toBe(2);
      expect(rows(db, 'graph_concept_vec')).toBe(1);
      expect(logger.warns.length).toBeGreaterThanOrEqual(2);
      expect(g.vecCoverage().nodes.missing).toBe(1);
      expect(g.vecCoverage().concepts.missing).toBe(1);
    } finally {
      db.close();
    }
  });
});
