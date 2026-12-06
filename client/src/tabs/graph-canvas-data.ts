/**
 * 全图星图的纯数据层(GraphCanvas.tsx 的可测面):度数/半径/伪随机/G6 数据装配。
 *
 * 拆层理由(遵循 conflicts-view.ts 先例):纯函数放 .ts 才能被 vitest(node 环境)直接
 * 导入单测——留在 .tsx 里会连带加载 @antv/g6 与 JSX 运行时,测试环境得先有 DOM。
 *
 * 确定性口径(契约 R6):同节点集 → 同初始坐标、同星点、同 PRNG 播种,
 * 一切散列走 FNV-1a(跨引擎稳定),不碰 Math.random。
 */
import type { GraphPreviewResponse } from '../../../src/contract.js';
import { seedPositions } from './graph-seed-layout.js';

export type GraphFull = NonNullable<GraphPreviewResponse['full']>;

/** 标签显示宽度预算(半角单位):≥20 英文字符可见、≥10 CJK 可见。
 *  旧版写死 8 字——英文实体名(如 “dsh-prime-memory”)整个被…掉,
 *  只有悬浮 tooltip 才能看全称;而用户要求“不悬浮也能读”。 */
export const LABEL_WIDTH_BUDGET = 20;

/**
 * 按显示宽度截断(CJK=2 单位、latin=1 单位)。
 * 超预算时截并加…，不超则原样返回。
 */
export function clipByWidth(name: string, budget: number = LABEL_WIDTH_BUDGET): string {
  let w = 0;
  for (let i = 0; i < name.length; i++) {
    const cw = name.charCodeAt(i) > 0x7f ? 2 : 1;
    if (w + cw > budget) return `${name.slice(0, i)}\u2026`;
    w += cw;
  }
  return name;
}
/** 星点条数(纯装饰层;再多会拖 DOM,再少不像星空)。 */
export const STAR_COUNT = 90;

/** 2D ego 聚焦的默认跳数：与 3D 同心壳同源（EGO_HOPS_MAX），两端“看到多大邻域”必须一致。 */
export const EGO_SUBGRAPH_HOPS = 3;
/** 2D ego 子图节点软上限：与服务端 graph-ego-subgraph 同量级（hub 三跳可爆千级，触顶即截并标记）。 */
export const EGO_SUBGRAPH_CAP = 400;

// ── 星空化性能判定（纯函数层单源，渲染/面板层只消费不重算）──────────────

/** 默认 ego 判定的节点阈值：≥400 时全图动画成本进入不可接受区（与 EGO_SUBGRAPH_CAP 同值不同源，语义是"一屏可动画规模"）。 */
export const DEFAULT_EGO_NODE_THRESHOLD = 400;
/** 渲染减法阈值：边数超过 → 不画边标签（取代旧 GraphCanvas 本地 LABEL_ALL_EDGES_MAX=220 的一档判定，判据升级为三档）。 */
export const EDGE_LABEL_MAX = 220;
/** 边标签中间档上限：(EDGE_LABEL_MAX, GRAPH_STYLED_EDGE_MAX] 只标因果边，再超全不标。 */
export const GRAPH_STYLED_EDGE_MAX = 1000;
/** 箭头阈值：节点数超过 → 不画箭头（方向语义由 ego 详情清单兜底）。 */
export const ARROW_NODE_MAX = 400;
/** 拖拽策略阈值：节点数超过 → 不启用 force 拖拽（drag-element-force 每次拖拽都会重加热整图模拟）。 */
export const FORCE_DRAG_NODE_MAX = 400;

/** 方案3：进 Tab 默认视图判定——大图默认落 ego 邻域态，全图降级为显式切换（纯函数，GraphTab 消费）。 */
export function defaultViewFor(nodeCount: number): 'full' | 'ego' {
  return nodeCount >= DEFAULT_EGO_NODE_THRESHOLD ? 'ego' : 'full';
}

/** 方案4：边标签模式——'all'（≤220 边全标）/ 'causal'（中间档仅因果边，维持现行为）/ 'none'（>1000 边全不标）。 */
export function edgeLabelMode(edgeCount: number): 'all' | 'causal' | 'none' {
  return edgeCount <= EDGE_LABEL_MAX ? 'all' : edgeCount <= GRAPH_STYLED_EDGE_MAX ? 'causal' : 'none';
}

/** 方案4：是否画箭头（节点数 ≤ ARROW_NODE_MAX 才画）。 */
export function showArrows(nodeCount: number): boolean {
  return nodeCount <= ARROW_NODE_MAX;
}

