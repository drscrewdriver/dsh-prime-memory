import type { GraphEdge, GraphNode, GraphNodeType } from './types.js';
export interface GraphSeedNode {
    id: string;
    name: string;
    type: GraphNodeType;
    /** active 边双向计数(两端都可见才计入,与 degreeMaps 同口径)。 */
    degree: number;
    /** 其中因果边(constraints.GRAPH_CAUSAL_RELATIONS)计数。 */
    causalDegree: number;
}
export interface GraphSeedNeighbor {
    id: string;
    name: string;
    type: GraphNodeType;
    /** 该条边的关系词(平行多边各占一条,标注各画各的)。 */
    relation: string;
    causal: boolean;
}
export interface GraphSeedView {
    node: GraphSeedNode;
    /** 因果边优先→邻居度数降序→updatedAt 新先→id 升序;长度 ≤ neighborLimit。 */
    neighbors: GraphSeedNeighbor[];
    /** 邻居超上限被截断的标记(UI 画 "+n" 角标)。 */
    truncated: boolean;
}
export interface GraphPreviewStats {
    nodes: number;
    edges: number;
    causalEdges: number;
    /** 未定投影 job 数(pending/running/failed),>0 → UI "构建中 x/y"。 */
    pendingJobs: number;
    /** 全量 job 数(分母)。 */
    jobsTotal: number;
    /** 永久失败(dead)作业数,可选(零漂移先例);>0 → UI 拆三档。 */
    deadJobs?: number;
}
export interface GraphPreviewResult {
    seeds: GraphSeedView[];
    stats: GraphPreviewStats;
}
export interface PreviewOpts {
    /** 给定即只展开该节点为唯一中心(悬挂/不可见 → 空 seeds,不抛)。 */
    seedId?: string;
    seedLimit?: number;
    neighborLimit?: number;
    pendingJobs?: number;
    jobsTotal?: number;
    deadJobs?: number;
    /**
     * 尚未投影的 L1 条数（issue #16）：面板“首次开启投影大概要花多少”的分母。
     * 与 `queueMissing` 同一 WHERE，见 `GraphStore.countMissing`。
     */
    missing?: number;
}
/** S-2:邻接统计——active 边且两端都可见才计度(双向)。 */
export interface DegreeMaps {
    degree: Map<string, number>;
    causal: Map<string, number>;
}
export declare function degreeMaps(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): DegreeMaps;
/**
 * S-3/S-4:预览主函数。
 * - seedId 视图:直接展开该节点(跳过挑选);不可见/悬挂 → 空 seeds。
 * - 榜单视图:score = degree + causal×WEIGHT;同分链 causal→sources→updatedAt→id↑;
 *   候选落入已选种子的"自身∪邻居"覆盖集则跳过(相邻合并,画布片不重复);
 *   孤立节点(度 0)不入榜——画布只有中心一个点没有信息量。
 */
export declare function buildGraphPreview(nodes: readonly GraphNode[], edges: readonly GraphEdge[], opts?: PreviewOpts): GraphPreviewResult;
/** 全图节点轻量项（星图渲染只需这三字段，facts/sources 不下发——带宽与隐私面同步收紧）。 */
export interface FullViewNode {
    id: string;
    name: string;
    type: GraphNodeType;
    /**
     * 老化权重（0.5~1，与 UiRecord.agingWeight 同定义域）——3D 星图亮度通道的数据源。
     * **可选键零漂移**：缺省（衰减关闭/无存活来源/调用方未注入 resolver）时该键**缺席**，
     * 不是 undefined 占位——既有形状断言测试（三键）继续成立，老消费方 JSON 形状不变。
     */
    aging?: number;
    /**
     * 出处标签（provenance fallback）：来源记录的主场景名，如“字节Code M岗位”——
     * 人物实体靠它回溯“在哪提到的”。同为可选键零漂移：无场景/未注入 resolver 时键缺席。
     */
    source?: string;
    /**
     * Wing（生活域粗分类，八维 + general 兜底）：来源记录 metadata.hall 的众数——
     * 3D 星图 hall 视角（聚类轴 + 自选高亮）的数据源。同 aging/source 口径：
     * **可选键零漂移**——无归属/未注入 resolver 时该键**缺席**，不是 undefined 占位。
     */
    hall?: string;
}
/** 全图边轻量项（causal 由单源词表判出，渲染侧不再抄词表）。 */
export interface FullViewEdge {
    from: string;
    to: string;
    relation: string;
    causal: boolean;
}
export interface GraphFullView {
    nodes: FullViewNode[];
    edges: FullViewEdge[];
    /** 任一维触顶即 true（截断标记而非硬拒；渲染侧可据此提示"仅画部分"）。 */
    truncated: boolean;
}
export interface FullViewCaps {
    nodeCap?: number;
    edgeCap?: number;
    /**
     * 节点老化解析器（nodeId → aging | null）：由端点层查 L1 来源记录后注入，
     * 本纯函数**不查库**。判据在调用方：节点无自己的老化——老化属于记录，
     * 节点取全部存活来源中**最新**那条的 agingWeight（任一来源还新鲜，实体就不该显得旧）。
     */
    agingOf?: (id: string) => number | null;
    /**
     * 出处解析器（nodeId → 场景名 | null）：同 agingOf 一样由端点层查来源记录后注入，
     * 本纯函数不查库。B 方案（投影期落库 context）上线后本项退为兜底。
     */
    sourceOf?: (id: string) => string | null;
    /**
     * Wing 解析器（nodeId → hall id | null）：由端点层查来源记录 metadata.hall 众数后注入，
     * 与 agingOf/sourceOf 同构——本纯函数**不查库**。null = 无归属（八维视角落 general 兜底）。
     */
    hallOf?: (id: string) => string | null;
}
/**
 * 全图星图数据块（纯函数，不查库）：可见节点轻量投影 × active 边，
 * 双上限截断。**触顶即代表性打样**：沿用与种子榜同源的 `rankByImportance` 取 Top-K
 * （行序砍尾会把陈旧叶节点留在图上，与权威判据不一致）。
 * **顺序纪律**：采样只决定“选谁”不改“怎么排”——选出后按原 visibleNodes 行序还原再下发
 * （客户端 seed-layout 星点坐标依赖入参序，用打分序会使同节点集出不同图）。
 * 悬挂边（端点之一被剔/不可见）在截断前剔除——星图上不画悬空线。
 */
export declare function buildFullView(nodes: readonly GraphNode[], edges: readonly GraphEdge[], caps?: FullViewCaps): GraphFullView;
