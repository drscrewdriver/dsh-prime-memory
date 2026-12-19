/**
 * Tab 内「全图星图」渲染层(G6 v5 声明式装配):星点背层 + canvas 图 + 两级气泡。
 *
 * 只装配不查数:数据由 GraphTab 传入(服务端 `mode:'full'` 已做可见性过滤与双上限截断),
 * 物理与交互全交给 G6(`d3-force` + behaviors)。
 *
 * 两级气泡设计(取代 G6 内置 tooltip)：
 * - L1（悬浮触发）：实体名 + 类型 + 关系数 + 「详情」按钮
 * - L2（点击详情）：展开实体元数据(facts/别名/状态) + 来源记录(type/name/date)
 * 气泡是绝对定位的 React overlay div，不受 G6 canvas 内部事件影响，
 * 鼠标移入气泡时取消隐藏计时器(桥接)。
 *
 * ⚙️ canvas 渲染不吃 CSS 变量：G6 里必须先 getComputedStyle 解成实色。
 */
import { tr } from '../i18n.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Graph } from '@antv/g6';
import type { EdgeData, NodeData } from '@antv/g6';
import {
  allowForceDrag,
  clipByWidth,
  edgeLabelMode,
  focalNodeIdOf,
  hash32,
  INITIAL_FOCAL_MIN_NODES,
  INITIAL_FOCAL_ZOOM,
  labelMinDegreeForBand,
  nodeKeyOf,
  nodeVisibleForBand,
  radiusForDegree,
  REVEAL_BATCH_MS,
  REVEAL_FADE,
  seededRandom,
  shouldLabelNode,
  showArrows,
  starField,
  toGraphData,
  revealBatchesOf,
  revealOrderOf,
  zoomBandOf,
  type GraphFull,
  type ZoomBand,
} from './graph-canvas-data.js';

/** type → 既有图表系列令牌(与 GraphTab 径向卡同源七色)。 */
const TYPE_TOKENS: Record<string, string> = {
  person: '--dsh-mem-chart-1',
  project: '--dsh-mem-chart-2',
  organization: '--dsh-mem-chart-3',
  tool: '--dsh-mem-chart-4',
  place: '--dsh-mem-chart-5',
  activity: '--dsh-mem-chart-6',
  concept: '--dsh-mem-chart-7',
};
/** 未知 type 兜底(生产不该出现:apply 校验超集即丢弃)。 */
const FALLBACK_TOKEN = '--dsh-mem-chart-8';
/** 解析不到 CSS 变量时的最后兜底(面板样式还没挂上,别把整图画崩)。 */
const FALLBACK_COLOR = '#8a8f98';
/** 画布高度:面板宽度不固定,高度钉死避免 Tab 切换时布局跳动。 */
const CANVAS_H = 460;

/** CSS 变量 → 实色(插件自注入的 theme 样式在容器上生效,读计算值即可)。 */
function resolveColor(host: HTMLElement, token: string): string {
  const v = getComputedStyle(host).getPropertyValue(token).trim();
  return v.length > 0 ? v : FALLBACK_COLOR;
}