/** 方案5：是否启用 force 拖拽（钉位）——节点数 ≤ FORCE_DRAG_NODE_MAX 才启用。 */
export function allowForceDrag(nodeCount: number): boolean {
  return nodeCount <= FORCE_DRAG_NODE_MAX;
}

/**
 * 2D 力导全图请求上限（服务端 `graph-preview` 的 `fullNodeCap`）：服务端默认 1500 是
 * **静态渲染口径**（3D 记忆海用它刚好），而力导首帧是 animation:false 下的同步阻塞计算，
 * 1500 节点即秒级冻结——按「可动画规模」取（与 EGO_SUBGRAPH_CAP 同量级留余量）。
 * 与服务端 GRAPH_PREVIEW_2D_NODES 同值；3D 侧不传此参，继续拿默认 1500。
 */
export const FULL_FORCE_NODE_CAP = 500;
/** 2D 力导全图边上限（与服务端 GRAPH_PREVIEW_2D_EDGES 同值）。 */
export const FULL_FORCE_EDGE_CAP = 1200;

/** 节点标签 LOD 阈值：全图态只给度数 ≥ 此值的星点写名（hub 优先可见）。 */
export const FULL_LABEL_MIN_DEGREE = 6;

/**
 * 方案6（打样叠加）：节点标签 LOD——ego 态全标（≤400 可承受），全图态只标高度数 hub。
 * 低度星点隐名后仍靠 hover 气泡读全名（tips 不走本判据），读感不丢但每帧 fillText 数量降一个量级。
 */
export function shouldLabelNode(degree: number, isEgo: boolean): boolean {
  return isEgo || degree >= FULL_LABEL_MIN_DEGREE;
}

// ── 缩放分档 LOD（第三轮：拉近收拢到骨架、拉远看全貌）──────────────

/** 缩放档位：far=拉远看全貌（全点、只标枢纽）；near=中景；deep=近景看结构（只留骨架、标签几乎全标）。 */
export type ZoomBand = 'far' | 'near' | 'deep';

/** 进 near 档的 zoom 下限（**绝对 zoom**：全图态首屏恒为 1——`autoFit:'center'` 只居中不缩放——故 1.2 起算“用户在主动拉近”）。 */
export const ZOOM_BAND_NEAR = 1.2;
/** 进 deep 档的 zoom 下限。 */
export const ZOOM_BAND_DEEP = 2.2;

/**
 * 各档最低可见度数：低于此值的节点整体隐去（其悬挂边同隐）——近景重绘基数随档下降。
 * 阈值量级故意低于标签阈值（元素生死 vs 写不写名），且判据用 induced 度（采样后子图度）。
 */
export const ZOOM_CULL_MIN_DEGREE: Record<ZoomBand, number> = { far: 0, near: 2, deep: 3 };
/** 各档最低写名度数：随拉近逐级放宽（far 只标 hub；deep 档骨架已收拢，几乎全标）。 */
export const ZOOM_LABEL_MIN_DEGREE: Record<ZoomBand, number> = { far: FULL_LABEL_MIN_DEGREE, near: 2, deep: 1 };

/** 首屏聚焦门槛：节点数 ≥ 此值的全图不再“一屏全装”（小图本就装得下，强行聚焦是倒退）。 */
export const INITIAL_FOCAL_MIN_NODES = 120;
/** 大图首屏缩放：刻意落在 near 档（必须 ≥ ZOOM_BAND_NEAR，否则首屏仍在 far 档平铺全图）。 */
export const INITIAL_FOCAL_ZOOM = 1.8;

/** 缩放→档位判定（纯函数）：非有限值/≤0 一律保守落 far（首屏与异常态不丢元素）。 */
export function zoomBandOf(zoom: number): ZoomBand {
  if (!Number.isFinite(zoom) || zoom <= 0) return 'far';
  if (zoom >= ZOOM_BAND_DEEP) return 'deep';
  if (zoom >= ZOOM_BAND_NEAR) return 'near';
  return 'far';
}

/** 本档下该节点是否可见（far 档恒真——拉远就是把关系少的对象铺开看全貌）。 */
export function nodeVisibleForBand(degree: number, band: ZoomBand): boolean {
  return degree >= ZOOM_CULL_MIN_DEGREE[band];
}

/** 本档的写名度数门槛（渲染层标签回调逐档读它，不自己定数字）。 */
export function labelMinDegreeForBand(band: ZoomBand): number {
  return ZOOM_LABEL_MIN_DEGREE[band];
}

/** 首屏焦点：induced 度数最高者，同分由 id 升序兜底（确定性——同节点集恒同焦点）。 */
export function focalNodeIdOf(nodes: readonly { id: string; degree: number }[]): string | undefined {
  let best: string | undefined;
  let bestDeg = -1;
  for (const n of nodes) {
    if (n.degree > bestDeg || (n.degree === bestDeg && best !== undefined && n.id < best)) {
      best = n.id;
      bestDeg = n.degree;
    }
  }
  return best;
}

