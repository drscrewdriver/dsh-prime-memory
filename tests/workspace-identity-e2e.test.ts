/**
 * issue #52 task_11:端到端行为用例(真库真检索,照 `scope-isolation.test.ts` 口径)。
 *
 * 钉住 spec「验收锚点」四条 + checklist「Should Pass — 行为验收」:
 * ① 主 checkout 写入的 work 记忆在其 worktree 会话可召回(反之亦然);
 * ② 同名不同仓(`a/api` vs `b/api`)互相不可见;
 * ③ chat 记忆照旧跨项目全局可见;
 * ④ 迁移前按 legacy cwd 写入的记录,在 `git-common` 切换后仍可召回(读侧双键)。
 *
 * 夹具用**真实目录**复刻 git 布局(mkdtemp + 手造 `.git`),workspace_id 由
 * `workspaceIdOf` 现算——不经任何手填键,接线面与键派生面一起被钉住。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { L1Store } from '../src/store/l1.js';
import { MemoryDb } from '../src/store/sqlite.js';
import { legacyWorkspaceKeysFor, normalizeWorkspacePath, workspaceIdOf } from '../src/workspace.js';
import type { MemoryFamily, MemoryRecord, MemoryScope } from '../src/types.js';

let root: string;
let dir: string;
let db: MemoryDb;
let store: L1Store;

// 仓库夹具:repoMain(主 checkout + feat worktree)、a/api 与 b/api(同名不同仓)
let mainRepo: string;
let worktree: string;
let apiA: string;
let apiB: string;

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

const execOf = (cwd: string): unknown => ({ agent: { session: { header: { cwd } } } });
const GIT_COMMON = { identity: 'git-common' } as const;

function rec(id: string, family: MemoryFamily, scope: MemoryScope, wsId: string): MemoryRecord {
  const now = Date.now();
  return {
    id,
    content: `zeta memory ${id}`,
    type: family === 'work' ? 'work_fact' : 'episodic',
    priority: 60,
    scene_name: 'wsid-e2e',
    timestamps: [now],
    createdAt: now,
    updatedAt: now,
    version: 0,
    family,
    scope,
    workspaceId: wsId,
  };
}

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'dsh-wsid-e2e-'));
  mainRepo = makeMainRepo('repo-main');
  worktree = makeWorktree(mainRepo, 'feat');
  apiA = makeMainRepo(path.join('a', 'api'));
  apiB = makeMainRepo(path.join('b', 'api'));
  const legacyWs = normalizeWorkspacePath(worktree) as string; // 0.29.x 按 cwd 写入的旧键

  dir = path.join(root, 'data');
  mkdirSync(dir, { recursive: true });
  db = new MemoryDb(path.join(dir, 'memory.db'), 0);
  db.init();
  // 键全部经 workspaceIdOf 现算(与生产同一派生入口)
  const keyMain = workspaceIdOf(execOf(mainRepo), GIT_COMMON) as string;
  const keyA = workspaceIdOf(execOf(apiA), GIT_COMMON) as string;
  const keyB = workspaceIdOf(execOf(apiB), GIT_COMMON) as string;
  db.upsertL1Batch([
    rec('r-main-work', 'work', 'workspace', keyMain),      // 主仓写入
    rec('r-legacy-wt', 'work', 'workspace', legacyWs),      // 迁移前按 worktree cwd 写入
    rec('r-a-api', 'work', 'workspace', keyA),              // a/api
    rec('r-b-api', 'work', 'workspace', keyB),              // b/api
    rec('r-global-chat', 'chat', 'global', ''),             // chat 全局
  ]);
  store = new L1Store(dir, db, undefined, 'keyword');
  await store.init();
  // 读侧双键接线(index.ts 同款):want=仓库根键 → 同仓 legacy 键集
  store.setScopeAliasResolver((want) => legacyWorkspaceKeysFor(db.listDistinctWorkspaceIds(), want));
});

afterAll(async () => {
  db?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('issue #52 行为验收(真库端到端)', () => {
  it('① 主仓 ↔ worktree 同键:两侧 workspaceIdOf 恒等,写入即可见', async () => {
    const keyMain = workspaceIdOf(execOf(mainRepo), GIT_COMMON);
    const keyWt = workspaceIdOf(execOf(worktree), GIT_COMMON);
    expect(keyWt).toBe(keyMain);
    // 主仓写入的记录,在 worktree 会话检索命中(反之亦然)
    expect((await store.search('zeta', 10, { workspaceId: keyWt })).map((h) => h.id)).toContain('r-main-work');
    expect((await store.search('zeta', 10, { workspaceId: keyMain })).map((h) => h.id)).toContain('r-main-work');
  });

  it('④ 迁移前的 legacy cwd 键记录,切换后仍召回(读侧双键)', async () => {
    const keyMain = workspaceIdOf(execOf(mainRepo), GIT_COMMON) as string;
    const ids = (await store.search('zeta', 10, { workspaceId: keyMain })).map((h) => h.id);
    expect(ids).toContain('r-legacy-wt');
    // 候选层与浏览面同一别名集(ADR-0008 同层纪律)
    expect((await store.searchCandidates('zeta', 10, 'work', keyMain)).map((r) => r.id)).toContain('r-legacy-wt');
    expect(store.list({ workspaceId: keyMain, limit: 50, offset: 0 }).items.map((r) => r.id)).toContain('r-legacy-wt');
  });

  it('② 同名不同仓(a/api vs b/api)互相不可见', async () => {
    const keyA = workspaceIdOf(execOf(apiA), GIT_COMMON) as string;
    const keyB = workspaceIdOf(execOf(apiB), GIT_COMMON) as string;
    expect(keyA).not.toBe(keyB); // basename 相同但 root 不同
    const idsA = (await store.search('zeta', 10, { workspaceId: keyA })).map((h) => h.id);
    const idsB = (await store.search('zeta', 10, { workspaceId: keyB })).map((h) => h.id);
    expect(idsA).toContain('r-a-api');
    expect(idsA).not.toContain('r-b-api');
    expect(idsB).toContain('r-b-api');
    expect(idsB).not.toContain('r-a-api');
  });

  it('③ chat 记忆跨项目仍全局可见', async () => {
    for (const cwd of [mainRepo, worktree, apiA, apiB]) {
      const key = workspaceIdOf(execOf(cwd), GIT_COMMON) as string;
      expect((await store.search('zeta', 10, { workspaceId: key })).map((h) => h.id)).toContain('r-global-chat');
    }
  });

  it('对照:不传 workspaceId = 不过滤(零漂移的构造性保证仍在)', async () => {
    const ids = (await store.search('zeta', 10, {})).map((h) => h.id);
    expect(ids.length).toBe(5);
  });
});
