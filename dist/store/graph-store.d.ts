import type { DatabaseSync } from 'node:sqlite';
import { type GraphSweepReport } from '../graph/sweep.js';
import type { GraphConceptSearchResult } from '../graph/search.js';
import { buildFullView } from '../graph/preview.js';
import type { GraphPreviewResult } from '../graph/preview.js';
import type { RecordLinksResult } from '../graph/record-links.js';
import type { ExplorerSelection } from '../graph/select.js';
import type { GraphConcept, GraphEdge, GraphNode, GraphNodeSearchResult, GraphProjectionJob, GraphProjectionResult } from '../graph/types.js';
import type { MemoryFamily, MemoryLogger, MemoryRecord } from '../types.js';
/**
 * 图谱**向量路**单条命中。刻意不复用词法路的 `GraphNodeSearchResult`:
 * 那个类型要求 `matchedFields`(命中在哪些字段)与 `matchReason`(中文解释),
 * 而向量检索**没有"命中哪个字段"这个概念**——塞一个空数组进去会违反该类型
 * "无命中不返回、空数组不出现"的既有约定,把两种语义混成一个类型。
 */
export interface GraphNodeVecHit {
    node: GraphNode;
    score: number;
}
/**
 * complete 的写面产出(投影收尾向量补算的唯一输入)。
 *
 * 刻意分两路不合成一个数组:节点与概念是两张表、两套嵌入形态
 * (节点用 currentState,概念用 definition),合并会让每个调用方重做类型判别。
 */
