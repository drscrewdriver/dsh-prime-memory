/**
 * issue #52 task_8 验证:存量迁移安全(checklist「Must Pass — 迁移安全」5 项)。
 *
 * 两层夹具:
 * - **stub 存储面**:钉住管道编排(dry-run 零写调用、映射表形状、预算护栏);
 * - **真 SQLite**:钉住落库语义(metadata 留痕、FTS 同列跟改、事务回滚、幂等重跑)。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildIdentityMapping,
  migrateWorkspaceIdentity,
  type IdentityMigrateStoreFace,
} from '../src/pipeline/workspace-identity-migrate.js';
import { MemoryDb } from '../src/store/sqlite.js';
import { L1Store } from '../src/store/l1.js';
import { normalizeWorkspacePath } from '../src/workspace.js';
import type { MemoryRecord } from '../src/types.js';

let root: string;

function makeMainRepo(name: string): string {
  const d = path.join(root, name);
  mkdirSync(path.join(d, '.git'), { recursive: true });
  return d;
}

function makeWorktree(mainDir: string, wtName: string): string {
  const gitdir = path.join(mainDir, '.git', 'worktrees', wtName);
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
  const wtDir = path.join(mainDir, wtName);
  mkdirSync(wtDir, { recursive: true });
  writeFileSync(path.join(wtDir, '.git'), `gitdir: ../.git/worktrees/${wtName}\n`);
  return wtDir;
}

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'dsh-wsid-mig-'));
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

// ── stub 面:管道编排 ──

function stubFace(rows: Record<string, string[]>, extra = {}): IdentityMigrateStoreFace & { writes: number[][] } {
  const writes: number[][] = [];
  return {
    writes,
    countL1ByWorkspace: () => Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length])),
    listL1IdsByWorkspace: (ws, limit) => (rows[ws] ?? []).slice(0, limit),
    migrateL1WorkspaceIds: (items) => {
      writes.push(items.map((i) => i.id.length));
      return items.length;
    },
    getUserVersion: () => 7,
    listDistinctWorkspaceIds: () => Object.keys(rows),
    ...extra,
  };
}

describe('迁移安全(stub 面)', () => {
  it('默认 dry-run:零写调用、migrated=0、映射表条数可核对', async () => {
    const main = makeMainRepo('m-main');
    const wt = makeWorktree(main, 'feat');
    const legacy = normalizeWorkspacePath(wt) as string;
    const target = normalizeWorkspacePath(main) as string;
    const face = stubFace({ [legacy]: ['a', 'b', 'c'] });
    const report = await migrateWorkspaceIdentity({ l1: face, dbPath: 'x/memory.db' });
    expect(report.dryRun).toBe(true);
    expect(face.writes.length).toBe(0); // 未写库(库 mtime/hash 不变的编排面证据)
    expect(report.migrated).toBe(0);
    expect(report.mappings).toEqual([{ from: legacy, to: target, count: 3 }]);
    expect(report.toMigrate).toBe(3);
    expect(report.userVersion).toBe(7);
  });

  it('apply=true 才写;旧值作为 migratedFrom 随行', async () => {
    const main = makeMainRepo('m-apply');
    const wt = makeWorktree(main, 'fix');
    const legacy = normalizeWorkspacePath(wt) as string;
    const face = stubFace({ [legacy]: ['x1', 'x2'] });
    const report = await migrateWorkspaceIdentity({ l1: face, apply: true });
    expect(report.dryRun).toBe(false);
    expect(report.migrated).toBe(2);
    expect(face.writes.length).toBe(1);
  });

  it('buildIdentityMapping:非 git 键保持原样进 unmapped,已是根键的既不迁移也不报错', () => {
    const main = makeMainRepo('m-map');
    const plain = path.join(root, 'm-plain');
    mkdirSync(plain, { recursive: true });
    const { rows, unmapped } = buildIdentityMapping({
      [normalizeWorkspacePath(main) as string]: 4, // 主 checkout 本身 = 已是根键
      [normalizeWorkspacePath(plain) as string]: 2, // 非 git → unmapped
      '/no/such/dir-legacy': 1, // 已删除 → unmapped
    });
    expect(rows.length).toBe(0);
    expect(unmapped.length).toBeGreaterThanOrEqual(1);
  });
});

// ── 真库面:落库语义与事务 ──

function recFor(id: string, wsId: string): MemoryRecord {
  const now = Date.now();
  return {
    id,
    content: `eta migration ${id}`,
    type: 'work_fact',
    priority: 60,
    scene_name: 'wsid-mig',
    timestamps: [now],
    createdAt: now,
    updatedAt: now,
    version: 0,
    family: 'work',
    scope: 'workspace',
    workspaceId: wsId,
  };
}

describe('迁移安全(真 SQLite)', () => {
  it('apply 后:workspace_id 改写、metadata_json.migrated_from 留旧值、FTS 同列跟改、幂等重跑零写', async () => {
    const dataDir = path.join(root, 'db1');
    mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'memory.db');
    const db = new MemoryDb(dbPath, 0);
    db.init();
    const main = makeMainRepo('m2-main');
    const wt = makeWorktree(main, 'feat');
    const legacy = normalizeWorkspacePath(wt) as string;
    const target = normalizeWorkspacePath(main) as string;
    db.upsertL1Batch([recFor('g-1', legacy), recFor('g-2', legacy)]);
    const store = new L1Store(dataDir, db, undefined, 'keyword');
    await store.init();
    (db as unknown as { db: DatabaseSync }).db.prepare('PRAGMA user_version = 9').run();
    expect(store.getUserVersion()).toBe(9);

    const report = await migrateWorkspaceIdentity({ l1: store, apply: true, dbPath });
    expect(report.mappings).toEqual([{ from: legacy, to: target, count: 2 }]);
    expect(report.migrated).toBe(2);

    const raw = new DatabaseSync(dbPath, { allowExtension: false });
    try {
      const rows = raw.prepare('SELECT record_id, workspace_id, metadata_json FROM l1_records ORDER BY record_id').all() as Array<{
        record_id: string; workspace_id: string; metadata_json: string;
      }>;
      expect(rows.length).toBe(2);
      for (const r of rows) {
        expect(r.workspace_id).toBe(target);
        const meta = JSON.parse(r.metadata_json) as Record<string, unknown>;
        expect(meta.migrated_from).toBe(legacy); // 旧值可查(checklist 条 3)
      }
      // FTS 行的 workspace_id 同步跟改(检索读的是 FTS 那一列)
      const fts = raw.prepare('SELECT DISTINCT workspace_id AS ws FROM l1_fts').all() as Array<{ ws: string }>;
      expect(fts.every((f) => f.ws === target)).toBe(true);
      // updated_time 未被顺手刷新(快照哈希三约束)
      const drift = raw.prepare(
        'SELECT COUNT(*) AS n FROM l1_records WHERE created_time <> updated_time',
      ).get() as { n: number };
      expect(drift.n).toBe(0);
    } finally {
      raw.close();
    }

    // 幂等重跑:库里已无旧键 → 映射表为空,零写
    const again = await migrateWorkspaceIdentity({ l1: store, apply: true, dbPath });
    expect(again.mappings.length).toBe(0);
    expect(again.migrated).toBe(0);
    db.close();
  });

  it('中途失败整批事务回滚(库保持迁移前状态)', () => {
    const dataDir = path.join(root, 'db2');
    mkdirSync(dataDir, { recursive: true });
    const db = new MemoryDb(path.join(dataDir, 'memory.db'), 0);
    db.init();
    const legacy = normalizeWorkspacePath(makeWorktree(makeMainRepo('m3-main'), 'feat')) as string;
    const target = normalizeWorkspacePath(path.join(root, 'm3-main')) as string;
    db.upsertL1Batch([recFor('h-1', legacy), recFor('h-2', legacy)]);
    // 注入故障:第二条 UPDATE 抛(模拟落库中途失败)
    const raw = (db as unknown as { db: DatabaseSync }).db;
    const origPrepare = raw.prepare.bind(raw);
    raw.prepare = ((sql: string) => {
      const st = origPrepare(sql);
      if (String(sql).startsWith('UPDATE l1_records SET workspace_id = ?, metadata_json')) {
        const origRun = st.run.bind(st);
        let n = 0;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (st as any).run = (...args: unknown[]) => {
          n += 1;
          if (n === 2) throw new Error('injected mid-batch failure');
          return origRun(...(args as [never]));
        };
      }
      return st;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;
    const changed = db.migrateL1WorkspaceIds([
      { id: 'h-1', workspaceId: target, migratedFrom: legacy },
      { id: 'h-2', workspaceId: target, migratedFrom: legacy },
    ]);
    raw.prepare = origPrepare;
    expect(changed).toBe(0); // 方法内 catch:整批回退
    // 两条记录都还是旧键(第一条的写在事务回滚中一并撤销)
    const rows = raw.prepare('SELECT record_id, workspace_id FROM l1_records ORDER BY record_id').all() as Array<{
      record_id: string; workspace_id: string;
    }>;
    expect(rows.map((r) => r.workspace_id)).toEqual([legacy, legacy]);
    db.close();
  });
});
