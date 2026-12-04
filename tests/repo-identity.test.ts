/**
 * issue #52 task_9:仓库身份解析内核(`src/repo-identity.ts`)。
 *
 * 覆盖 checklist「Must Pass — 身份解析正确性」全部 9 项。夹具全部用
 * **手造目录 + 字面量文件**复刻 git 的真实布局(内容形状取自宿主测试
 * `agent-instructions.spec.ts:533` 的 `gitdir: ../.git/worktrees/worktree`),
 * 不依赖本机装了 git——本内核的设计前提就是**免子进程**(ADR-0009)。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  gitCommonDirOf,
  normalizeWorkspacePath,
  repoIdentityStats,
  resetRepoIdentityCache,
  resetRepoIdentityStats,
  resolveRepoIdentity,
} from '../src/repo-identity.js';

let root: string;
const repo = (name: string): string => path.join(root, name);

/** 造一个"主 checkout":目录 + `.git` 目录。 */
function makeMainRepo(name: string): string {
  const dir = repo(name);
  mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

/** 造一个 linked worktree:gitdir 在 `<main>/.git/worktrees/<wt>`,worktree 目录落在主仓内
 * (宿主测试同款布局),`.git` 文件内容 `gitdir: ../.git/worktrees/<wt>`——相对路径
 * 按规范**相对该 `.git` 文件所在目录**解析。 */
function makeWorktree(mainDir: string, wtName: string, opts: { commondir?: string; absolute?: boolean } = {}): string {
  const gitdir = path.join(mainDir, '.git', 'worktrees', wtName);
  mkdirSync(gitdir, { recursive: true });
  if (opts.commondir !== undefined) writeFileSync(path.join(gitdir, 'commondir'), `${opts.commondir}\n`);
  const wtDir = path.join(mainDir, wtName);
  mkdirSync(wtDir, { recursive: true });
  const target = opts.absolute
    ? gitdir.replace(/\\/g, '/')
    : `../.git/worktrees/${wtName}`;
  writeFileSync(path.join(wtDir, '.git'), `gitdir: ${target}\n`);
  return wtDir;
}

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'dsh-repo-id-'));
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('issue #52 身份解析(checklist 9 项)', () => {
  it('① 主 checkout(.git 为目录)→ kind=git,root=仓根', () => {
    const main = makeMainRepo('main-a');
    const idn = resolveRepoIdentity(main);
    expect(idn.kind).toBe('git');
    expect(idn.root).toBe(normalizeWorkspacePath(main));
  });

  it('② linked worktree(gitdir 相对路径)→ 与主仓同 root', () => {
    const main = makeMainRepo('main-b');
    const wt = makeWorktree(main, 'wtb', { commondir: '../..' });
    const idWt = resolveRepoIdentity(wt);
    const idMain = resolveRepoIdentity(main);
    expect(idWt.kind).toBe('git');
    expect(idWt.root).toBe(idMain.root);
  });

  it('②b linked worktree(gitdir 绝对路径)→ 与主仓同 root', () => {
    const main = makeMainRepo('main-c');
    const wt = makeWorktree(main, 'wtc', { commondir: '../..', absolute: true });
    expect(resolveRepoIdentity(wt).root).toBe(resolveRepoIdentity(main).root);
  });

  it('③ commondir 缺失 → 按布局回推仍得同一 root', () => {
    const main = makeMainRepo('main-d');
    const wt = makeWorktree(main, 'wtd' /* 无 commondir */);
    expect(resolveRepoIdentity(wt).root).toBe(resolveRepoIdentity(main).root);
  });

  it('④ 非 git 目录 → kind=cwd,root=归一 cwd(不抛、不返回空)', () => {
    const plain = repo('plain-dir');
    mkdirSync(plain, { recursive: true });
    const idn = resolveRepoIdentity(plain);
    expect(idn.kind).toBe('cwd');
    expect(idn.root).toBe(normalizeWorkspacePath(plain));
  });

  it('⑤ cwd 为空 → kind=none,root=""(调用侧走"不隔离")', () => {
    expect(resolveRepoIdentity(undefined)).toEqual({ kind: 'none', root: '' });
    expect(resolveRepoIdentity('')).toEqual({ kind: 'none', root: '' });
    expect(resolveRepoIdentity('   ')).toEqual({ kind: 'none', root: '' });
  });

  it('⑥ 子模块(.git 文件指向 .git/modules/...)不与父仓合并', () => {
    const parent = makeMainRepo('parent-e');
    // 真实子模块布局:gitdir 在 `<parent>/.git/modules/<name>`,无 commondir
    const modDir = path.join(parent, '.git', 'modules', 'lib');
    mkdirSync(modDir, { recursive: true });
    const subWt = repo('sub-lib');
    mkdirSync(subWt, { recursive: true });
    writeFileSync(path.join(subWt, '.git'), `gitdir: ${modDir.replace(/\\/g, '/')}\n`);
    const idSub = resolveRepoIdentity(subWt);
    const idParent = resolveRepoIdentity(parent);
    expect(idParent.kind).toBe('git');
    // 子模块必须**不**落在父仓根键上(实测形态:回落 cwd)
    expect(idSub.root).not.toBe(idParent.root);
  });

  it('⑦ Windows 大小写差异归一到同一键(纯字符串层钉死)', () => {
    // 归一函数平台参数只管大小写(resolve 语义跟宿主)：win32 同键、POSIX 保持大小写敏感。
    expect(normalizeWorkspacePath('E:\\Proj\\A', 'win32')).toBe(normalizeWorkspacePath('e:\\proj\\a', 'win32'));
    expect(normalizeWorkspacePath('/Proj/A', 'linux')).not.toBe(normalizeWorkspacePath('/Proj/a', 'linux'));
    // 解析产物同键:同一目录的大小写拼写走同一 LRU 出口
    const main = makeMainRepo('main-g');
    const a = resolveRepoIdentity(path.join(main, 'sub', 'dir'));
    const b = resolveRepoIdentity(path.join(main, 'SUB', 'DIR'));
    // POSIX 区分大小写时两者是不同目录,但 root 都归到主仓(存在的那份拼写)
    expect(a.kind).toBe('git');
    expect(b.kind).toBe('git');
    expect(a.root).toBe(normalizeWorkspacePath(main));
    expect(b.root).toBe(normalizeWorkspacePath(main));
  });

  it('⑧ 零子进程 + 零 fs 抛错逃逸', () => {
    // 静态面:内核源码不得引入 child_process/spawn/exec
    const src = readFileSync(path.join(__dirname, '..', 'src', 'repo-identity.ts'), 'utf8');
    expect(src).not.toMatch(/child_process/);
    expect(src).not.toMatch(/\b(spawn|execFile|execSync)\b/);
    // 动态面:不存在的路径 / 深层垃圾路径都不抛
    expect(() => resolveRepoIdentity(path.join(root, 'no', 'such', 'dir'))).not.toThrow();
    expect(resolveRepoIdentity(path.join(root, 'no', 'such', 'dir')).kind).toBe('cwd');
    // `.git` 是目录但不是仓(空文件目录)也照常给出 root,不抛
    const weird = repo('weird-h');
    mkdirSync(path.join(weird, '.git'), { recursive: true });
    expect(() => resolveRepoIdentity(path.join(weird, 'x', 'y'))).not.toThrow();
  });

  it('⑨ gitdir 指针非法内容 → 回落 cwd(宁缺勿猜)', () => {
    const bad = repo('bad-pointer');
    mkdirSync(bad, { recursive: true });
    writeFileSync(path.join(bad, '.git'), 'not a gitdir line at all\n');
    const idn = resolveRepoIdentity(bad);
    expect(idn.kind).toBe('cwd');
    expect(idn.root).toBe(normalizeWorkspacePath(bad));
  });
});

