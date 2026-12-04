/**
 * issue #52 task_10:兼容与零漂移(checklist「Must Pass — 兼容与零漂移」5 项)。
 *
 * 钉死的三件事:
 * ① 默认档('cwd')与 0.29.13 **逐字同输入同输出**——0.29.13 的实现就是
 *    `normalizeWorkspacePath(exec.agent.session.header.cwd)`,本文件把它当作
 *    对照组直接比对,而不是"看起来一样";
 * ② 非法配置值不炸(ADR-0008 条 4 的解析面延续);
 * ③ `workingDirectory` 服务的三种异常形态(缺失/抛/畸形)只回落、绝不冒泡——
 *    该服务自 0.2.1-alpha.2 才存在(`79bd3d8da7`),0.1.7 宿主必须照常读写。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memorySchema } from '../src/config.js';
import { normWorkspaceIdentity } from '../src/types.js';
import { currentCwdOf, normalizeWorkspacePath, sessionWorkspaceIdOf, workspaceIdOf } from '../src/workspace.js';

let root: string;

/** 主 checkout 夹具(.git 目录)。 */
function makeMainRepo(name: string): string {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

/** linked worktree 夹具(`.git` 文件 + commondir)。 */
function makeWorktree(mainDir: string, wtName: string): string {
  const gitdir = path.join(mainDir, '.git', 'worktrees', wtName);
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
  const wtDir = path.join(mainDir, wtName);
  mkdirSync(wtDir, { recursive: true });
  writeFileSync(path.join(wtDir, '.git'), `gitdir: ../.git/worktrees/${wtName}\n`);
  return wtDir;
}

const execWithCwd = (cwd?: string): unknown =>
  cwd === undefined ? { agent: { session: {} } } : { agent: { session: { header: { cwd } } } };

/** 0.29.13 的原实现(对照组)——workspace.ts 改动前 `workspaceIdOf` 的逐字逻辑。 */
function legacyWorkspaceIdOf(exec: unknown): string | undefined {
  const cwd = (exec as { agent?: { session?: { header?: { cwd?: string } } } } | undefined)?.agent?.session?.header?.cwd;
  return normalizeWorkspacePath(cwd);
}

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'dsh-wsid-'));
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('零漂移:workspaceIdentity 默认档与 0.29.13 逐字一致', () => {
  it('normWorkspaceIdentity:非法值/大小写/空白归一,缺省 cwd', () => {
    expect(normWorkspaceIdentity(undefined)).toBe('cwd');
    expect(normWorkspaceIdentity('bogus')).toBe('cwd');
    expect(normWorkspaceIdentity('')).toBe('cwd');
    expect(normWorkspaceIdentity({})).toBe('cwd');
    expect(normWorkspaceIdentity('git-common')).toBe('git-common');
    expect(normWorkspaceIdentity(' Git-Common ')).toBe('git-common');
  });

  it('memorySchema 对非法 workspaceIdentity 不抛(union 会抛,故用 string+消费侧归一)', () => {
    const base = memorySchema({});
    expect(base.workspaceIdentity).toBe('cwd');
    expect(() => memorySchema({ workspaceIdentity: 'bogus' })).not.toThrow();
    expect(normWorkspaceIdentity(memorySchema({ workspaceIdentity: 'bogus' }).workspaceIdentity)).toBe('cwd');
    expect(normWorkspaceIdentity(memorySchema({ workspaceIdentity: 'git-common' }).workspaceIdentity)).toBe('git-common');
  });

  it('同输入同输出:不传 opts / cwd 档 opts / 0.29.13 原式,三者逐字相等', () => {
    const cases: Array<string | undefined> = [
      path.join(root, 'some', 'dir'),
      'E:\\mixed\\Case\\Path',
      '',
      '   ',
      undefined,
    ];
    for (const cwd of cases) {
      const exec = execWithCwd(cwd);
      expect(workspaceIdOf(exec)).toBe(legacyWorkspaceIdOf(exec));
      expect(workspaceIdOf(exec, { identity: 'cwd' })).toBe(legacyWorkspaceIdOf(exec));
      expect(workspaceIdOf(exec, { ctx: null, identity: 'bogus' })).toBe(legacyWorkspaceIdOf(exec));
    }
  });

  it('cwd 档即使挂了 workingDirectory 服务也不读它(默认部署行为=今天的样子)', () => {
    const svcCalls: number[] = [];
    const ctx = {
      get: (name: string) => {
        if (name === 'workingDirectory') {
          return {
            get: () => {
              svcCalls.push(1);
              return path.join(root, 'moved');
            },
          };
        }
        return undefined;
      },
    };
    const exec = execWithCwd(path.join(root, 'stale'));
    const got = workspaceIdOf(exec, { ctx, identity: 'cwd' });
    expect(got).toBe(normalizeWorkspacePath(path.join(root, 'stale')));
    expect(svcCalls.length).toBe(0);
  });
});

