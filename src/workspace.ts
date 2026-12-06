/**
 * §E 工作区标识解析:从会话上下文取"当前工作区",供存储作用域过滤使用。
 *
 * ## 为什么是 cwd,而不是 `ctx.workspaceRegistry` 的 `WorkspaceId`
 *
 * DSH 宿主**已有**工作区实体(`@deepseek-ai/dsh-workspace`):`Workspace.id` 是
 * 一个 uuid,文档明确写着 *"A generated uuid, never the path: path normalization
 * rewrites paths, and a reference anchor must stay stable."* 看似该用它。但四条理由
 * 决定我们用 **canonical cwd**:
 *
 * 1. **同步可得**。`session.header.cwd` 与 §A 用的 `session.header.parentSession`
 *    是**同一条通路**(`dsh-session` 的 `SessionHeader`,两个字段相邻),
 *    §A 的 spike 已经把这条通路实测过了——零新增风险。而 `WorkspaceId` 要经
 *    `workspaceRegistry.resolveByPath()`,是 **async**。
 * 2. **不能声明 inject**。`workspaceRegistry` 若是硬依赖,宿主缺该服务时**整棵插件树
 *    加载失败**——违反 ADR-0008 条 4。走 `ctx.get()` 宽容路径虽可行,但那就不是
 *    "同步可得"了,退化成异步 + 服务缺失分支。
 * 3. **宿主自己就拿 cwd 当工作区身份**。`Workspace` 的成员判据原文:
 *    *"Membership requires both an id in that account and a session header whose
 *    canonical cwd equals the workspace path."* —— cwd 是宿主认可的身份来源,
 *    不是我们另造的标尺。
 * 4. **uuid 需要一个"已注册"的工作区记录**。消费者不该为了记忆隔离,先要求用户
 *    去宿主里注册工作区。未注册目录在 uuid 方案下**没有 id**,只能整片回落 global,
 *    等于隔离静默失效。
 *
 * ## 已知边界(如实标注,非"待办"而是"选择的代价")
 *
 * 本实现用**字符串归一**(`path.resolve` + Windows 小写),**不解析符号链接**;
 * 宿主 `realpathNormalize()` 走 `fs.realpath`,两者对符号链接拼写不同的同一目录
 * 会给出不同标识。后果是**过度隔离**(同一目录的两种拼写互相看不见),而非泄漏。
 * 取这个方向是因为:拼写差异在实践中罕见(同一会话的 cwd 来自同一来源),
 * 而"过度隔离"至少是安全方向;且 `ctr.realpath` 会**在路径不存在时 reject**,
 * 把一次 fs 失败带进写入与召回主链路,代价高于收益。
 *
 * **另注**:`realpathNormalize` 是 async 且会抛,若要接它必须包 try/catch 并回落——
 * 这属可选精化,已登记为开放项,不在本波做。
 *
 * ## 工作区身份分层(issue #52 / 计划 pm-workspace-identity)
 *
 * 在 cwd 轴之上叠一层可选的 **git 仓库身份**(`workspaceIdentity:'git-common'`):
 * 同一仓库的主 checkout 与其 worktree 归入同一个 `workspace_id`,不同仓库仍隔离。
 * 解析实现全部收在 `repo-identity.ts`(纯文件读、同步、不抛、零子进程,ADR-0009)。
 * **零漂移纪律**:默认 `cwd` 模式下本文件**不碰** `workingDirectory` 服务也不读 fs——
 * 既有部署升级后取值与 0.29.13 逐字一致(需求 5/验收锚点条 3)。服务优先取当前目录
 * (修「移动后陈旧」)属 `git-common` 轴的新行为,由调用方显式传 `opts` 才启用。
 */
import { normScope, normWorkspaceIdentity } from './types.js';
import { normalizeWorkspacePath, resolveRepoIdentity } from './repo-identity.js';

// 归一分母的实现已搬到 repo-identity.ts(避免 workspace ↔ repo-identity 模块环),
// 对外路径保持从本模块具名导出——既有消费方(repo-scope.ts、tests)零改动。
export { normalizeWorkspacePath } from './repo-identity.js';