// ── 分批补显（第四轮：首屏只画核心，边缘按时间轴缓缓长出）──────

/** 首批（随首帧直接在场）元素数：盖住焦点与其周围枢纽，其余分批补。 */
export const REVEAL_FIRST_BATCH = 60;
/** 后续每批补显的元素数。 */
export const REVEAL_BATCH_SIZE = 45;
/** 批间隔（ms）：500 点约 10 批≈1.5s 铺完，不靠手势触发。 */
export const REVEAL_BATCH_MS = 150;
/**
 * true = 走 G6 'fade' 逐帧淡入（默认 duration 1000ms）。
 * 默认关：百级元素并发跟帧改 opacity 会把第一轮杀掉的“逐帧重绘”请回来，
 * 分批瞬切（每批一次 draw）在视觉上已是“缓缓长出”。留作实测可开开关。
 */
export const REVEAL_FADE = false;

/**
 * 由近及远的补显序：离焦点距离升序 → 度数降序 → id 升序（确定性，同入参恒同序）。
 * 坐标取**装配期 seed 坐标**：力导只在扇区内做局部微调，且这避开“布局坐标何时回写”的时机耦合。
 */
export function revealOrderOf(
  nodes: readonly { id: string; degree: number; x: number; y: number }[],
  focalId: string | undefined,
): string[] {
  const focal = focalId === undefined ? undefined : nodes.find((n) => n.id === focalId);
  const fx = focal?.x ?? 0;
  const fy = focal?.y ?? 0;
  return nodes
    .slice()
    .sort((a, b) => {
      const da = (a.x - fx) ** 2 + (a.y - fy) ** 2;
      const db = (b.x - fx) ** 2 + (b.y - fy) ** 2;
      if (da !== db) return da - db;
      if (a.degree !== b.degree) return b.degree - a.degree;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((n) => n.id);
}

/**
 * 把补显序切成批次：首批 REVEAL_FIRST_BATCH，其后每批 REVEAL_BATCH_SIZE。
 * 元素数 ≤ 首批容量时只返一批（等于不拆批，首批即全量）。
 */
export function revealBatchesOf(order: readonly string[]): string[][] {
  if (order.length <= REVEAL_FIRST_BATCH) return order.length > 0 ? [order.slice()] : [];
  const out: string[][] = [order.slice(0, REVEAL_FIRST_BATCH)];
  for (let i = REVEAL_FIRST_BATCH; i < order.length; i += REVEAL_BATCH_SIZE) {
    out.push(order.slice(i, i + REVEAL_BATCH_SIZE));
  }
  return out;
}

/**
 * 2D 图的 ego 子集（纯函数）：从 root 沿无向边 BFS ≤hops 跳，只留可达节点与两端都入选的边。
 *
 * 为什么在客户端算而不是再发一次请求：full 块已在手（2D 侧请求上限 500 节点），百级邻域扫描
 * 零成本；且与当前画布元素集天然同源——服务端 ego 端点吃全图，可能包含被截断
 * 预算排除的节点，两套判据对不齐会出现“子图里有根却没有邻居”。
 * 确定性：同输入同输出（BFS 发现序 + 邻接表按边入参序），无 Math.random。
 */
export function egoSubgraph(
  full: GraphFull,
  rootId: string,
  hops: number = EGO_SUBGRAPH_HOPS,
  cap: number = EGO_SUBGRAPH_CAP,
): GraphFull {
  const byId = new Map(full.nodes.map((n) => [n.id, n]));
  const root = byId.get(rootId);
  if (!root) return { nodes: [], edges: [], truncated: false };
  // 无向邻接表（重复边保留不影响 BFS）。
  const adj = new Map<string, string[]>();
  for (const e of full.edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }
  const depth = new Map<string, number>([[rootId, 0]]);
  const order: string[] = [rootId];
  let cutByCap = false;
  for (let i = 0; i < order.length; i++) {
    const cur = order[i]!;
    const d = depth.get(cur)!;
    if (d >= hops) continue;
    for (const nb of adj.get(cur) ?? []) {
      if (depth.has(nb)) continue;
      if (order.length >= cap) {
        cutByCap = true;
        break;
      }
      depth.set(nb, d + 1);
      order.push(nb);
    }
  }
  const keep = new Set(order);
  return {
    nodes: order.map((id) => byId.get(id)!),
    edges: full.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    truncated: full.truncated || cutByCap,
  };
}
/** 星点半径/透明度钳制区间(视觉下限:再小就看不见;上限:再大就成光斑)。 */
const STAR_R_MIN = 0.12;
const STAR_O_MIN = 0.12;

/** 度数 → 半径 3~7px,sqrt 压缩(hub 线性放大会吞掉整屏)。 */
export function radiusForDegree(deg: number): number {
  const r = 3 + Math.sqrt(Math.max(0, deg)) * 1.6;
  return Math.round(Math.min(7, r) * 10) / 10;
}

/** FNV-1a 32bit(与 graph-seed-layout 同式:跨引擎确定性,不依赖 Math.random)。 */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32:可播种 PRNG,喂给 d3-force 的 randomSource(同图同收敛形)。 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

/** full 边表 → 节点度数(active 边两端各计一次;与服务端 degreeMaps 同判据)。 */
export function degreeMapOf(full: GraphFull): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of full.edges) {
    m.set(e.from, (m.get(e.from) ?? 0) + 1);
    m.set(e.to, (m.get(e.to) ?? 0) + 1);
  }
  return m;
}

