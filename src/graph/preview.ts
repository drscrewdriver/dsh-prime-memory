/**
 * 面板图谱预览(读路径纯函数):种子推荐榜 + 指定节点邻域展开。
 *
 * 定位:图谱投影三表的"值得画哪些片"视图筛选,不查库、不落库、无 I/O——
 * job 计数(pendingJobs/jobsTotal)由存储缝(graph-store.buildPreview)传入。
 * 起点推荐有实证底座(2026-10-20 装机审计):关系全落规范词表、因果边 ~24%,
 * 故 score 以 active 度数为主键、因果边加权——纯 top 度会漏"因→果"链。
 *
 * 判据与检索同源(search.ts):候选 = active|disputed 节点 × active 边;
 * 确定性 = 同输入两次调用逐位一致(同分裁决链落到 id 升序兜底)。
 */
import { GRAPH_AGING_CULL_FLOOR, GRAPH_CAUSAL_RELATIONS, isGraphNodeVisible } from './constraints.js';
import {
  GRAPH_PREVIEW_CAUSAL_WEIGHT,
  GRAPH_PREVIEW_FULL_EDGES,
  GRAPH_PREVIEW_FULL_NODES,
  GRAPH_PREVIEW_NEIGHBORS,
  GRAPH_PREVIEW_SEEDS,
} from './types.js';
import type { GraphEdge, GraphNode, GraphNodeType } from './types.js';

const CAUSAL_SET: ReadonlySet<string> = new Set<string>(GRAPH_CAUSAL_RELATIONS);

/** 预览的节点可见性(与检索候选集同式):引用单源判据,不在此处重抄。 */
const visible = isGraphNodeVisible;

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

export function degreeMaps(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): DegreeMaps {
  const candidate = new Set<string>(nodes.filter(visible).map((n) => n.id));
  const degree = new Map<string, number>();
  const causal = new Map<string, number>();
  for (const e of edges) {
    if (e.status !== 'active') continue;
    if (!candidate.has(e.fromNodeId) || !candidate.has(e.toNodeId)) continue;
    const isCausal = CAUSAL_SET.has(e.relation);
    for (const id of [e.fromNodeId, e.toNodeId]) {
      degree.set(id, (degree.get(id) ?? 0) + 1);
      if (isCausal) causal.set(id, (causal.get(id) ?? 0) + 1);
    }
  }
  return { degree, causal };
}

/** 打样/榜单共用排序项：score 与因果度预先算好，比较器内不再查表（避免排序期间 Map 漂移）。 */
interface RankedNode {
  n: GraphNode;
  /** score = active 度 + 因果度×WEIGHT。 */
  score: number;
  /** 其中因果边数（同分裁决链第二轴）。 */
  causalDeg: number;
}

/**
 * 重要性榜（种子推荐与全图打样共用的**唯一真源**）：
 * 打分 `score = degree + causal×GRAPH_PREVIEW_CAUSAL_WEIGHT`，同分裁决链
 * `score↓→causal↓→sources↓→updatedAt 新先→id↑`——确定性落到 id 兜底，无随机/时间外源。
 * 两处调用方必须走本函数，不得各抄一份比较器（漂移即判据不一致）。
 */
function rankByImportance(nodes: readonly GraphNode[], dm: DegreeMaps): RankedNode[] {
  return nodes
    .map((n): RankedNode => {
      const causalDeg = dm.causal.get(n.id) ?? 0;
      return { n, causalDeg, score: (dm.degree.get(n.id) ?? 0) + causalDeg * GRAPH_PREVIEW_CAUSAL_WEIGHT };
    })
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      if (a.causalDeg !== b.causalDeg) return b.causalDeg - a.causalDeg;
      const sa = a.n.sourceRecordIds.length;
      const sb = b.n.sourceRecordIds.length;
      if (sa !== sb) return sb - sa;
      if (a.n.updatedAt !== b.n.updatedAt) return a.n.updatedAt < b.n.updatedAt ? 1 : -1;
      return a.n.id < b.n.id ? -1 : 1;
    });
}

/** 种子卡装配:邻居条目 + 因果优先排序 + 截断。 */
function seedView(
  center: GraphNode,
  edges: readonly GraphEdge[],
  byId: Map<string, GraphNode>,
  dm: DegreeMaps,
  neighborLimit: number,
): GraphSeedView {
  const list: Array<GraphSeedNeighbor & { _deg: number; _upd: string }> = [];
  for (const e of edges) {
    if (e.status !== 'active') continue;
    let otherId: string | undefined;
    if (e.fromNodeId === center.id) otherId = e.toNodeId;
    else if (e.toNodeId === center.id) otherId = e.fromNodeId;
    else continue;
    const o = byId.get(otherId);
    if (!o || !visible(o)) continue;
    list.push({
      id: o.id,
      name: o.name,
      type: o.type,
      relation: e.relation,
      causal: CAUSAL_SET.has(e.relation),
      _deg: dm.degree.get(o.id) ?? 0,
      _upd: o.updatedAt,
    });
  }
  list.sort((a, b) => {
    if (a.causal !== b.causal) return a.causal ? -1 : 1;
    if (a._deg !== b._deg) return b._deg - a._deg;
    if (a._upd !== b._upd) return a._upd < b._upd ? -1 : 1; // updatedAt 新(大)先
    return a.id < b.id ? -1 : 1;
  });
  const truncated = list.length > neighborLimit;
  return {
    node: {
      id: center.id,
      name: center.name,
      type: center.type,
      degree: dm.degree.get(center.id) ?? 0,
      causalDegree: dm.causal.get(center.id) ?? 0,
    },
    neighbors: list.slice(0, neighborLimit).map(({ _deg, _upd, ...view }) => view),
    truncated,
  };
}

