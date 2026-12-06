/**
 * §E-L2 git 仓库身份解析(issue #52 / 计划 pm-workspace-identity task_1~2)。
 *
 * 回答一个问题:**这个目录属于哪个仓库?** 主 checkout 与它的全部 linked worktree
 * 必须给出同一个答案,而两个同名的不同仓(`~/a/api` vs `~/b/api`)必须给出不同答案。
 *
 * ## 为什么用 common dir 而不是 `git rev-parse`
 *
 * ADR-0009 的三铁律(纯计算/同步/不抛)不因本文件破例——common dir 可以**只读两个
 * 小文件**拿到,不需要子进程:
 * - linked worktree 的 `.git` 是**文件**,内容 `gitdir: <path>`(宿主测试
 *   `agent-instructions.spec.ts:533` 的字面量 `gitdir: ../.git/worktrees/worktree` 即证);
 * - 该目录内的 `commondir` 文件指向主仓 `.git`(通常是 `../..`)。
 * 两次 `readFileSync` 换掉一次进程孵化,且**无 git 也能工作**(PATH 里没有 git.exe 的
 * 机器上口径不变)。宿主 `client-ui-forge/git.ts:115` 用 `rev-parse --git-common-dir`
 * 拿的是同一个东西,我们只是免子进程地复现其口径。
 *
 * ## 落点约定(与 spec 的逐条对应)
 *
 * - `.git` 目录 → 主 checkout,root = 其父目录;
 * - `.git` 文件 → 解析 `gitdir:`(相对则相对该 `.git` 所在目录)→ 读 `commondir`
 *   (相对解析,缺省按 `..` 的**布局回推**解释,见 `mainGitFromLayout`);
 * - **子模块不并父仓**:gitdir 落在 `<parent>/.git/modules/` 下且无 `commondir` 时,
 *   任何"向上找 `.git`"的兜底都会把它归到父仓——那是错的(checklist 点名的反例),
 *   故 modules 布局直接判失败回落 cwd;
 * - 解析失败/非法内容 → `{ kind:'cwd', root:归一 cwd }`;cwd 也空 → `{ kind:'none', root:'' }`。
 *
 * ## 纪律(红线,勿在别处放宽)
 *
 * 1. **同步、不抛、无子进程**:全部 fs 读取 try/catch,失败即回落,绝不让一次
 *    解析炸掉召回/写入主链路(spec 约束条 1)。
 * 2. **单一归一分母**:对外来路径与产出 root 都过 `normalizeWorkspacePath`
 *    (实现收在本文件,`workspace.ts` 具名再导出——避免 workspace ↔ repo-identity
 *    形成模块环)。
 * 3. **进程内 LRU ≤256**:同一 cwd 不重复读盘(spec 约束条 2);`resetRepoIdentityCache`
 *    仅供测试与迁移后强刷。
 * 4. **回落可观测**:各分支计数,stats 面板读取,不打散日志(spec 约束条 4)。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
/**
 * 把 cwd 归一成工作区标识。**纯字符串操作**——不碰文件系统、不抛、无 I/O。
 *
 * 三条归一:① `path.resolve` 吃掉 `..` 与尾分隔符;② Windows 大小写不敏感 →
 * 转小写(否则 `E:\proj` 与 `e:\proj` 会被当成两个工作区,记忆凭空分成两份);
 * ③ 空/非字符串 → `undefined`(= 不做隔离,由调用方回落)。
 *
 * @returns 归一后的绝对路径;无法归一时 `undefined`。
 */
export function normalizeWorkspacePath(raw, platform = process.platform) {
    if (typeof raw !== 'string')
        return undefined;
    const trimmed = raw.trim();
    if (!trimmed)
        return undefined;
    try {
        const resolved = path.resolve(trimmed);
        return platform === 'win32' ? resolved.toLowerCase() : resolved;
    }
    catch {
        // 理论上不会走到(纯字符串解析),但宁可回落也不让一次路径解析炸掉蒸馏
        return undefined;
    }
}
/** 向上找 `.git` 的层数上限(spec:32 层,命中即停)。 */
const MAX_UPWARD = 32;
/** LRU 容量(spec 约束条 2)。 */
const CACHE_CAP = 256;
const cache = new Map();
const stats = { lookups: 0, git: 0, cwd: 0, none: 0, throws: 0, cacheHits: 0 };
/** 仅供测试与迁移后强刷(spec task_2 交付物)。 */
export function resetRepoIdentityCache() {
    cache.clear();
}
/** 重置回落计数(测试用)。 */
export function resetRepoIdentityStats() {
    stats.lookups = 0;
    stats.git = 0;
    stats.cwd = 0;
    stats.none = 0;
    stats.throws = 0;
    stats.cacheHits = 0;
}
/** 解析与回落计数(stats 面板的唯一读点,不发散日志)。 */
export function repoIdentityStats() {
    return { ...stats };
}
function cacheGet(key) {
    const hit = cache.get(key);
    if (hit !== undefined) {
        // Map 的插入序当 LRU 用:命中即重插到队尾,超上限从头淘汰。
        cache.delete(key);
        cache.set(key, hit);
        stats.cacheHits++;
    }
    return hit;
}
function cacheSet(key, value) {
    cache.set(key, value);
    while (cache.size > CACHE_CAP) {
        const oldest = cache.keys().next();
        if (oldest.done === true)
            break;
        cache.delete(oldest.value);
    }
}
function isDirectory(p) {
    try {
        return fs.statSync(p).isDirectory();
    }
    catch {
        return false;
    }
}
/** 从 startDir 逐级向上找 `.git`(目录或文件皆命中);上限 32 层。 */
function findGitEntry(startDir) {
    let cur = startDir;
    for (let i = 0; i < MAX_UPWARD; i++) {
        const candidate = path.join(cur, '.git');
        // stat(跟随链接)而非 lstat:Windows 上 junction/符号链接式 `.git` 也要能命中;
        // 不存在/无权限抛错 → 继续向上。
        try {
            const st = fs.statSync(candidate);
            if (st.isDirectory() || st.isFile())
                return candidate;
        }
        catch {
            // 不存在/无权限 → 继续向上
        }
        const parent = path.dirname(cur);
        if (parent === cur)
            break; // 已到文件系统根
        cur = parent;
    }
    return undefined;
}
/** 读 `gitdir: <p>` 首行;非法返回 undefined。 */
function readGitdirPointer(file) {
    try {
        const text = fs.readFileSync(file, 'utf8');
        const first = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
        const m = /^gitdir:\s*(.+)$/i.exec(first);
        const raw = m?.[1]?.trim();
        if (!raw)
            return undefined;
        // 相对路径 → 相对该 `.git` 文件所在目录解析(spec §身份解析)。
        return path.resolve(path.dirname(file), raw);
    }
    catch {
        return undefined;
    }
}
/** git 的目录名判据:`.git` 或以 `.git` 结尾(裸仓 `foo.git`)。 */
function isGitDirName(dir) {
    const base = path.basename(dir);
    return base === '.git' || base.toLowerCase().endsWith('.git');
}
/**
 * 从 linked worktree 的 gitdir 推出主仓 `.git`。
 *
 * 首选 `commondir` 文件(git 在 worktree gitdir 里必写,内容如 `../..`);
 * 缺失时按 `..` 的**布局回推**解释(spec task_1 的"缺省 `..`"):gitdir 的父级名为
 * `worktrees` 时主 `.git` 就在再上一层——这与 commondir=`../..` 的实测布局同解。
 * 两条都验不中(典型:子模块落在 `.git/modules/<name>`)→ undefined → 调用侧回落 cwd,
 * 从而**不会**把子模块并进父仓(checklist 点名的反例)。
 */
