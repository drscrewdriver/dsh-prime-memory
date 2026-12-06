/**
 * 工作区身份键迁移(issue #52 / 计划 pm-workspace-identity task_8)。
 *
 * 把 `0.29.x` 按 **cwd** 写入的 `workspace_id` 归并到 **git 仓库根** 键。
 * 三条纪律(全部对齐 `workspace-relink.ts` 的既有口径):
 * 1. **默认 dry-run**:先出「旧键 → 新键 → 条数」映射表,确认后才 `--apply`;
 *    spec 明言"存量迁移不可静默"——dry-run 是本命令的默认形态,不是选项。
 * 2. **旧值留痕**:apply 时每条写 `metadata_json.migrated_from`(spec §存量迁移),
 *    迁移可追溯、可反查;回滚走**事务**路线(单批 `withTransaction`,见
 *    `store/sqlite.ts` 的 `migrateL1WorkspaceIds`),中途失败整批回退。
 * 3. **快照登记**:报告里带 `PRAGMA user_version` 与库路径(spec:迁移前要求
 *    user_version 快照 + 备份路径提示)——出问题时能对账是哪版库、该还原哪个备份。
 *
 * 键的计算复用 `resolveRepoIdentity`(纯文件读、同步、不抛);解析不出的旧键
 * (目录已删/非 git)**保持原样**——宁缺勿猜,归错比不归难查得多(方向同 re-link)。
 * 读侧另有双键兼容(`legacyWorkspaceKeysFor` + store 别名),迁移只是把兼容期收敛掉,
 * 不迁移也不会丢召回;这是"不可静默"的对偶保障。
 */
import { normalizeWorkspacePath, legacyWorkspaceKeysFor } from '../workspace.js';
import { resolveRepoIdentity } from '../repo-identity.js';
import { yieldLoop } from '../util/yield.js';

/** 迁移需要的存储面(结构化声明,便于单测注入;实现在 `store/sqlite.ts`)。 */
export interface IdentityMigrateStoreFace {
  countL1ByWorkspace(): Record<string, number>;
  listL1IdsByWorkspace(workspaceId: string, limit: number, offset?: number): string[];
  migrateL1WorkspaceIds(items: ReadonlyArray<{ id: string; workspaceId: string; migratedFrom: string }>): number;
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
  unmapped: Array<{ key: string; count: number }>;
  /** 操作提示(备份路径/回滚口径)。 */
  notice: string;
}

const PAGE = 500;

/**
 * 旧键 → 新键的纯映射(单测口径):`resolveRepoIdentity` 命中 git 且新键 ≠ 旧键才入表。
 * 同一新键可能聚合多个旧键(worktree A/B/主仓),按 `to` 分组即可。
 */
export function buildIdentityMapping(counts: Record<string, number>): {
  rows: IdentityMigrationRow[];
  unmapped: Array<{ key: string; count: number }>;
} {
  const rows: IdentityMigrationRow[] = [];
  const unmapped: Array<{ key: string; count: number }> = [];
  for (const [key, count] of Object.entries(counts)) {
    const normalized = normalizeWorkspacePath(key);
    if (normalized === undefined) {
      unmapped.push({ key, count });
      continue;
    }
    const identity = resolveRepoIdentity(normalized);
    if (identity.kind !== 'git') {
      // 非 git / 已删除 / 解析失败:保持 cwd 键原样(读侧双键之外不造第二种键)
      unmapped.push({ key, count });
      continue;
    }
    const target = normalizeWorkspacePath(identity.root);
    if (!target || target === normalized) {
      // 已是仓库根键(主 checkout 直接路径等) → 无需迁移
      continue;
    }
    rows.push({ from: key, to: target, count });
  }
  return { rows, unmapped };
}

/**
 * 执行迁移(默认 dry-run)。`apply=true` 才写库。
 *
 * 写库按旧键分组分页拉 id → 批写(每旧键一批一事务,`migrateL1WorkspaceIds` 内部);
 * 有界性照 re-link 口径:墙钟 + 条数双护栏,剩余留待再次触发。
 */
export async function migrateWorkspaceIdentity(deps: {
  l1: IdentityMigrateStoreFace;
  apply?: boolean;
  dbPath?: string;
  maxRecords?: number;
  timeBudgetMs?: number;
  logger?: { info: (m: string) => void; warn: (m: string) => void };
}): Promise<IdentityMigrateReport> {
  const { l1, logger } = deps;
  const dryRun = deps.apply !== true;
  const maxRecords = Math.max(1, Math.floor(deps.maxRecords ?? 5000));
  const budgetMs = Math.max(1000, Math.floor(deps.timeBudgetMs ?? 120_000));
  const started = Date.now();

  const counts = l1.countL1ByWorkspace();
  const { rows, unmapped } = buildIdentityMapping(counts);
  const report: IdentityMigrateReport = {
    dryRun,
    userVersion: l1.getUserVersion(),
    dbPath: deps.dbPath ?? '',
    mappings: rows,
    toMigrate: rows.reduce((n, r) => n + r.count, 0),
    migrated: 0,
    unmapped,
    notice: dryRun
      ? '干跑:未写库。核对映射表后以 apply=true 重跑;建议先备份库文件(报告含路径与 user_version)。'
      : '已按事务批写;旧值留存于 metadata_json.migrated_from,可按该键反查还原。',
  };
  if (rows.length === 0) {
    logger?.info('[memory] workspace 身份迁移:无待归并旧键(全部已是仓库根键或非 git 目录)');
    return report;
  }

  let budgetUsed = 0;
  for (const row of rows) {
    if (budgetUsed >= maxRecords || Date.now() - started > budgetMs) break;
    let offset = 0;
    for (;;) {
      const take = Math.min(PAGE, maxRecords - budgetUsed);
      if (take <= 0) break;
      const ids = l1.listL1IdsByWorkspace(row.from, take);
      if (ids.length === 0) break;
      if (!dryRun) {
        report.migrated += l1.migrateL1WorkspaceIds(
          ids.map((id) => ({ id, workspaceId: row.to, migratedFrom: row.from })),
        );
      }
      budgetUsed += ids.length;
      offset += ids.length;
      if (ids.length < take || budgetUsed >= maxRecords || Date.now() - started > budgetMs) break;
      if (offset >= row.count) break;
      await yieldLoop(); // 让出事件循环:面板 RPC / 召回优先(照 re-link 口径)
    }
  }
  // 别名缓存语义上应在 apply 后强刷——但存储面在本函数不可见(l1 门面),
  // 由工具接线处(tools/index.ts)在 apply 后调用 `clearScopeAliasCache()`。
  logger?.info(
    `[memory] workspace 身份迁移${dryRun ? '(干跑)' : ''}:映射 ${report.mappings.length} 组`
    + `(覆盖 ${report.toMigrate} 条),保持原样 ${report.unmapped.length} 键,实写 ${report.migrated} 条`,
  );
  return report;
}

/** 双键别名集的存储面版本(供 index.ts 接线,避免 store 反向依赖 sqlite 类型)。 */
export function legacyAliasesFromDistinct(distinctKeys: readonly string[], want: string): string[] {
  return legacyWorkspaceKeysFor(distinctKeys, want);
}
