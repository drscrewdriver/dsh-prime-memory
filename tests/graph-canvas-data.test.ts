/**
 * 全图星图纯数据层（graph-canvas-data）验收面。
 *
 * 钉住的性质（spec 模块 B/C + 契约 R6 确定性）：
 * ① 半径映射单调且钳在 [3,7]（hub 不得长成气球）；
 * ② PRNG 与散列跨调用确定（同种子同序列、[0,1) 值域）；
 * ③ 度数双向计（与服务端 degreeMaps 同判据，孤立点缺席→装配时按 0）；
 * ④ toGraphData 的初始坐标逐位等于 seedPositions（分组观感的唯一来源，渲染层不另算）；
 * ⑤ 边 id 唯一（G6 以 id 寻址，重复即吞元素）；
 * ⑥ 星点层同节点集恒同图、不同节点集换图，坐标落 viewBox 值域。
 */
import { describe, expect, it } from 'vitest';
import {
  FULL_LABEL_MIN_DEGREE,
  INITIAL_FOCAL_MIN_NODES,
  INITIAL_FOCAL_ZOOM,
  LABEL_WIDTH_BUDGET,
  REVEAL_BATCH_MS,
  REVEAL_BATCH_SIZE,
  REVEAL_FADE,
  REVEAL_FIRST_BATCH,
  STAR_COUNT,
  ZOOM_BAND_DEEP,
  ZOOM_BAND_NEAR,
  ZOOM_CULL_MIN_DEGREE,
  ZOOM_LABEL_MIN_DEGREE,
  clipByWidth,
  degreeMapOf,
  focalNodeIdOf,
  hash32,
  labelMinDegreeForBand,
  nodeKeyOf,
  nodeVisibleForBand,
  radiusForDegree,
  revealBatchesOf,
  revealOrderOf,
  seededRandom,
  shouldLabelNode,
  starField,
  toGraphData,
  zoomBandOf,
  type GraphFull,
} from '../client/src/tabs/graph-canvas-data.js';
import { seedPositions } from '../client/src/tabs/graph-seed-layout.js';

function full(nodes: Array<{ id: string; name?: string; type?: string }>, edges: Array<[string, string, boolean?]>): GraphFull {
  return {
    nodes: nodes.map((n) => ({ id: n.id, name: n.name ?? `名-${n.id}`, type: n.type ?? 'tool' })),
    edges: edges.map(([from, to, causal]) => ({ from, to, relation: causal ? '导致' : '使用', causal: !!causal })),
    truncated: false,
  };
}

describe('radiusForDegree', () => {
  it('零度节点取下限 3，且随度数单调不减', () => {
    expect(radiusForDegree(0)).toBe(3);
    const seq = [0, 1, 2, 4, 8, 16, 32].map(radiusForDegree);
    for (let i = 1; i < seq.length; i++) expect(seq[i]!).toBeGreaterThanOrEqual(seq[i - 1]!);
  });

  it('高度数钳在 7（hub 不吞屏），负度数按零处理', () => {
    expect(radiusForDegree(10_000)).toBe(7);
    expect(radiusForDegree(-5)).toBe(3);
  });
});