/**
 * S-3/S-4:预览主函数。
 * - seedId 视图:直接展开该节点(跳过挑选);不可见/悬挂 → 空 seeds。
 * - 榜单视图:score = degree + causal×WEIGHT;同分链 causal→sources→updatedAt→id↑;
 *   候选落入已选种子的"自身∪邻居"覆盖集则跳过(相邻合并,画布片不重复);
 *   孤立节点(度 0)不入榜——画布只有中心一个点没有信息量。
 */
export function buildGraphPreview(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  opts: PreviewOpts = {},
): GraphPreviewResult {
  const byId = new Map<string, GraphNode>(nodes.map((n) => [n.id, n]));
  const dm = degreeMaps(nodes, edges);
  const visNodes = nodes.filter(visible);
  const visEdges = edges.filter((e) => e.status === 'active');
  const stats: GraphPreviewStats = {
    nodes: visNodes.length,
    edges: visEdges.length,
    causalEdges: visEdges.filter((e) => CAUSAL_SET.has(e.relation)).length,
    pendingJobs: opts.pendingJobs ?? 0,
    jobsTotal: opts.jobsTotal ?? 0,
    ...(opts.deadJobs != null && opts.deadJobs > 0 ? { deadJobs: opts.deadJobs } : {}),
    // 零漂移：为 0 时不写键（旧消费方拿到的形状与改前逐字一致）。
    ...(opts.missing != null && opts.missing > 0 ? { missing: opts.missing } : {}),
  };
  const seedLimit = Math.min(Math.max(Math.floor(opts.seedLimit ?? GRAPH_PREVIEW_SEEDS), 1), 20);
  const neighborLimit = Math.min(Math.max(Math.floor(opts.neighborLimit ?? GRAPH_PREVIEW_NEIGHBORS), 1), 40);

  if (opts.seedId !== undefined) {
    const target = byId.get(opts.seedId);
    if (!target || !visible(target)) return { seeds: [], stats };
    return { seeds: [seedView(target, edges, byId, dm, neighborLimit)], stats };
  }

  const scored = rankByImportance(visNodes, dm);

  const picked: GraphNode[] = [];
  const covered = new Set<string>();
  for (const { n, score } of scored) {
    if (picked.length >= seedLimit) break;
    if (score === 0) continue; // 孤立点不入榜(score 单调降,continue 等价于提前结束)
    if (covered.has(n.id)) continue; // 相邻合并:已被前一种子的邻域覆盖
    picked.push(n);
    covered.add(n.id);
    for (const e of visEdges) {
      if (e.fromNodeId === n.id) covered.add(e.toNodeId);
      else if (e.toNodeId === n.id) covered.add(e.fromNodeId);
    }
  }
  return {
    seeds: picked.map((n) => seedView(n, edges, byId, dm, neighborLimit)),
    stats,
  };
}

// ============================
// 全图星图轻量块（mode:'full'）
// ============================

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
export function buildFullView(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  caps: FullViewCaps = {},
): GraphFullView {
  const nodeCap = Math.max(1, Math.floor(caps.nodeCap ?? GRAPH_PREVIEW_FULL_NODES));
  const edgeCap = Math.max(1, Math.floor(caps.edgeCap ?? GRAPH_PREVIEW_FULL_EDGES));
  // 老化剔除线（仅当注入 agingOf 时生效）：aging < 0.2 的节点及其悬挂边不渲染。
  // aging=null（衰减关/无存活来源）不剔——不能因为拿不到数值就把节点删掉。
  const cullByAging = caps.agingOf !== undefined;
  const visibleNodes = nodes.filter((n) => {
    if (!visible(n)) return false;
    if (!cullByAging) return true;
    const a = caps.agingOf!(n.id);
    return a == null || a >= GRAPH_AGING_CULL_FLOOR;
  });
  // 代表性打样：先打分排序取 Top-K，再按原行序还原输出集（确定性同 rankByImportance）。
  const dm = degreeMaps(nodes, edges);
  const ranked = rankByImportance(visibleNodes, dm);
  const nodesTruncated = ranked.length > nodeCap;
  const picked = new Set<string>(ranked.slice(0, nodeCap).map((r) => r.n.id));
  const drawn = visibleNodes.filter((n) => picked.has(n.id));
  const keep = new Set<string>(drawn.map((n) => n.id));
  const outEdges: FullViewEdge[] = [];
  let edgesTruncated = false;
  for (const e of edges) {
    if (e.status !== 'active') continue;
    if (!keep.has(e.fromNodeId) || !keep.has(e.toNodeId)) continue;
    if (outEdges.length >= edgeCap) {
      edgesTruncated = true;
      break;
    }
    outEdges.push({ from: e.fromNodeId, to: e.toNodeId, relation: e.relation, causal: CAUSAL_SET.has(e.relation) });
  }
  return {
    nodes: drawn.map((n) => {
      const base: FullViewNode = { id: n.id, name: n.name, type: n.type };
      // 有值才挂键（可选键零漂移：null/无 resolver → 键缺席，老消费方看到的形状不变）。
      const aging = caps.agingOf?.(n.id) ?? null;
      if (aging != null) base.aging = aging;
      const source = caps.sourceOf?.(n.id) ?? null;
      if (source != null) base.source = source;
      // 有值才挂键（可选键零漂移：null/无 resolver → 键缺席，老消费方看到的形状不变）。
      const hall = caps.hallOf?.(n.id) ?? null;
      if (hall != null) base.hall = hall;
      return base;
    }),
    edges: outEdges,
    truncated: nodesTruncated || edgesTruncated,
  };
}