export function GraphCanvas(props: {
  full: GraphFull;
  onPick: (id: string) => void;
  /** 起点强调（邻域态用：更大一圈 + 描边 + 粗体名，一眼看出从哪长出来）。 */
  emphasisId?: string;
  /** 取景：全图居中即可，子图小、需 fit 到画面内。 */
  fit?: 'center' | 'view';
  /** 画布高度（全图给宽景，子图可以矮一点留出详情区；'fill' 则在 flex 父容器内撑满）。 */
  height?: number | 'fill';
}) {
  const { full, emphasisId, fit = 'center', height: canvasH = CANVAS_H } = props;
  const fillMode = canvasH === 'fill';
  const realH = fillMode ? CANVAS_H : (canvasH as number);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pickRef = useRef(props.onPick);
  pickRef.current = props.onPick;
  /** emphasisId 用 ref 读取，不进主 effect deps——否则每次点击都销毁重建 G6 + 重跑力导（“炸拓扑”）。 */
  const emphasisRef = useRef(emphasisId);
  emphasisRef.current = emphasisId;
  const graphRef = useRef<InstanceType<typeof Graph> | null>(null);

  // ── 悬浮气泡状态 ──────────────────────────────────────────
  /** 悬浮信息(id + 容器内坐标)；null=不显示。 */
  const [hovered, setHovered] = useState<{ id: string; x: number; y: number } | null>(null);
  /** 桥接计时器：鼠标从节点移向气泡时不立即隐藏。 */
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const nodeKey = useMemo(() => nodeKeyOf(full), [full]);
  const stars = useMemo(() => starField(nodeKey), [nodeKey]);

  /** 气泡 L1 数据源(组件级,渲染层与 effect 内事件共用)。 */
  const tips = useMemo(() => {
    const m = new Map<string, { title: string; sub: string }>();
    const nameById = new Map(full.nodes.map((n) => [n.id, n.name]));
    for (const n of full.nodes) {
      m.set(n.id, {
        title: n.name,
        sub: tr("类型 {p1} · 关系数 {p2}", { p1: n.type, p2: n.id === emphasisId ? tr("(起点)") : '' }),
      });
    }
    // 度数从 full.edges 算(与 toGraphData 同判据)
    const degMap = new Map<string, number>();
    for (const e of full.edges) {
      degMap.set(e.from, (degMap.get(e.from) ?? 0) + 1);
      degMap.set(e.to, (degMap.get(e.to) ?? 0) + 1);
    }
    for (const n of full.nodes) {
      const t = m.get(n.id);
      if (t) t.sub = tr("类型 {p1} · 关系数 {p2}{p3}", { p1: n.type, p2: degMap.get(n.id) ?? 0, p3: n.id === emphasisId ? tr("· 当前起点") : '' });
    }
    for (const e of full.edges) {
      const eid = `${e.from}\x00${e.to}\x00${e.relation}`;
      m.set(eid, {
        title: e.relation,
        sub: `${nameById.get(e.from) ?? e.from} → ${nameById.get(e.to) ?? e.to}${e.causal ? tr("· 因果边") : ''}`,
      });
    }
    return m;
  }, [full, emphasisId]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const width = host.clientWidth || 640;
    const height = host.clientHeight || realH;

    const color = (type: string) => resolveColor(host, TYPE_TOKENS[type] ?? FALLBACK_TOKEN);
    const edgeColor = resolveColor(host, '--dsh-mem-border-strong');
    const causalColor = resolveColor(host, '--dsh-mem-accent');
    const textColor = resolveColor(host, '--dsh-mem-text-2');
    const dimColor = resolveColor(host, '--dsh-mem-text-3');
    const bgColor = resolveColor(host, '--dsh-mem-bg-card');
    const strongColor = resolveColor(host, '--dsh-mem-text-1');
    /** 渲染减法三判据（单源在 graph-canvas-data 纯函数层，.tsx 不残留裸阈值）。 */
    const labelMode = edgeLabelMode(full.edges.length);
    const arrows = showArrows(full.nodes.length);
    const forceDrag = allowForceDrag(full.nodes.length);
    /** 邻域态判定：复用取景参数（ego 传 fit:'view'、全图 'center'），不新增 prop。 */
    const isEgo = fit === 'view';
    /** 起点强调与否看它（邻域子图里靠强调圈区分中心）。 */
    const isSeed = (d: { id?: string }): boolean => emphasisRef.current !== undefined && d.id === emphasisRef.current;

    const data = toGraphData(full, width, height);

    /**
     * 当前缩放档位（全图态专用）：labelText 回调每次 draw 重求值时读它，
     * 因此换档只需一次批量可见性 + 一次 draw，不重建元素也不重跑布局。
     */
    let band: ZoomBand = 'far';

    /**
     * 分批补显：首帧只让首批核心在场，边缘对象由时间轴分批带出——
     * 不靠手势触发，也不为了“装下全部”把画面自动缩小。
     * 最终可见 = 已入场 AND 当前档允许（entered 与 band 两个独立轴）。
     */
    const shouldReveal = !isEgo && full.nodes.length >= INITIAL_FOCAL_MIN_NODES;
    const revealFocal = focalNodeIdOf(data.nodes.map((n) => ({ id: n.id, degree: n.data.degree })));
    const revealBatches = shouldReveal
      ? revealBatchesOf(revealOrderOf(
          data.nodes.map((n) => ({ id: n.id, degree: n.data.degree, x: n.style.x, y: n.style.y })),
          revealFocal,
        ))
      : [];
    const entered = new Set<string>(shouldReveal ? revealBatches[0] ?? [] : data.nodes.map((n) => n.id));
    if (shouldReveal) {
      // 未入场的元素在**装配数据里就标 hidden**：否则首帧仍画满五百点再收起，等于白画一遍。
      for (const n of data.nodes) {
        if (!entered.has(n.id)) n.style.visibility = 'hidden';
      }
      for (const e of data.edges) {
        if (!entered.has(e.source) || !entered.has(e.target)) {
          (e.style ??= {}).visibility = 'hidden';
        }
      }
    }
    /** 补显定时器：cleanup 必清，否则切 Tab 后仍在给已销毁实例排任务。 */
    const revealTimers: ReturnType<typeof setTimeout>[] = [];

    const graph = new Graph({
      container: host,
      width,
      height,
      autoFit: fit === 'view' ? { type: 'view' } : { type: 'center' },
      zoomRange: [0.3, 3],
      data,
      node: {
        style: {
          // G6 的 size 是直径不是半径（按半径给值会把节点缩成针尖、箭头反而盖过点）
          size: (d: NodeData) => (radiusForDegree(Number(d.data?.degree ?? 0)) + (isSeed(d) ? 3 : 0)) * 2,
          fill: (d: NodeData) => color(String(d.data?.type ?? '')),
          fillOpacity: 0.9,
          stroke: (d: NodeData) => (isSeed(d) ? strongColor : 'transparent'),
          lineWidth: (d: NodeData) => (isSeed(d) ? 2.5 : 0),
          labelText: (d: NodeData) =>
            // 节点标签 LOD：ego 态（≤400 精读面）全标不参与分档；
            // 全图态按缩放档阈值——far 只标 hub，拉近逐级放宽到几乎全标。
            (isEgo
              ? shouldLabelNode(Number(d.data?.degree ?? 0), true)
              : Number(d.data?.degree ?? 0) >= labelMinDegreeForBand(band))
              ? clipByWidth(String(d.data?.name ?? ''))
              : '',
          labelFill: textColor,
          labelFontSize: 10,
          labelFontWeight: (d: NodeData) => (isSeed(d) ? 'bold' : 'normal'),
          labelPlacement: 'bottom',
          labelOffsetY: 2,
        },
        // hover-activate 的点亮/暗化两态:激活者加光环,其余整体压暗
        state: {
          active: { halo: true, haloStroke: causalColor, haloLineWidth: 6, haloStrokeOpacity: 0.25, fillOpacity: 1 },
          inactive: { fillOpacity: 0.12, labelOpacity: 0.15 },
        },
      },
      edge: {
        style: {
          stroke: (d: EdgeData) => (d.data?.causal ? causalColor : edgeColor),
          lineWidth: (d: EdgeData) => (d.data?.causal ? 1.8 : 1),
          strokeOpacity: 0.5,
          labelText: (d: EdgeData) =>
            labelMode === 'none'
              ? ''
              : labelMode === 'all' || d.data?.causal
                ? String(d.data?.relation ?? '')
                : '',
          labelFill: (d: EdgeData) => (d.data?.causal ? causalColor : dimColor),
          labelFontSize: 9,
          // 字底垫一块半透背景:否则字压在弹簧线上、星点上一律读不出
          labelBackground: true,
          labelBackgroundFill: bgColor,
          labelBackgroundOpacity: 0.78,
          labelBackgroundRadius: 3,
          // 方向语义靠箭头；大图（>ARROW_NODE_MAX 节点）不画——每条边的箭头多边形都是逐帧成本。
          // 不画时一并省略 endArrow* 子属性（v5 对 false 下子属性行为不明，展开掉更干净）。
          // (v5 的 endArrow 不接受回调形态,按展平属性逐项给值;显式 size 不被线宽放大)
          endArrow: arrows,
          ...(arrows
            ? {
                endArrowType: 'vee',
                endArrowSize: (d: EdgeData) => (d.data?.causal ? 7 : 4),
                endArrowFill: (d: EdgeData) => (d.data?.causal ? causalColor : edgeColor),
                endArrowStrokeOpacity: (d: EdgeData) => (d.data?.causal ? 1 : 0.55),
              }
            : {}),
        },
        state: {
          active: { strokeOpacity: 1, lineWidth: 2.4, labelFill: causalColor, labelFontSize: 11 },
          inactive: { strokeOpacity: 0.06, labelOpacity: 0 },
        },
      },
      layout: {
        type: 'd3-force',
        // 星空化：几何冻结——300 轮同步收敛后只画一帧，不再逐 tick 重绘。
        // 旧版 animated/alphaMin 的“持续漂浮”思路是把物理模拟耦到视图帧上，主因即在此；
        // 动效若要补回应走 CSS transform 合成器层，不再碰这里（findings 教训锚点）。
        animation: false,
        iterations: 300,
        // 收敛品质参数保留：animation:false 下 d3 仍按这些跑完 300 轮再出图
        // ——alphaMin 停摆线、alphaDecay 冷却、velocityDecay 阻尼（与漂浮版同源）。
        alphaMin: 0.012,
        alphaDecay: 0.028,
        velocityDecay: 0.55,
        link: { distance: 90, strength: 0.6 },
        collide: { radius: 14, strength: 0.8 },
        manyBody: { strength: -60 },
        center: { x: 0, y: 0 },
        randomSource: seededRandom(hash32(nodeKey)),
      },
      behaviors: [
        'drag-canvas',
        // #75：G6 的 zoom-canvas 默认 trigger=[]（只按库默认绑滚轮）；显式列出 pinch 才会
        // 绑定双指缩放，手机触屏可用。
        { type: 'zoom-canvas', trigger: ['pinch', 'wheel'] },
        // 钉位仅小图（≤FORCE_DRAG_NODE_MAX）：drag-element-force 拖完会重加热整图模拟，
        // 千级节点拖一下 = 全图重启；大图降级普通 drag-element（可拖不持久，下次重挂载复位）。
        forceDrag ? { type: 'drag-element-force', fixed: true } : { type: 'drag-element' },
        { type: 'hover-activate', degree: 1, inactiveState: 'inactive' },
      ],
      plugins: [],
    });
  
    /**
     * 按「已入场集 + 当前档」重算元素可见性（一次批量 + 一次 draw，不重跑布局）。
     * animated 只给补显路用（且 REVEAL_FADE 默认关）；换档一律瞬切。
     */
    const syncVisibility = (animated: boolean): void => {
      if (graph.destroyed) return;
      const visible = new Map<string, boolean>();
      const record: Record<string, 'visible' | 'hidden'> = {};
      for (const n of data.nodes) {
        const vis = entered.has(n.id) && (isEgo || nodeVisibleForBand(n.data.degree, band));
        visible.set(n.id, vis);
        record[n.id] = vis ? 'visible' : 'hidden';
      }
      // 边跟随端点：任一端隐去即隐该边（否则留下悬空线）。
      for (const e of data.edges) {
        record[e.id] = visible.get(e.source) === true && visible.get(e.target) === true ? 'visible' : 'hidden';
      }
      void graph
        .setElementVisibility(record, animated)
        .then(() => (graph.destroyed ? undefined : graph.draw()))
        .catch(() => {});
    };
    
    /** 换档（仅全图态）：同档直接 return——wheel 缩放每格都发 aftertransform，早退使逐事件成本接近 0。 */
    const applyBand = (next: ZoomBand): void => {
      if (graph.destroyed || isEgo || next === band) return;
      band = next;
      syncVisibility(false);
    };
    
    /** 剩余批次按 REVEAL_BATCH_MS 依次入场（每批一次可见性更新，无逐帧动画）。 */
    const scheduleReveal = (): void => {
      for (let i = 1; i < revealBatches.length; i++) {
        const batch = revealBatches[i] ?? [];
        revealTimers.push(setTimeout(() => {
          if (graph.destroyed) return;
          for (const id of batch) entered.add(id);
          syncVisibility(REVEAL_FADE);
        }, i * REVEAL_BATCH_MS));
      }
    };
    
    // render 是异步方法;卸载竞态由 cleanup 的 destroyed 判据兆住
    void graph
      .render()
      .then(() => {
        if (graph.destroyed) return;
        // 小图与 ego 态：不分批、不聚焦，保持旧行为逐字不变。
        if (!shouldReveal) return;
        // 首屏取景：聚焦度数最高的枢纽 + 固定初始缩放（落在 near 档）。
        // 只放大不缩小——不为“装下全部节点”去自动拉远，边缘对象交给下面的时间轴分批。
        if (!revealFocal) {
          scheduleReveal();
          return;
        }
        return graph
          .focusElement(revealFocal, false)
          .then(() => (graph.destroyed ? undefined : graph.zoomTo(INITIAL_FOCAL_ZOOM, false)))
          .then(() => {
            if (graph.destroyed) return;
            applyBand(zoomBandOf(INITIAL_FOCAL_ZOOM));
            scheduleReveal();
          });
      })
      .catch(() => {});
    graphRef.current = graph;
  
    // ── 气泡事件绑定(取代 G6 tooltip) ────────────────────
    graph.on('node:pointerenter', (evt) => {
      const id = (evt as { target?: { id?: string } }).target?.id;
      if (!id) return;
      // 取消之前的隐藏计时
      if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
      // 计算容器内坐标
      const rect = host.getBoundingClientRect();
      const e = evt as { client?: { x: number; y: number }; viewport?: { x: number; y: number } };
      const cx = e.client?.x ?? e.viewport?.x ?? 0;
      const cy = e.client?.y ?? e.viewport?.y ?? 0;
      setHovered({ id, x: cx - rect.left, y: cy - rect.top });
    });
    graph.on('node:pointerleave', () => {
      // 延迟隐藏(桥接窗口 250ms)——给鼠标从节点移向气泡的时间
      hideTimerRef.current = setTimeout(() => setHovered(null), 250);
    });
    graph.on('node:click', (evt) => {
      const id = (evt as { target?: { id?: string } }).target?.id;
      if (typeof id === 'string' && id.length > 0) pickRef.current(id);
    });
    // 画布空白点击 = 收起气泡
    graph.on('canvas:click', () => { setHovered(null); });

    // 缩放分档：aftertransform 在 wheel 缩放快路径即发（G6 5.1.1 runtime/viewport.js:152），
    // 监听随 graph.destroy() 一同释放（不在 effect 外注册，免得累积）。
    graph.on('aftertransform', () => {
      if (!graph.destroyed) applyBand(zoomBandOf(graph.getZoom()));
    });
  
    return () => {
      // 红线:实例必销毁，否则切 Tab/刷新会累积 canvas 与力模拟循环
      // 补显定时器同样要清：否则旧实例被 GC 前还会收到可见性任务。
      revealTimers.forEach(clearTimeout);
      revealTimers.length = 0;
      if (!graph.destroyed) graph.destroy();
      graphRef.current = null;
    };
  }, [full, nodeKey, fit, realH]);
  
  /** emphasisId 变化时动态更新节点样式（不重建图）：强调圈+加粗标签。 */
  useEffect(() => {
    const graph = graphRef.current;
    if (!graph || graph.destroyed) return;
    // 刷新所有节点的样式回调（G6 v5 的 draw 会重新求值 style 函数）
    for (const n of full.nodes) {
      try {
        graph.updateNodeData([{ id: n.id, data: { name: n.name, type: n.type, degree: n.id === emphasisId ? -1 : undefined } }]);
      } catch { /* 节点可能已被截断不存在 */ }
    }
    void graph.draw().catch(() => {});
  }, [emphasisId, full]);

  /** 当前要显示的气泡数据(只有 hovered)。 */
  const bubbleTip = hovered ? tips.get(hovered.id) : null;

  return (
    <div style={{ position: 'relative', width: '100%', ...(fillMode ? { flex: 1, minHeight: 0 } : { height: realH }), overflow: 'hidden', borderRadius: 8 }}>
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      >
        {stars.map((s, i) => (
          <circle key={i} cx={s.x} cy={s.y} r={s.r} fill="var(--dsh-mem-text-3)" opacity={s.o} />
        ))}
      </svg>
      <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} />

      {/* 悬浮气泡：只显全名（标签被截断时的补全视图） */}
      {hovered && bubbleTip && (
        <div
          style={{
            position: 'absolute',
            left: Math.min(hovered.x + 12, (hostRef.current?.clientWidth ?? 600) - 240),
            top: Math.max(hovered.y - 8, 8),
            maxWidth: 300,
            padding: '4px 10px',
            background: 'var(--dsh-mem-bg-card, #fff)',
            border: '1px solid var(--dsh-mem-border, #ddd)',
            borderRadius: 5,
            boxShadow: '0 1px 6px rgba(0,0,0,.1)',
            fontSize: 12.5,
            fontWeight: 600,
            zIndex: 20,
            pointerEvents: 'none',
          }}
        >
          {bubbleTip.title}
        </div>
      )}
    </div>
  );
}