export interface GraphTouched {
    nodes: GraphNode[];
    concepts: GraphConcept[];
}
/** 概念向量命中(与 GraphNodeVecHit 同理:向量无"命中哪个字段"语义)。 */
export interface GraphConceptVecHit {
    concept: GraphConcept;
    score: number;
}
/** claim 的产出:job 元数据 + 本批真实存在的来源记录(已剔除被删者)。 */
export interface GraphClaim {
    job: GraphProjectionJob;
    records: MemoryRecord[];
}
/** complete 的注入缝(测试回滚路径 / 确定性断言用)。 */
export interface CompleteOptions {
    now?: string;
    idFactory?: (prefix: 'node' | 'edge' | 'gfact' | 'gconcept') => string;
}
export declare class GraphStore {
    private db;
    private logger;
    private stmtInsertNode;
    private stmtInsertEdge;
    private stmtInsertConcept;
    /**
     * §F 图谱节点向量列（vec0）。**结构性可选**：维度未定或 vec0 不可用时这三个
     * 语句就是 `undefined`，该路整体 no-op——既不影响图谱的词法检索，也不向上抛。
     */
    private stmtInsertNodeVec?;
    private stmtDeleteNodeVec?;
    private stmtSearchNodeVec?;
    private stmtInsertConceptVec?;
    private stmtDeleteConceptVec?;
    private stmtSearchConceptVec?;
    /**
     * 全图读缓存（2026-11-09 召回延迟修复，PR #34 吸收）：召回路径每轮都调 loadGraph()，
     * 4764 节点 + 12026 边的全量行 + JSON 解析实测 ~0.33s，重复解析同一份数据是纯浪费。
     *
     * 失效条件（两条，缺一不可）：
     *  ① 写侧主动失效：所有写事务经 tx() 提交，COMMIT 后无条件置空（不依赖任何脏标记）；
     *  ② 读侧兜底指纹：命中缓存前比对两表 (COUNT(*), MAX(updated_time))，
     *     防"绕过 tx 的写入"造成永久陈旧。
     * 已知窗口与兜底：updated_time 是 ISO 毫秒串，同一毫秒内的第二次写不会抬高 MAX——
     * 该毫秒级竞态由 ① 覆盖（本进程内的写一律走 tx）。跨进程写入另由 SQLite 的
     * PRAGMA data_version 兜底（别的连接提交事务即递增；本连接写入不变），
     * 所以"外部连接把 updated_time 写成与 MAX 相同"也不会 stale（审查用 stale-probe 实测）。
     * 前置条件仍是 dataDir 单写者（同一记忆库只允许一个 daemon 实例）。
     * 缓存值只读消费：searchGraphNodes / expandHitRecordIds / buildPreview 均不改写节点/边对象。
     */
    private graphCache;
    /** init 是否就绪(未就绪 = 图谱域整体 no-op,不抛错不传染)。 */
    get ready(): boolean;
    /**
     * 建表 + 语句缓存(MemoryDb.initSchema 内调用)。任何一步失败都只告警并保持
     * 未就绪——图谱域整体降级 no-op,检索主链路(L0/L1/FTS/向量)不受影响。
     *
     * @param vec §F 节点向量列的维度(来自 MemoryDb 的**既有**能力探测结果;
     *   缺省/0 = 部署未启用向量 → 该路结构性不存在,不建表也不报错)。
     */
    init(db: DatabaseSync, logger?: MemoryLogger, vec?: {
        dimensions: number;
    }): void;
    /**
     * §F 图谱节点向量列：与 `l1_vec` **同模式**的 vec0 虚拟表——同一个 `vec-utils`
     * 编码、同一种 `float[N] distance_metric=cosine` 声明。
     *
     * **内层 try/catch 是刻意的**（task_34）：vec0 扩展缺失时 `CREATE VIRTUAL TABLE`
     * 会抛。若让它冒到外层，图谱会从"向量路不可用"退化成"**整个图谱域不可用**"——
     * 词法检索、投影、裁决全部陪葬。外层那层 catch 是给"图谱表建不起来"用的，
     * 不该被一个**可选**的向量列触发。
     */
    private prepareNodeVec;
    /** 节点向量路是否可用。未就绪时下方两个方法的调用方**无需分支**——它们自身 no-op。 */
    get nodeVecReady(): boolean;
    /**
     * 写入/覆盖节点向量(先删后插:vec0 不支持 ON CONFLICT)。
     * 未就绪 / 零向量 / 单条失败 → **静默跳过**,绝不抛。
     * @returns 实际写入条数(供调用方记账,不用于控制流)。
     */
    upsertNodeVectors(rows: ReadonlyArray<{
        nodeId: string;
        embedding: Float32Array;
        updatedAt?: string;
    }>): number;
    /** 删除节点向量(节点删/合并时用)。未就绪 no-op。 */
    deleteNodeVectors(nodeIds: readonly string[]): void;
    /**
     * 向量表里现存的节点 id(供清扫做「全表归档残留」清理)。
     * vec0 是虚表、没有 rowid,但 node_id 列可直接 SELECT;未就绪或查询失败一律回空数组
     * ——这条路径只在运维清扫里走,失败不该影响主流程。
     */
    listNodeVectorIds(): string[];
    /**
     * §F 概念向量列(task_13):与 `graph_node_vec` 同模式(vec0 + cosine)、同维度探测、
     * 同一内层 try/catch 纪律——概念向量列失败绝不能把图谱域整体拖停。
     * 表名 graph_concept_vec,主键 concept_id。
     */
    private prepareConceptVec;
    /** 概念向量路是否可用(未就绪时下列方法自身 no-op,调用方无需分支)。 */
    get conceptVecReady(): boolean;
    /** 物理向量表的维度(sqlite_master DDL 里的 float[N]);表不存在返回 null。 */
    private vecDimsOf;
    /**
     * 活切换嵌入源后按新维度重建两张图谱向量表(#80)。与 l1/l0 的 dropVectorTables 同步调用：
     * swapProvider 里 l1_vec 已按新维度重建，图谱表若仍留旧维度，首次向量读写即抛维度不匹配。
     */
    resetVecTables(dimensions: number): void;
    /**
     * 图谱向量覆盖缺口(active/disputed 节点/概念应有行数 vs 向量表实有行数)。
     * 供周期补齐判据：表刚重建/上次嵌入失败时 missing > 0，回填即可补齐。
     */
    vecCoverage(): {
        nodes: {
            expected: number;
            actual: number;
            missing: number;
        };
        concepts: {
            expected: number;
            actual: number;
            missing: number;
        };
    };
    /** 写入/覆盖概念向量(先删后插;未就绪/零向量/单条失败静默跳过,绝不抛)。 */
    upsertConceptVectors(rows: ReadonlyArray<{
        conceptId: string;
        embedding: Float32Array;
        updatedAt?: string;
    }>): number;
    /** 删除概念向量(概念删/归档时用;未就绪 no-op)。 */
    deleteConceptVectors(conceptIds: readonly string[]): void;
    /** 向量检索概念(cosine 距离升序,score = 1 - distance;未就绪返回空数组)。 */
    searchConceptsByVector(embedding: Float32Array, topK: number): GraphConceptVecHit[];
    /**
     * 向量检索节点(按 cosine 距离升序,score = 1 - distance,与 L1 向量路同口径)。
     * 未就绪返回**空数组**——调用方无需判断 `nodeVecReady`,降级是内建的。
     */
    searchNodesByVector(embedding: Float32Array, topK: number): GraphNodeVecHit[];
    /** 插件停机时清空连接引用(dispose 序调用,防悬空引用)。 */
    close(): void;
    /** 统一事务边界(immediate 供 complete 全程持写锁)。 */
    private tx;
    /** 事务内的 upsert 体(upsertTouched 与 complete 共用;调用方负责事务)。 */
    private upsertTouchedInTx;
    /** 全量读图谱(apply scope 与检索的统一入口;图谱量级为可重建投影,百~千级)。 */
    loadGraph(): {
        nodes: GraphNode[];
        edges: GraphEdge[];
        concepts: GraphConcept[];
    };
    /** 事务内的全图读取(complete 用;调用方负责事务)。 */
    private loadGraphInTx;
    /** 单概念详情(独立表点查;未就绪/不存在返 null)。 */
    getConcept(id: string): GraphConcept | null;
    /** 列出 active 概念(可按 category 过滤;prompt 装配与面板用)。 */
    listConcepts(category?: string, limit?: number): GraphConcept[];
    /** 概念词法检索(纯函数 searchGraphConcepts 的存储缝;降级返空不抛)。 */
    searchConcepts(query: string, limit?: number): GraphConceptSearchResult[];
    /**
     * 图谱指纹（缓存失效判据）：两表行数 + 最新 updated_time。
     * 实测 2.3ms/次（4764 节点 / 12026 边），换掉 ~330ms 的全量解析。
     * 可靠性依据：upsert 语句一律写 excluded.updated_time，归档/恢复/状态变更也都带
     * updated_time = now，删行改变 COUNT；故任何内容变更都会改变指纹（同毫秒竞态见
     * graphCache 注释，由写事务置空覆盖）。
     */
    private graphFingerprint;
    /**
     * 关系词邻接表复用：默认路径(asOf 缺省)缓存到 graphCache 上一次装载结果里；
     * asOf 回放路径每次都按当时成立的边重建（回放组合不固定，缓存没有收益）。
     */
    private relationAdjacency;
    /**
     * 读路缓存预热（可选加速；中断/异常都不影响正确性——冷路径照常现场分词）。
     *
     * 为什么需要：fresh 进程第一次召回要现场分词全图（4764 节点 × 6 字段 + 12026 边，
     * 实测 ~2.9s）。这里**后台分片**预填分词缓存与关系词邻接表。
     *
     * 时序契约（issue #39，0.26.67 起）：
     * - 入口无条件先让出一个宏任务——本方法即使被调用方在 `apply()` 同步段直接起跑，
     *   也不会抢跑（loadGraph/邻接表/分词全部位于首个宏任务让出之后），这是 store 层不变量。
     * - 节点分词按**时间预算切片**（budgetMs，默认 16ms），逐节点动态截止——节点 facts 体积
     *   不均，固定节点数切片实测长尾单片 1,050ms（0.26.66，128 节点/片）。
     * - 片间用 `setTimeout(gapMs)`（宏任务，定时器/I/O/宿主事件可穿插）而**非 setImmediate**——
     *   检查相位紧贴贴跑会饿死定时器，正是 issue #39 的阻塞机制之一。
     * 注意：切片之间能处理宿主事件，但**不能消除抢占**——首条消息若落在预热期间，
     * turn→step 最多排队一个预算片（≤~16ms 级，改前 2.5–3.1s）。
     * 与检索语义零关系：查询侧仍逐节点按内容签名校验，预热只填缓存。
     * 已知残留上界：单节点 nodeTokenEntry（jieba 同步分词）超预算不可切片，极端大节点
     * 单片仍可能超 16ms——较 0.26.66 已收敛一个量级。
     */
    warmSearchCache(aborted?: () => boolean, opts?: {
        budgetMs?: number;
        gapMs?: number;
    }): Promise<{
        nodes: number;
        edges: number;
    }>;
    /** 事务内按 id 装载 L1 记录(claim 与 complete 共用;调用方负责事务)。 */
    private loadRecordsInTx;
    /** 单节点详情(expand 用;不存在/未就绪返回 null)。 */
    getNode(id: string): GraphNode | null;
    /** 与某节点相连的 active 边(expand 用;悬挂 id 返回空数组,不解析不抛)。 */
    edgesOf(nodeId: string): GraphEdge[];
    /**
     * 图谱检索(纯函数 searchGraphNodes 的存储缝;可选族过滤)。
     * families 非空时只返回本族衍生的节点(档位隔离;无族信息节点一律不可见——
     * 宁可漏不可串)。降级/异常返回空数组。
     */
    searchNodes(query: string, limit: number, families?: readonly MemoryFamily[]): GraphNodeSearchResult[];
    /**
     * §D 第 3 路存储缝(回链记录 id 序;graphLane 直接消费):词法命中 ∪ 路内向量种子
     * → 1-hop 边扩展 → 保序去重的 L1 记录 id 序列。
     *
     * - **向量种子是路内并集、不是新路**:embedding 由调用方传入(装配层惰性查
     *   l1.embedText;未就绪/失败传 undefined = 纯词法路,与旧 searchNodes+直连回链
     *   逐位一致);并集不占 RRF 路数名额,"未接线 = 恰为 2 路"不变量不动;
     * - **种子序**:词法命中在前、向量种子追加在后(RRF 用 rank,顺序即权重),
     *   同节点去重;向量种子同样过 visible 族集与 active|disputed 状态闸(宁可漏不可串);
     * - **1-hop 邻居不按族预筛**:来源记录的跨族由 graphLane 尾部记录级 family/scope
     *   双闸兜底(与本路既有纪律同源);
     * - 降级(db 未就绪/空图)返回空数组,不抛。
     *
     * 返回记录 id 而非 hits 是刻意的:回链/扩展属于读路径细节,路侧只需排名序列。
     */
    searchLaneRecords(query: string, embedding: Float32Array | undefined, limit: number, families?: readonly MemoryFamily[]): readonly string[];
    /**
     * 面板图谱预览存储缝(契约 `dsh-memory/graph-preview` 的数据源):
     * loadGraph 一次 + job 计数(pending/running/failed 未定项与全量分母)传入纯函数。
     * 降级(db 未就绪)返**全零结构**不抛——预览是展示面,永不拖垮端点。
     * mode==='full' 时响应附 `full` 轻量块;**缺省时该键缺席**(可选键零漂移纪律,
     * 不是 undefined 占位——消费方 `'full' in res` 与 JSON 形状双判据都干净)。
     * `agingOf`/`sourceOf` 仅在 mode==='full' 时生效(星图亮度与出处通道):本层不认识 L1,
     * 由端点层查来源记录后注入判据(nodeId → aging | null / 场景名 | null)。
     * `fullCaps` 同为 full 块专用:请求侧上限(2D 力导 500/1200)递到 buildFullView,
     * 缺省一律沿用 GRAPH_PREVIEW_FULL_*——端点层已钳过范围,本层不重复裁决。
     */
    buildPreview(seedId?: string, mode?: 'full', agingOf?: (id: string) => number | null, sourceOf?: (id: string) => string | null, hallOf?: (id: string) => string | null, fullCaps?: {
        nodeCap?: number;
        edgeCap?: number;
    }): GraphPreviewResult & {
        full?: ReturnType<typeof buildFullView>;
    };
    /**
     * 节点 → 存活来源记录的最新时间 + 主场景标签 + Wing（生活域）归属。
     * `graph-preview(mode:'full')` 老化/出处/hall 三条展示通道的数据源（一次扫描供三通道）：
     *   - `ms`：最新存活来源的 `updated_time`（老化属于记录不属于投影节点，端点层据此算 agingWeight）；
     *   - `scene`：来源记录中出现最多的非空 `scene_name`（provenance fallback：人物实体靠场景回溯“在哪提到的”，
     *     如“字节Code M岗位”；无场景则 null，不猜）。B 方案（投影期落库 context）上线后本项退为兜底。
     *   - `hall`：来源记录 `metadata.hall` 的**众数**（单值口径，实测 1591 节点仅 6.4% 跨 hall）；
     *     同票按 `WING_CATALOG` 词表序取先（确定性 tie-break），非法值（不在八维 + general 内）不计票
     *     （`isWingId` 校验，`metadata-validators.ts`）；无合法票则 null。
     * 入表判据：ms / scene / hall **任一有值**即入表（hall 通道引入无时间戳但有归属的行）；
     * 全空不入表。降级返空表不抛。
     */
    sourceMeta(): Map<string, {
        ms: number | null;
        scene: string | null;
        hall: string | null;
    }>;
    /**
     * 投影作业三档计数(预览与记忆库视图共用同一分母)。
     * db 未就绪或计数失败一律回零并 warn——计数是展示面,不值得拖垮端点。
     */
    private jobCounts;
    /**
     * 记忆库视图存储缝(契约 `dsh-memory/record-links` 的图侧数据源)。
     *
     * **一次 `loadGraph()` 供三算**(种子榜 / 元素选择 / 关联反查):三者必须看到
     * 同一份图,否则会出现“画布上有这个节点、关联清单里查不到”或反之——那比慢
     * 一点严重点。记录侧(UiRecord 装配与取代链)在 stats 端点层做,本方法不碰 l1 表。
     */
    buildExplorer(recordId?: string, opts?: {
        hops?: number;
        limit?: number;
    }): {
        preview: GraphPreviewResult;
        view: ExplorerSelection;
        links: RecordLinksResult;
    };
    /**
     * 清理历史 dead 作业行（纯审计痕迹删除，不影响已重入队的记录）。
     * olderThanMs: 只删早于 now-olderThanMs 的；缺省删全部 dead。
     */
    cleanupDead(olderThanMs?: number): number;
    private newJobId;
    /**
     * 投影入队(按 GRAPH_JOB_BATCH 分片成多个 job;去重下推 SQL):
     * 已有在途 mapping(pending/running/failed 退避中)或已按当前版本完成投影的
     * 记录跳过。返回实际新建的 job 数。
     */
    queueGraphProjection(recordIds: readonly string[], priority: number, sessionId?: string): number;
    /**
     * 入队的详细形态(与 `queueGraphProjection` 同一实现,只是把新建 job id 也交出来):
     * `memory_reproject` 工具面需要 `{queued, jobIds}` 回报,而既有调用方只数 created——
     * 两个返回形状共享一份去重/分片逻辑,不漂移。
     */
    private queueGraphProjectionDetailed;
    /**
     * 强制重投(计划 expiry-tiering R10 冻结契约 · 先行刀):
     * 抹掉 `graph_projected_records` 里这些记录的"已按当前版本投过"凭证,再按
     * 新蒸馏优先级入队——绕开 `projector_version` 的永久跳过,让"改了 L1 → 图谱跟随"
     * 有一条不依赖重启/周期 sweep 的纠正通道。
     *
     * **不动在途 `graph_job_records` 映射**(与上游 task_7.5 字面的一处刻意偏差,
     * 理由记入写面计划 findings):claim 在认领时才现读 L1 记录,在途 job 天然投的是
     * **改后**内容;若把映射一并删掉,同一次调用稍后再来一次就会绕过 PK 去重,
     * 堆出内容重叠的双 job——保留映射才是"重复调用不堆重 job"的构造性保证。
     *
     * 幂等:在途有 job → blocked 集吸收,`created=0`;job 已完成 → 凭证刚被
     * `complete` 写回,本方法再删再投,是合法的新重投而非堆积。
     */
    forceReprojectRecord(recordIds: readonly string[], sessionId?: string): {
        queued: number;
        jobIds: string[];
    };
    /**
     * 只抹“已投影”凭证，**不排队**（issue #16 关闭期防护）。
     *
     * 关闭期写路径不入队，但记录内容已经变了；而 `graph_projected_records` 只按
     * `record_id + projector_version` 记账、**不记内容版本** —— 不抹掉的话，重开后
     * `queueMissing` 会认为“这条投过了”而永不补，图谱就永久陈旧（只能靠人工
     * `memory_reproject`）。
     *
     * 不在这里入队：关闭期入队会造成“投了永不泵”的陈旧队列（与 `reprojectGraph`
     * 关闭时回零同源），重开时由 `queueMissing` 统一补。
     */
    invalidateProjected(recordIds: readonly string[]): void;
    /**
     * 确定性边提案落库面(graph-write-plane R4 兜底支路):把"工具传入的显式边提案"
     * 当作一次确定性投影输入,经 `applyGraphProjection` **纯函数**校验后在同一事务内
     * 写回——不是裸 UPDATE graph_edges:validSources 硬校验、同 (from,relation) 换目标
     * 闭旧边的确定性支路、来源并集封顶,全部复用既有守门代码(R5 不变量由它保证)。
     *
     * 提案形态:两端节点按现有 name/type 重提(消歧合并会命中现有节点,不新铸实体),
     * 边 (from → to, relation) 携调用方给的 sourceRecordIds。claim 同款现读 L1:
     * allowedRecordIds = 命中的来源记录集,未命中的 id 会被纯函数整条拒掉(返回
     * ok:false, reason='dropped')——工具面传的"非现存 L1"在这里撞上硬校验,而非静默落库。
     */
    applyRelationProposal(opts: {
        fromNodeId: string;
        toNodeId: string;
        relation: string;
        sourceRecordIds: readonly string[];
        now?: string;
    }): {
        ok: boolean;
        reason?: string;
        closedEdgeIds: string[];
        edgeIds: string[];
        touchedNodeIds: string[];
    };
    /**
     * 记录被物理删除后，把两张**索引表**里指向它的行一并抹掉。
     *
     * 为什么必需（F19）：`graph_projected_records` 之前全仓**只增不减**。记录行删了而投影行还在，
     * 就留下两类静默问题：① 投影进度表里挂着一批查不到主人的 record_id；② 从快照**恢复**回来的
     * 记录因为投影行已存在而被当成“已投影”，**永远不会重投影**（检索图里就这么缺一条，不报错）。
     *
     * 只删索引行，**不动图节点/边**：节点是跨记录聚合出来的事实，归图自己的生命周期管。
     * 失败只 warn 并返回已删数——清理的既成事实不应被旁路索引拖挂。
     *
     * @param ids - 已被物理删除的记录 id。
     * @returns 从投影表删掉的行数。
     */
    forgetRecords(ids: readonly string[]): number;
    /**
     * 取下一个可执行 job 并置 running(attempts +1):只认当前 projectorVersion,
     * attempts 封顶与退避窗口在 WHERE 里过滤;来源全缺失 → job 判 dead 返 null
     * (不可重试不抛)。部分缺失时 job 收缩到真实存在的记录子集。
     */
    claimNext(): GraphClaim | null;
    /**
     * 下一次图谱泵应该被唤醒的时刻(#81):与 `claimNext()` 同一 WHERE。
     * - 有可立即认领的行(pending,或 failed 且 next_attempt_at IS NULL/<=now)→ 返回 `now`;
     * - 否则只剩 failed 退避中的行 → 返回 `MIN(next_attempt_at)`;
     * - 无候选行(空队列 / 仅 dead / attempts 已封顶)→ `null`。
     * 只读,不改状态;查询失败按无候选(null)处理,不影响主流程。
     */
    nextWakeAt(now?: number): number | null;
    /**
     * 提交投影结果(单事务,BEGIN IMMEDIATE):读全图 scope → 纯函数 apply(硬
     * 校验)→ 写回 touched 行 → job 置 completed + 登记已投影记录 + 放掉 mapping。
     * job 非 running 态(已完成/已 dead/已回收)一律幂等 no-op;任何一步抛错整体
     * 回滚,不留半写。
     *
     * 返回 touched 节点中 active/disputed 的那批(写面向量收尾的输入,G-vec 缺陷修):
     * 调用方只关心"哪些节点刚被写活",向量补算失败不回滚投影——返回值不参与控制流。
     */
    complete(jobId: string, result: GraphProjectionResult, opts?: CompleteOptions): GraphTouched;
    /**
     * 投影失败收尾:attempts 已在 claim 时 +1——根据错误分类选不同封顶:
     * - 永久错误(校验/解析):attempts >= GRAPH_JOB_MAX_ATTEMPTS(3) → dead
     * - 瞬态错误(aborted/timeout/网络):attempts >= GRAPH_JOB_TRANSIENT_MAX_ATTEMPTS(6) → dead
     * dead 放掉 mapping(允许下次 backfill 重新入队);未封顶转 failed + 指数退避。
     */
    fail(jobId: string, error: string, opts?: {
        transient?: boolean;
    }): void;
    /** 启动回收:上次进程退出时卡在 running 的 job 放回 pending(dispose 缝不永久卡批)。 */
    recoverRunning(): number;
    /** 最近 job 列表(诊断/面板用;未就绪返回空)。 */
    listJobs(limit?: number): GraphProjectionJob[];
    /**
     * 存量补投影:从未投影(当前版本)且无在途 mapping 的 L1 记录里按创建时间
     * 升序取最多 limit 条分片入队(优先级 GRAPH_PRIORITY_BACKFILL,恒低于新蒸馏)。
     * 返回新建 job 数。
     */
    queueMissing(limit: number): number;
    /**
     * 尚未投影（当前版本）且无在途 mapping 的 L1 条数。
     *
     * 面板“首次开启投影大概要花多少”的分母（issue #16）：本方法必须与 `queueMissing`
     * 用**同一段 WHERE** —— 两处口径一旦分叉，面板报的数字就不是实际会被拉起的量。
     * 只读聚合，不写库。
     */
    countMissing(): number;
    /**
     * 删除传播(L1 批量删除后的惰性墓碑):来源在 L1 已全部不存在的 active/disputed
     * 节点与边标 archived(保留行,expand 可见墓碑)。挂在 MemoryDb.deleteL1Batch
     * 之后;按 L1 存活集判定(而非本次删除集合),跨多次删除与历史孤儿一并收敛。
     */
    markSourcesDeleted(deletedIds: readonly string[]): void;
    /**
     * 退场传播(计划 expiry-tiering R9 冻结契约 · 先行刀):软删/取代后的图谱
     * 来源活性重算清扫。
     *
     * 与 `markSourcesDeleted` 的分野:那边判"来源 row 是否还活着",对软删(主表行
     * 一直在)结构性失效;这边判"来源是否全部处于**退场态**"——即
     * `classifyValidity` ∈ {superseded, retired}。退场判据单源在 validity 层,
     * 本方不再自写一份 valid_to/marker 比较(写面计划约束 §4)。
     *
     * 重算式 sweep(不是逐条事件改写):每次按当前 L1 全量判定候选节点/边,
     * 双向收敛——
     * - active/disputed 且来源全部退场(含 row 消失)→ `archived` 墓碑(保留行,
     *   expand 可见,与物理删传播同落库形态);
     * - archived 且来源全部复活(row 存在且非退场态)→ 回 `active`(restore 的回药;
     *   被物理删清空来源的永不满 足此条,不会误复活)。
     *
     * `changedIds` 只作早退与诊断日志的口径,不参与判定(判定面 = 全图来源集)。
     */
    markSourcesRetired(changedIds: readonly string[]): void;
    /**
     * §C 矛盾冻结:把图谱的 `disputed` 状态**同步**到给定冲突集。
     *
     * 为什么是"同步"而不是"标记":裁决会**撤销**争议。只做单向标记的话,
     * 一对已被人工裁决的对,其节点会永远停在 `disputed`——那是**派生投影在说谎**。
     * 图谱是本仓库反复确认的 L1 **派生投影**,派生字段就必须**由当前事实重算**,
     * 而不是靠一串增量事件累积(后者一旦漏一次就永久跑偏)。
     *
     * 判据(与 {@link markSourcesDeleted} 方向相反:那边问"来源是否**全部**消失",
     * 这边问"来源是否**命中**冲突集",命中一条即存疑):
     * - `active` 且来源命中冲突集 → `disputed`
     * - `disputed` 且来源**不**命中冲突集 → 复原为 `active`
     * - `archived` 墓碑两边都不动(墓碑是删除传播的产物,与争议无关)
     *
     * @returns 本次标记 / 复原的节点数。
     */
    syncDisputed(disputedRecordIds: readonly string[]): {
        marked: number;
        cleared: number;
    };
    /**
     * 重建前的规模读数(v0.26.58 A 刀的 `rebuild_preview`:只读,供人确认要清掉多少)。
     * 六表行数一次取齐;表缺失/异常各自回零,不影响其余。
     */
    countsForRebuild(): {
        nodes: number;
        edges: number;
        concepts: number;
        jobs: number;
        projected: number;
    };
    /**
     * 存量清扫的存储缝(v0.26.58 B 刀):单事务内 load 全图 → 纯函数
     * {@link sweepStockGraph} → 写回 touched/archived 行,并删掉归档节点的向量行。
     *
     * 为什么必须删向量:`searchNodesByVector` 走 vec0 KNN 命中后**只查节点存在、不看
     * 状态**(概念路 `searchConceptsByVector` 有状态闸,节点路缺——两路口径分叉的真缺陷,
     * 见 v0.26.58 修复),留着向量行,归档节点仍会被召回注入捞回来,清扫就白做。
     *
     * 与 complete() 同规:LLM 与嵌入永不进事务缝;本方法纯 SQL,幂等(再跑一次无命中)。
     *
     * @param dryRun - 只算不改(默认 true):返回同一份报告供人先看规模,确认后再落库。
     * @param now - ISO 时间戳,缺省取当前时间。
     * @returns 清扫报告(节点/概念计数与 id 清单)。
     */
    sweepStock(opts?: {
        dryRun?: boolean;
        now?: string;
    }): GraphSweepReport;
    /**
     * 图谱级重置(v0.26.58 A 刀):六张图谱域表 + 两张向量表清空,再由调用方
     * 走 `queueMissing` 从 L1 全量重投。**只作废派生投影,不碰 l1_records**。
     *
     * 为什么需要单独一个方法:`resetAll()` 的既有语义是「L1 全库重建时顺带作废」,
     * 调用点只有 `clearL1()`;图谱侧需要一条不动事实源的重建通道(spec §G「图谱可
     * drop 重造」的操作化)。向量表也在这里清:rebuild 后逐批投影会经
     * `writeNodeVectorsAfterComplete` 补回,留着旧行反而会让归档/消失的 id 被召回。
     *
     * @returns 清理前各表的行数(诊断留痕;失败返回全零并已 warn)。
     */
    resetGraphOnly(): {
        nodes: number;
        edges: number;
        concepts: number;
        jobs: number;
        projected: number;
    };
    /** 清空全部图谱数据(L1 重建时调用——图谱是 L1 的投影,记录清空即图谱作废)。 */
    resetAll(): void;
}