function mainGitFromLayout(gitdir) {
    // ① commondir 直读
    try {
        const cdPath = path.join(gitdir, 'commondir');
        if (fs.statSync(cdPath).isFile()) {
            const text = fs.readFileSync(cdPath, 'utf8').split(/\r?\n/, 1)[0]?.trim() ?? '';
            if (text) {
                const main = path.resolve(gitdir, text);
                if (isGitDirName(main) && isDirectory(main))
                    return main;
                return undefined; // 非法指向,宁可回落不再猜
            }
        }
    }
    catch {
        // commondir 缺失或读不动 → 走 ②
    }
    // ② 布局回推:.git/worktrees/<name> → 主 .git = gitdir/../..
    const parent = path.dirname(gitdir);
    if (path.basename(parent).toLowerCase() === 'worktrees' && isGitDirName(path.dirname(parent))) {
        const main = path.dirname(parent);
        if (isDirectory(main))
            return main;
    }
    // ③ gitdir 本身就是主 .git(迁移过布局的仓库,`gitdir:` 直指 `<repo>/.git`)
    if (isGitDirName(gitdir) && isDirectory(gitdir))
        return gitdir;
    return undefined;
}
/** 归一 + 判 kind='cwd' 的回落结果(单一出口,免得两处各写一遍)。 */
function cwdIdentity(cwd) {
    return { kind: 'cwd', root: cwd };
}
/**
 * 解析 `cwd` 所在仓库的**身份根**(spec §身份解析)。
 *
 * 契约:同步、不抛、零子进程;任何失败形态都落到 `kind:'cwd'`(单一口径,
 * 绝不回落 basename——那是 checklist「过度隔离」条点名的第三种键)。
 * 结果按归一 cwd 做进程内 LRU(≤256)。
 */
export function resolveRepoIdentity(cwd) {
    stats.lookups++;
    const normalized = normalizeWorkspacePath(cwd);
    if (!normalized) {
        stats.none++;
        return { kind: 'none', root: '' };
    }
    const hit = cacheGet(normalized);
    if (hit !== undefined)
        return hit;
    let result;
    try {
        const gitEntry = findGitEntry(normalized);
        if (gitEntry === undefined) {
            result = cwdIdentity(normalized);
        }
        else {
            let mainGit;
            if (isDirectory(gitEntry)) {
                // 主 checkout:`.git` 目录自身就是主 git dir
                mainGit = gitEntry;
            }
            else {
                const pointer = readGitdirPointer(gitEntry);
                mainGit = pointer === undefined ? undefined : mainGitFromLayout(pointer);
            }
            const root = mainGit !== undefined ? normalizeWorkspacePath(path.dirname(mainGit)) : undefined;
            result = root ? { kind: 'git', root } : cwdIdentity(normalized);
        }
    }
    catch (err) {
        // 理论上到不了(每层都已 try);到了也计数回落,绝不让异常逃逸进主链路。
        stats.throws++;
        result = cwdIdentity(normalized);
        void err;
    }
    if (result.kind === 'git')
        stats.git++;
    else
        stats.cwd++;
    cacheSet(normalized, result);
    return result;
}
/**
 * 给定目录的主仓 `.git` 路径(worktree/子目录都能问到主 `.git`)。
 * 拿不到 → undefined。`resolveRepoIdentity` 的薄派生,单独导出供诊断面用。
 */
export function gitCommonDirOf(dir) {
    const identity = resolveRepoIdentity(dir);
    if (identity.kind !== 'git' || !identity.root)
        return undefined;
    // root 是主仓工作目录;`.git` 段按 git 布局还原(归一后大小写可能在 win 被压低,
    // 该值仅用于诊断展示,不参与键计算)。
    return path.join(identity.root, '.git');
}