describe('确定性散列与伪随机', () => {
  it('hash32 同串同值且落 32 位无符号域', () => {
    expect(hash32('a|b')).toBe(hash32('a|b'));
    expect(hash32('a|b')).not.toBe(hash32('b|a'));
    const h = hash32('');
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThanOrEqual(0xffffffff);
  });

  it('seededRandom 同种子同序列、值域 [0,1)', () => {
    const a = seededRandom(12345);
    const b = seededRandom(12345);
    for (let i = 0; i < 50; i++) {
      const v = a();
      expect(v).toBe(b());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('degreeMapOf / toGraphData', () => {
  it('度数双向计边，孤立节点缺席（装配时按 0 处理）', () => {
    const f = full([{ id: 'a' }, { id: 'b' }, { id: 'lone' }], [['a', 'b'], ['b', 'a', true]]);
    const deg = degreeMapOf(f);
    expect(deg.get('a')).toBe(2);
    expect(deg.get('b')).toBe(2);
    expect(deg.has('lone')).toBe(false);
    const data = toGraphData(f, 600, 400);
    expect(data.nodes.find((n) => n.id === 'lone')!.data.degree).toBe(0);
  });

  it('初始坐标逐位等于 seedPositions（分组观感单源，渲染层不另算一套）', () => {
    const f = full([{ id: 'a', type: 'person' }, { id: 'b', type: 'place' }], [['a', 'b']]);
    const expectPos = seedPositions([{ id: 'a', type: 'person' }, { id: 'b', type: 'place' }], 640, 460);
    const data = toGraphData(f, 640, 460);
    expect(data.nodes.map((n) => n.style)).toEqual(expectPos.map((p) => ({ x: p.x, y: p.y })));
  });

  it('边 id 唯一 + 端点与 causal 透传', () => {
    const f = full([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [['a', 'b'], ['b', 'c'], ['a', 'b', true]]);
    const data = toGraphData(f, 600, 400);
    expect(new Set(data.edges.map((e) => e.id)).size).toBe(3);
    expect(data.edges[2]!.data.causal).toBe(true);
    expect(data.edges.map((e) => [e.source, e.target])).toEqual([['a', 'b'], ['b', 'c'], ['a', 'b']]);
  });

  it('同输入两次装配逐位一致（含名字/类型/度数三字段）', () => {
    const f = full([{ id: 'a', type: 'tool' }, { id: 'b', type: 'person' }], [['a', 'b', true]]);
    expect(toGraphData(f, 500, 500)).toEqual(toGraphData(f, 500, 500));
    expect(toGraphData(f, 500, 500).nodes[0]!.data.name!.length).toBeLessThanOrEqual(20);
  });
});

describe('starField 星点背层', () => {
  it('同节点集恒同图，不同节点集换图（指纹来自 nodeKeyOf）', () => {
    const f = full([{ id: 'a' }, { id: 'b' }], [['a', 'b']]);
    const key = nodeKeyOf(f);
    expect(starField(key)).toEqual(starField(key));
    expect(starField(key)).not.toEqual(starField(nodeKeyOf(full([{ id: 'c' }], []))));
  });

  it('条数=STAR_COUNT，坐标落 viewBox 100 值域，半径/透明度有下界', () => {
    const stars = starField('x|y');
    expect(stars).toHaveLength(STAR_COUNT);
    for (const s of stars) {
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.x).toBeLessThanOrEqual(100);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeLessThanOrEqual(100);
      expect(s.r).toBeGreaterThanOrEqual(0.12);
      expect(s.o).toBeGreaterThanOrEqual(0.12);
    }
  });

  it('空图也有完整星点层（空态引导时背景不塌）', () => {
    expect(starField('')).toHaveLength(STAR_COUNT);
  });
});

describe('宽度截断(clipByWidth)', () => {
  it('预算 = 20 半角单位', () => {
    expect(LABEL_WIDTH_BUDGET).toBe(20);
  });
  it('英文 20 字符不截，21 字符截并加…', () => {
    const s20 = 'a'.repeat(20);
    expect(clipByWidth(s20)).toBe(s20);
    expect(clipByWidth(s20 + 'b')).toBe(`${s20}\u2026`);
  });
  it('CJK 每字算 2 单位：10 个汉字不截，11 个截', () => {
    const cjk10 = '一二三四五六七八九十';
    expect(clipByWidth(cjk10)).toBe(cjk10);
    expect(clipByWidth(cjk10 + '一')).toBe(`${cjk10}\u2026`);
  });
  it('混合串按累计宽度裁决(dsh-prime-memory 15字不截)', () => {
    expect(clipByWidth('dsh-prime-memory')).toBe('dsh-prime-memory');
  });
});

describe('平行边错开（同对节点多条关系不得叠成一条）', () => {
  it('首条保持直线，第 2、3 条改二次曲线并两侧交替偏移', () => {
    const f = full([{ id: 'a' }, { id: 'b' }], [['a', 'b'], ['a', 'b', true], ['b', 'a']]);
    const data = toGraphData(f, 600, 400);
    expect(data.edges[0]!.type).toBeUndefined();
    expect(data.edges[0]!.style).toBeUndefined();
    expect(data.edges[1]!.type).toBe('quadratic');
    expect(data.edges[2]!.type).toBe('quadratic');
    const offs = [data.edges[1]!.style!.curveOffset, data.edges[2]!.style!.curveOffset];
    expect(offs).toEqual([30, -30]); // 方向无关：b→a 也算同一对
  });

  it('不同节点对不受影响（单条关系还是直线）', () => {
    const f = full([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [['a', 'b'], ['b', 'c']]);
    const data = toGraphData(f, 600, 400);
    expect(data.edges.every((e) => e.type === undefined)).toBe(true);
  });

  it('关系词仍逐条下发（平行边不得合并丢词）', () => {
    const f = full([{ id: 'a' }, { id: 'b' }], [['a', 'b', true], ['a', 'b']]);
    const data = toGraphData(f, 600, 400);
    expect(data.edges.map((e) => [e.data.relation, e.data.causal])).toEqual([
      ['导致', true],
      ['使用', false],
    ]);
  });
});

describe('shouldLabelNode —— 全图节点标签 LOD', () => {
  it('阈值锚定 6（与打样规模 500 配套的经验值，改动需同步文案与装机实测）', () => {
    expect(FULL_LABEL_MIN_DEGREE).toBe(6);
  });

  it('ego 态恒标：度数再低（含 0）也写名', () => {
    for (const d of [0, 1, 5, 6, 999]) expect(shouldLabelNode(d, true)).toBe(true);
  });

  it('全图态按度数分界：5→隐名、6→写名（闭区间含等号）', () => {
    expect(shouldLabelNode(FULL_LABEL_MIN_DEGREE - 1, false)).toBe(false);
    expect(shouldLabelNode(5, false)).toBe(false);
    expect(shouldLabelNode(6, false)).toBe(true);
    expect(shouldLabelNode(FULL_LABEL_MIN_DEGREE, false)).toBe(true);
  });

  it('纯函数：同输入恒等输出，不依赖外部状态', () => {
    expect(shouldLabelNode(7, false)).toBe(shouldLabelNode(7, false));
    expect(shouldLabelNode(7, true)).toBe(shouldLabelNode(7, true));
  });
});

describe('缩放分档 LOD —— zoomBandOf / nodeVisibleForBand / labelMinDegreeForBand', () => {
  it('常量锚定：阈值序与“首屏就在 near 档”前提成立', () => {
    expect(ZOOM_BAND_NEAR).toBe(1.2);
    expect(ZOOM_BAND_DEEP).toBe(2.2);
    expect(ZOOM_BAND_DEEP).toBeGreaterThan(ZOOM_BAND_NEAR);
    expect(INITIAL_FOCAL_MIN_NODES).toBe(120);
    expect(INITIAL_FOCAL_ZOOM).toBe(1.8);
    // 锁住语义：首屏缩放必须落在 near 档（否则“量力而行”白做）
    expect(INITIAL_FOCAL_ZOOM).toBeGreaterThanOrEqual(ZOOM_BAND_NEAR);
    expect(zoomBandOf(INITIAL_FOCAL_ZOOM)).toBe('near');
    expect(ZOOM_CULL_MIN_DEGREE).toEqual({ far: 0, near: 2, deep: 3 });
    expect(ZOOM_LABEL_MIN_DEGREE).toEqual({ far: 6, near: 2, deep: 1 });
  });

  it('zoomBandOf 含等号方向：1.19→far、1.2→near、2.19→near、2.2→deep', () => {
    expect(zoomBandOf(1.19)).toBe('far');
    expect(zoomBandOf(ZOOM_BAND_NEAR)).toBe('near');
    expect(zoomBandOf(2.19)).toBe('near');
    expect(zoomBandOf(ZOOM_BAND_DEEP)).toBe('deep');
    expect(zoomBandOf(3)).toBe('deep');
  });

  it('zoomBandOf 异常值一律保守落 far（不丢元素）', () => {
    for (const z of [NaN, Infinity, -Infinity, 0, -1]) expect(zoomBandOf(z)).toBe('far');
  });

  it('nodeVisibleForBand：far 恒显；near 1→隐 2→显；deep 2→隐 3→显', () => {
    for (const d of [0, 1, 5, 6, 99]) expect(nodeVisibleForBand(d, 'far')).toBe(true);
    expect(nodeVisibleForBand(1, 'near')).toBe(false);
    expect(nodeVisibleForBand(2, 'near')).toBe(true);
    expect(nodeVisibleForBand(2, 'deep')).toBe(false);
    expect(nodeVisibleForBand(3, 'deep')).toBe(true);
  });

  it('labelMinDegreeForBand 随拉近单调不升（6→2→1）', () => {
    expect(labelMinDegreeForBand('far')).toBe(FULL_LABEL_MIN_DEGREE);
    expect(labelMinDegreeForBand('near')).toBeLessThan(labelMinDegreeForBand('far'));
    expect(labelMinDegreeForBand('deep')).toBeLessThanOrEqual(labelMinDegreeForBand('near'));
    expect(labelMinDegreeForBand('deep')).toBe(1);
  });

  it('focalNodeIdOf：高度数优先、同分取 id 小、空集 undefined、入参序不影响结果', () => {
    expect(focalNodeIdOf([])).toBeUndefined();
    expect(focalNodeIdOf([{ id: 'a', degree: 1 }, { id: 'b', degree: 7 }, { id: 'c', degree: 3 }])).toBe('b');
    // 同分：无论入参序如何，焦点恒为 id 升序首项
    const tie = [{ id: 'zz', degree: 4 }, { id: 'aa', degree: 4 }];
    expect(focalNodeIdOf(tie)).toBe('aa');
    expect(focalNodeIdOf([...tie].reverse())).toBe('aa');
    // 零度图也有确定焦点（首屏不能因为“没枢纽”而不聚焦）
    expect(focalNodeIdOf([{ id: 'm', degree: 0 }, { id: 'k', degree: 0 }])).toBe('k');
  });

  it('同输入恒等输出（无外部状态/无随机）', () => {
    const nodes = [{ id: 'a', degree: 2 }, { id: 'b', degree: 9 }, { id: 'c', degree: 9 }];
    expect(zoomBandOf(2.5)).toBe(zoomBandOf(2.5));
    expect(focalNodeIdOf(nodes)).toBe(focalNodeIdOf(nodes));
  });
});

describe('分批补显 —— revealOrderOf / revealBatchesOf', () => {
  type N = { id: string; degree: number; x: number; y: number };
  const nodes: N[] = [
    { id: 'far', degree: 9, x: 900, y: 900 },
    { id: 'mid-b', degree: 3, x: 100, y: 0 },
    { id: 'mid-a', degree: 5, x: 100, y: 0 },
    { id: 'near', degree: 1, x: 10, y: 0 },
  ];

  it('由近及远：离焦点距离升序，同距高度数在前，再同则 id 升序', () => {
    expect(revealOrderOf(nodes, 'near')).toEqual(['near', 'mid-a', 'mid-b', 'far']);
  });

  it('无焦点（空图/未命中）时以世界中心为原点，不报错', () => {
    expect(revealOrderOf(nodes, undefined)).toEqual(['near', 'mid-a', 'mid-b', 'far']);
    expect(revealOrderOf([], 'x')).toEqual([]);
  });

  it('确定性：入参顺序不影响结果', () => {
    const rev = [...nodes].reverse();
    expect(revealOrderOf(rev, 'near')).toEqual(revealOrderOf(nodes, 'near'));
    expect(revealOrderOf(nodes, 'near')).toEqual(revealOrderOf(nodes, 'near'));
  });

  it('revealBatchesOf：首批 REVEAL_FIRST_BATCH，其余每批 REVEAL_BATCH_SIZE且不重不漏', () => {
    expect(REVEAL_FIRST_BATCH).toBe(60);
    expect(REVEAL_BATCH_SIZE).toBe(45);
    expect(REVEAL_BATCH_MS).toBe(150);
    // 淡入默认关：canvas 逐帧 opacity 动画会把第一轮杀掉的整场重绘请回来
    expect(REVEAL_FADE).toBe(false);

    expect(revealBatchesOf([])).toEqual([]);
    const small = Array.from({ length: 60 }, (_, i) => `n${i}`);
    expect(revealBatchesOf(small)).toEqual([small]);

    const order = Array.from({ length: 500 }, (_, i) => `n${i}`);
    const batches = revealBatchesOf(order);
    expect(batches[0]).toHaveLength(REVEAL_FIRST_BATCH);
    expect(batches.slice(1).every((b) => b.length === REVEAL_BATCH_SIZE || b === batches[batches.length - 1])).toBe(true);
    expect(batches.flat()).toEqual(order);           // 不重不漏且保序
    // 500 点→ 11 批，铺完时间≤ REVEAL_BATCH_MS × 批数
    expect(batches.length).toBe(11);
    expect((batches.length - 1) * REVEAL_BATCH_MS).toBeLessThanOrEqual(2000);
  });
});