/** 节点集指纹(id 拼接):星点与 PRNG 的共同种子源。 */
export function nodeKeyOf(full: GraphFull): string {
  return full.nodes.map((n) => n.id).join('|');
}

/** 喂给 G6 的边条目（用 type 别名而非 interface：G6 EdgeData 带索引签名，只有别名能隐式匹配）。 */
export type CanvasEdge = {
  id: string;
  source: string;
  target: string;
  data: { relation: string; causal: boolean };
  /** 同对节点多边时逐条改曲线并错开偏移（默认 line 会把它们画成完全重合的一条）。 */
  type?: 'quadratic';
  /** visibility：分批补显/缩放换档时未入场或被节隐的边标 hidden，免得留悬空线。 */
  style?: { curveOffset?: number; visibility?: 'visible' | 'hidden' };
};

/**
 * full 块 → G6 数据：节点带 type 扇区初始坐标（同图同开局），边带 causal 标记。
 * 坐标原点 (0,0) = 世界中心，取景由渲染层 autoFit 负责；度数在此一次性算好塞进 data，
 * 渲染层样式回调只读不算（样式函数每帧都跑，别在里面做聚合）。
 *
 * 平行边处理：同一对节点可以有多条关系（服务端按边下发），直线会把它们叠成一条、
 * 两个关系词也重在一个中点——按出现序给第 2 条起交替弯向两侧并逐条加大偏移。
 */
export function toGraphData(full: GraphFull, width: number, height: number): {
  nodes: Array<{ id: string; data: { name: string; type: string; degree: number }; style: { x: number; y: number; visibility?: 'visible' | 'hidden' } }>;
  edges: CanvasEdge[];
} {
  const deg = degreeMapOf(full);
  const seeds = seedPositions(
    full.nodes.map((n) => ({ id: n.id, type: n.type })),
    width,
    height,
  );
  const pos = new Map(seeds.map((s) => [s.id, s]));
  const seen = new Map<string, number>();
  const edges: CanvasEdge[] = full.edges.map((e, i) => {
    const key = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const base: CanvasEdge = {
      id: `e${i}-${e.from}-${e.to}`,
      source: e.from,
      target: e.to,
      data: { relation: e.relation, causal: e.causal },
    };
    if (nth === 0) return base; // 首条保持直线
    // 第 2 条起弯开：±30、±60……两侧交替，不互遮
    const mag = 30 * Math.ceil(nth / 2);
    base.type = 'quadratic';
    base.style = { curveOffset: nth % 2 === 1 ? mag : -mag };
    return base;
  });
  return {
    nodes: full.nodes.map((n) => ({
      id: n.id,
      data: { name: n.name, type: n.type, degree: deg.get(n.id) ?? 0 },
      style: { x: pos.get(n.id)?.x ?? 0, y: pos.get(n.id)?.y ?? 0 },
    })),
    edges,
  };
}

export interface Star {
  x: number;
  y: number;
  r: number;
  o: number;
}

/** 星点背层:确定性伪随机点阵(同节点集恒同图),用 viewBox 100×100 百分比坐标。 */
export function starField(seedKey: string): Star[] {
  const rnd = seededRandom(hash32(seedKey));
  const out: Star[] = [];
  for (let i = 0; i < STAR_COUNT; i++) {
    out.push({
      x: Math.round(rnd() * 1000) / 10,
      y: Math.round(rnd() * 1000) / 10,
      r: Math.round((STAR_R_MIN + rnd() * 0.28) * 100) / 100,
      o: Math.round((STAR_O_MIN + rnd() * 0.3) * 100) / 100,
    });
  }
  return out;
}
