export { normalizeWorkspacePath } from './repo-identity.js';
/** 会话上下文的最小形状(与 `tools/index.ts` 的 `ToolExecLike` 同源,只取 cwd)。 */
export interface WorkspaceExecLike {
    agent?: {
        session?: {
            header?: {
                cwd?: string;
            };
        };
    };
}
/**
 * `workspaceIdOf`/`scopeFilterOf`/`sessionWorkspaceIdOf` 的**可选**分层参数。
 * 缺席 = 走 0.29.13 原路(只看 header.cwd,不碰服务、不读 fs)——既有调用方
 * 不传本参数即结构性零漂移。接线方(tools/recall/runner)在装配时传入。
 */
export interface WorkspaceIdOptions {
    /** 插件 ctx(取 `workingDirectory`/`agents` 服务一律走 `ctx.get()` 宽容路径,ADR-0008 条 4)。 */
    ctx?: unknown;
    /** 身份轴原始配置值(非法值经 `normWorkspaceIdentity` 归 `cwd`,不抛)。 */
    identity?: unknown;
}
/**
 * 取会话的**当前目录**(spec §分层身份 L1):优先 `workingDirectory` 服务的
 * `get(session)`(同步),回落 `header.cwd`。
 *
 * 两个安全门:
 * 1. 服务一律 `ctx.get()` + `typeof get === 'function'` 探测——0.1.x 宿主没有该服务
 *    (`79bd3d8da7` 自 0.2.1-alpha.2 起才存在),严禁写进 `inject`;
 * 2. **`header.cwd` 为空时直接判「无目录」**,不信服务返回值——宿主 `get()` 在无投影
 *    记录时回退 `defaultDirectory`(= DSH 启动目录),照单全收会把所有无 cwd 会话
 *    静默归并进启动目录一个桶(findings §4),比不隔离更隐蔽。
 */
export declare function currentCwdOf(ctx: unknown, session: unknown): string | undefined;
/**
 * 从工具执行上下文取当前工作区标识。取不到 → `undefined`(**不隔离**)。
 *
 * 这是 §E 唯一从宿主读工作区的入口——所有调用点共用它,免得某处自己拼
 * `exec.agent.session.header.cwd` 而漏掉归一(那会让两个拼写不同的同一目录
 * 各写各的归属)。
 *
 * `opts` 缺席 = 0.29.13 原路(header.cwd + 归一);`opts.identity='git-common'`
 * 时先经 `currentCwdOf` 取当前目录,再按仓库根归并(issue #52)。
 * `cwd` 档即使传了 opts 也**不碰服务**——需求 5「默认部署零漂移」优先于接线表的
 * 取序描述(移动后陈旧属新轴要修的问题,旧轴行为不动)。
 */
export declare function workspaceIdOf(exec: unknown, opts?: WorkspaceIdOptions): string | undefined;
/**
 * §E 统一的「要不要过滤」判据:配置归一后**不是** `workspace` 时返回 `undefined`,
 * 调用方把它原样传给 `L1SearchOptions.workspaceId` → 走"不过滤"分支。
 *
 * 把判断收在这**一个**函数里,是为了让**零漂移成为结构性保证**:
 * 既有部署(`scope='global'`)在任何调用点都**不可能**意外传进一个工作区标识。
 * 若让每个调用点自己去读 `cfg.scope`,迟早有一处漏判——而漏判的表现是
 * "某条路径悄悄不做隔离",不会有任何报错。
 */
export declare function scopeFilterOf(cfgScope: unknown, exec: unknown, opts?: WorkspaceIdOptions): string | undefined;
/**
 * 按会话 id 解析工作区标识(**写入侧**用:后台蒸馏手上只有 `sessionId`,没有 `exec`)。
 *
 * 走 `ctx.get('agents')` 的**宽容路径**——与 §A 的多级父链解析同一招,
 * 刻意不把它写进 `inject`(声明成硬依赖会让宿主缺该服务时整棵插件树加载失败)。
 * 任何一步拿不到(服务缺失 / agent 不在 / header 无 cwd)→ `undefined` = 不隔离。
 *
 * `opts.identity` 语义与 {@link workspaceIdOf} 同:`cwd`(缺省)逐字原路,
 * `git-common` 时取当前目录再按仓库根归并。
 */
export declare function sessionWorkspaceIdOf(ctx: unknown, sessionId: string, opts?: WorkspaceIdOptions): string | undefined;
/**
 * 读侧双键的派生器(spec §存量迁移):从库中已有的 `workspace_id` 全集里挑出
 * 「与 `want`(某仓库根键)同仓的 legacy cwd 键」——迁移前按 cwd 写入的记录在
 * 切到 `git-common` 后仍能召回,而不是静默分裂。
 *
 * 纯函数(键计算交给调用方持有的 distinct 查询),容量上限由调用侧钳。
 * 已删除的目录解析不出仓库身份 → 不进别名集(宁缺勿猜,方向同 workspace-relink)。
 */
export declare function legacyWorkspaceKeysFor(distinctKeys: readonly string[], want: string): string[];
