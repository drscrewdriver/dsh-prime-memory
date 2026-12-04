/** 迁移需要的存储面(结构化声明,便于单测注入;实现在 `store/sqlite.ts`)。 */
export interface IdentityMigrateStoreFace {
    countL1ByWorkspace(): Record<string, number>;
    listL1IdsByWorkspace(workspaceId: string, limit: number, offset?: number): string[];
    migrateL1WorkspaceIds(items: ReadonlyArray<{
        id: string;
        workspaceId: string;
        migratedFrom: string;
    }>): number;
    getUserVersion(): number;
    /** 别名派生复用同口径:同仓旧键清单(dry-run 报告里给出「哪些键会并到哪个新键」)。 */
    listDistinctWorkspaceIds(): string[];
}
export interface IdentityMigrationRow {
    /** 旧键(legacy cwd 形态,库里现值)。 */
    from: string;
    /** 新键(git 仓库根,归一形态)。 */
    to: string;
    /** 旧键名下条数。 */
    count: number;
}
export interface IdentityMigrateReport {
    dryRun: boolean;
    /** 迁移前 `PRAGMA user_version` 快照(spec 要求的对账锚点)。 */
    userVersion: number;
    /** 库文件路径(备份提示用)。 */
    dbPath: string;
    /** 「旧键 → 新键」映射表,条数可核对(checklist 迁移安全条 2)。 */
    mappings: IdentityMigrationRow[];
    /** 映射表覆盖的记录总数。 */
    toMigrate: number;
    /** 实际写入条数(dryRun 恒 0)。 */
    migrated: number;
    /** 无法解析出仓库身份、保持原样的旧键。 */
    unmapped: Array<{
        key: string;
        count: number;
    }>;
    /** 操作提示(备份路径/回滚口径)。 */
    notice: string;
}
/**
 * 旧键 → 新键的纯映射(单测口径):`resolveRepoIdentity` 命中 git 且新键 ≠ 旧键才入表。
 * 同一新键可能聚合多个旧键(worktree A/B/主仓),按 `to` 分组即可。
 */
export declare function buildIdentityMapping(counts: Record<string, number>): {
    rows: IdentityMigrationRow[];
    unmapped: Array<{
        key: string;
        count: number;
    }>;
};
/**
 * 执行迁移(默认 dry-run)。`apply=true` 才写库。
 *
 * 写库按旧键分组分页拉 id → 批写(每旧键一批一事务,`migrateL1WorkspaceIds` 内部);
 * 有界性照 re-link 口径:墙钟 + 条数双护栏,剩余留待再次触发。
 */
export declare function migrateWorkspaceIdentity(deps: {
    l1: IdentityMigrateStoreFace;
    apply?: boolean;
    dbPath?: string;
    maxRecords?: number;
    timeBudgetMs?: number;
    logger?: {
        info: (m: string) => void;
        warn: (m: string) => void;
    };
}): Promise<IdentityMigrateReport>;
/** 双键别名集的存储面版本(供 index.ts 接线,避免 store 反向依赖 sqlite 类型)。 */
export declare function legacyAliasesFromDistinct(distinctKeys: readonly string[], want: string): string[];