describe('task_2 LRU 缓存', () => {
  it('同 cwd 二次调用命中缓存;reset 后重新解析', () => {
    const main = makeMainRepo('main-cache');
    resetRepoIdentityCache();
    resetRepoIdentityStats();
    resolveRepoIdentity(main);
    expect(repoIdentityStats().cacheHits).toBe(0);
    resolveRepoIdentity(main);
    expect(repoIdentityStats().cacheHits).toBe(1);
    resetRepoIdentityCache();
    resetRepoIdentityStats();
    resolveRepoIdentity(main);
    expect(repoIdentityStats().cacheHits).toBe(0);
  });

  it('缓存有界(≤256):超限后最旧条目被淘汰', () => {
    resetRepoIdentityCache();
    const base = makeMainRepo('main-lru');
    for (let i = 0; i < 300; i++) resolveRepoIdentity(path.join(base, 'd', String(i)));
    // 第 0 条已遭淘汰 → 再解析是一次 miss(lookups 增量而非 cacheHits)
    const before = repoIdentityStats();
    resolveRepoIdentity(path.join(base, 'd', '0'));
    const after = repoIdentityStats();
    expect(after.lookups).toBe(before.lookups + 1);
    expect(after.cacheHits).toBe(before.cacheHits);
  });

  it('gitCommonDirOf:主仓与 worktree 给出同一 `.git`;非 git 目录给 undefined', () => {
    const main = makeMainRepo('main-j');
    const wt = makeWorktree(main, 'wtj', { commondir: '../..' });
    const cdMain = gitCommonDirOf(main);
    const cdWt = gitCommonDirOf(wt);
    expect(cdMain).toBeDefined();
    expect(normalizeWorkspacePath(cdMain)).toBe(normalizeWorkspacePath(cdWt));
    const plain = repo('plain-j');
    mkdirSync(plain, { recursive: true });
    expect(gitCommonDirOf(plain)).toBeUndefined();
  });

  it('回落计数可观测(不发散日志:计数全走 stats)', () => {
    resetRepoIdentityStats();
    const main = makeMainRepo('main-k');
    const wt = makeWorktree(main, 'wtk', { commondir: '../..' });
    resolveRepoIdentity(wt);
    const plain = repo('plain-k');
    mkdirSync(plain, { recursive: true });
    resolveRepoIdentity(plain);
    resolveRepoIdentity(undefined);
    const s = repoIdentityStats();
    expect(s.git).toBeGreaterThanOrEqual(1);
    expect(s.cwd).toBeGreaterThanOrEqual(1);
    expect(s.none).toBeGreaterThanOrEqual(1);
    expect(s.lookups).toBe(3);
  });
});
