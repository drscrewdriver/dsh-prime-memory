/** 身份分层解析结果(spec §分层身份 L2)。 */
export interface RepoIdentity {
    /** git=拿到了仓库身份;cwd=回落目录路径;none=连 cwd 都没有。 */
    kind: 'git' | 'cwd' | 'none';
    /** 归一后的身份根。kind='none' 时为空串。 */
    root: string;
}
/**
 * 把 cwd 归一成工作区标识。**纯字符串操作**——不碰文件系统、不抛、无 I/O。
 *
 * 三条归一:① `path.resolve` 吃掉 `..` 与尾分隔符;② Windows 大小写不敏感 →
 * 转小写(否则 `E:\proj` 与 `e:\proj` 会被当成两个工作区,记忆凭空分成两份);
 * ③ 空/非字符串 → `undefined`(= 不做隔离,由调用方回落)。
 *
 * @returns 归一后的绝对路径;无法归一时 `undefined`。
 */
export declare function normalizeWorkspacePath(raw: unknown, platform?: NodeJS.Platform): string | undefined;
declare const stats: {
    lookups: number;
    git: number;
    cwd: number;
    none: number;
    throws: number;
    cacheHits: number;
};
/** 仅供测试与迁移后强刷(spec task_2 交付物)。 */
export declare function resetRepoIdentityCache(): void;
/** 重置回落计数(测试用)。 */
export declare function resetRepoIdentityStats(): void;
/** 解析与回落计数(stats 面板的唯一读点,不发散日志)。 */
export declare function repoIdentityStats(): Readonly<typeof stats>;
/**
 * 解析 `cwd` 所在仓库的**身份根**(spec §身份解析)。
 *
 * 契约:同步、不抛、零子进程;任何失败形态都落到 `kind:'cwd'`(单一口径,
 * 绝不回落 basename——那是 checklist「过度隔离」条点名的第三种键)。
 * 结果按归一 cwd 做进程内 LRU(≤256)。
 */
export declare function resolveRepoIdentity(cwd: string | undefined): RepoIdentity;
/**
 * 给定目录的主仓 `.git` 路径(worktree/子目录都能问到主 `.git`)。
 * 拿不到 → undefined。`resolveRepoIdentity` 的薄派生,单独导出供诊断面用。
 */
export declare function gitCommonDirOf(dir: string | undefined): string | undefined;
export {};