describe('workingDirectory 服务三形态(有/无/抛)与畸形 ctx', () => {
  it('0.1.x 形态:ctx 无该服务 → currentCwdOf 回落 header.cwd', () => {
    const session = { header: { cwd: '/plain/dir' } };
    expect(currentCwdOf({ get: () => undefined }, session)).toBe('/plain/dir');
    expect(currentCwdOf(undefined, session)).toBe('/plain/dir');
  });

  it('服务在且同步可得 → 优先取它(修"移动后陈旧")', () => {
    const session = { header: { cwd: '/old/dir' } };
    const ctx = { get: (name: string) => (name === 'workingDirectory' ? { get: () => '/new/dir' } : undefined) };
    expect(currentCwdOf(ctx, session)).toBe('/new/dir');
  });

  it('服务抛 → 静默回落 header.cwd(不冒泡进召回/写入主链路)', () => {
    const session = { header: { cwd: '/keep/me' } };
    const ctx = {
      get: (name: string) => (name === 'workingDirectory' ? { get: () => { throw new Error('host refused'); } } : undefined),
    };
    expect(() => currentCwdOf(ctx, session)).not.toThrow();
    expect(currentCwdOf(ctx, session)).toBe('/keep/me');
  });

  it('ctx.get 返回空对象/非函数形态 → 不崩,回落 header', () => {
    const session = { header: { cwd: '/fallback' } };
    expect(currentCwdOf({ get: () => ({}) }, session)).toBe('/fallback');
    expect(currentCwdOf({ get: () => 42 }, session)).toBe('/fallback');
    expect(currentCwdOf({ get: () => { throw new Error('no service'); } }, session)).toBe('/fallback');
    expect(currentCwdOf({}, session)).toBe('/fallback');
  });

  it('隐藏回退陷阱:header.cwd 为空的会话不落宿主 defaultDirectory', () => {
    // 宿主 get() 在无投影记录时回退 defaultDirectory(=DSH 启动目录)。
    // 插件侧必须把它判成"无目录"=不隔离,而不是归并进启动目录桶。
    const session = { header: {} };
    const ctx = { get: () => ({ get: () => process.cwd() }) };
    expect(currentCwdOf(ctx, session)).toBeUndefined();
    expect(workspaceIdOf({ agent: { session } }, { ctx, identity: 'git-common' })).toBeUndefined();
  });
});

describe('git-common 轴与 0.1.7 形态兼容', () => {
  it('主 checkout 与 worktree 解析出同一 workspace_id', () => {
    const main = makeMainRepo('repo-x');
    const wt = makeWorktree(main, 'feat');
    const a = workspaceIdOf(execWithCwd(main), { identity: 'git-common' });
    const b = workspaceIdOf(execWithCwd(wt), { identity: 'git-common' });
    expect(a).toBe(normalizeWorkspacePath(main));
    expect(b).toBe(a);
  });

  it('同名不同仓(root 不同)不混同', () => {
    const apiA = makeMainRepo(path.join('a', 'api'));
    const apiB = makeMainRepo(path.join('b', 'api'));
    const a = workspaceIdOf(execWithCwd(apiA), { identity: 'git-common' });
    const b = workspaceIdOf(execWithCwd(apiB), { identity: 'git-common' });
    expect(a).not.toBe(b);
  });

  it('非 git 目录回落归一 cwd(不产生第三种键)', () => {
    const plain = path.join(root, 'plain-z');
    mkdirSync(plain, { recursive: true });
    expect(workspaceIdOf(execWithCwd(plain), { identity: 'git-common' })).toBe(normalizeWorkspacePath(plain));
  });

  it('0.1.7 宿主(ctx 无服务)下 sessionWorkspaceIdOf 正常读写', () => {
    const main = makeMainRepo('repo-y');
    const agentsCtx = {
      get: (name: string) =>
        name === 'agents'
          ? { get: () => ({ session: { header: { cwd: main } } }) }
          : undefined,
    };
    // 缺省 opts = 0.29.13 原路
    expect(sessionWorkspaceIdOf(agentsCtx, 's1')).toBe(normalizeWorkspacePath(main));
    // git-common 轴 = 同一值(主 checkout 的仓库根即自身)
    expect(sessionWorkspaceIdOf(agentsCtx, 's1', { identity: 'git-common' })).toBe(normalizeWorkspacePath(main));
    // agents 服务整个缺失 → undefined = 不隔离,不抛
    expect(sessionWorkspaceIdOf({ get: () => undefined }, 's1', { identity: 'git-common' })).toBeUndefined();
  });
});