/** 会话上下文的最小形状(与 `tools/index.ts` 的 `ToolExecLike` 同源,只取 cwd)。 */
export interface WorkspaceExecLike {
  agent?: { session?: { header?: { cwd?: string } } };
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
export function currentCwdOf(ctx: unknown, session: unknown): string | undefined {
  const headerCwd = (session as WorkspaceExecLike['agent'] | undefined)?.session?.header?.cwd ?? (session as { header?: { cwd?: string } } | undefined)?.header?.cwd;
  const headerTrimmed = typeof headerCwd === 'string' && headerCwd.trim() ? headerCwd.trim() : undefined;
  if (headerTrimmed === undefined) return undefined; // 门 2:宁可不隔离,不落宿主默认桶
  try {
    const svc = (ctx as { get?: (name: string) => unknown } | undefined)?.get?.('workingDirectory') as
      | { get?: (session: unknown) => unknown }
      | undefined;
    if (typeof svc?.get === 'function') {
      const v = svc.get(session);
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  } catch {
    // 服务抛(形态异常/宿主内部拒读)→ 静默回落 header,不影响主链路
  }
  return headerTrimmed;
}

/**
 * 在归一 cwd 之上按身份轴派生 `workspace_id`(spec §分层身份 L2)。
 * `git-common` 且解析命中仓库 → 仓库根;其余一律原样返回 cwd(单一回落口径,
 * 绝不造第三种键——findings 风险条 2)。入参必须是**已归一**的 cwd。
 */
function applyRepoIdentity(cwdNorm: string | undefined, identity: unknown): string | undefined {
  if (cwdNorm === undefined) return undefined;
  if (normWorkspaceIdentity(identity) !== 'git-common') return cwdNorm;
  const resolved = resolveRepoIdentity(cwdNorm);
  if (resolved.kind === 'git') {
    // 同源再归一次:common dir 来自 git 写的字面量,拼写可能与 cwd 不同(findings 风险条 3),
    // 必须过同一个归一分母才能与既有键对得上。
    return normalizeWorkspacePath(resolved.root) ?? cwdNorm;
  }
  return cwdNorm;
}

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
export function workspaceIdOf(exec: unknown, opts?: WorkspaceIdOptions): string | undefined {
  const session = (exec as WorkspaceExecLike | undefined)?.agent?.session;
  const useService = opts !== undefined && normWorkspaceIdentity(opts.identity) === 'git-common';
  const cwd = useService
    ? currentCwdOf(opts?.ctx, session)
    : session?.header?.cwd;
  return applyRepoIdentity(normalizeWorkspacePath(cwd), opts?.identity);
}

/**
 * §E 统一的「要不要过滤」判据:配置归一后**不是** `workspace` 时返回 `undefined`,
 * 调用方把它原样传给 `L1SearchOptions.workspaceId` → 走"不过滤"分支。
 *
 * 把判断收在这**一个**函数里,是为了让**零漂移成为结构性保证**:
 * 既有部署(`scope='global'`)在任何调用点都**不可能**意外传进一个工作区标识。
 * 若让每个调用点自己去读 `cfg.scope`,迟早有一处漏判——而漏判的表现是
 * "某条路径悄悄不做隔离",不会有任何报错。
 */
export function scopeFilterOf(cfgScope: unknown, exec: unknown, opts?: WorkspaceIdOptions): string | undefined {
  if (normScope(cfgScope) !== 'workspace') return undefined;
  return workspaceIdOf(exec, opts);
}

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
export function sessionWorkspaceIdOf(ctx: unknown, sessionId: string, opts?: WorkspaceIdOptions): string | undefined {
  try {
    const agents = (ctx as { get?: (name: string) => unknown } | undefined)?.get?.('agents') as
      | { get?: (id: string) => { session?: { header?: { cwd?: string } } } | undefined }
      | undefined;
    const session = agents?.get?.(sessionId)?.session;
    const useService = opts !== undefined && normWorkspaceIdentity(opts.identity) === 'git-common';
    const cwd = useService
      ? currentCwdOf(ctx, session)
      : session?.header?.cwd;
    return applyRepoIdentity(normalizeWorkspacePath(cwd), opts?.identity);
  } catch {
    return undefined;
  }
}

/**
 * 读侧双键的派生器(spec §存量迁移):从库中已有的 `workspace_id` 全集里挑出
 * 「与 `want`(某仓库根键)同仓的 legacy cwd 键」——迁移前按 cwd 写入的记录在
 * 切到 `git-common` 后仍能召回,而不是静默分裂。
 *
 * 纯函数(键计算交给调用方持有的 distinct 查询),容量上限由调用侧钳。
 * 已删除的目录解析不出仓库身份 → 不进别名集(宁缺勿猜,方向同 workspace-relink)。
 */
export function legacyWorkspaceKeysFor(distinctKeys: readonly string[], want: string): string[] {
  const out: string[] = [];
  for (const k of distinctKeys) {
    if (typeof k !== 'string' || k === '' || k === want) continue;
    try {
      const resolved = resolveRepoIdentity(k);
      if (resolved.kind !== 'git') continue;
      if (normalizeWorkspacePath(resolved.root) === want) out.push(k);
    } catch {
      // 单个键解析异常不影响其余别名(回落计数已在 resolve 内部) 
    }
  }
  return out;
}
