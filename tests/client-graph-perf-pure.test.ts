/**
 * 星空化性能判定（graph-canvas-data 追加面）的纯函数边界测试。
 *
 * 钉住的性质（spec 方案 1+3+4+5 的阈值单源）：
 * ① defaultViewFor 等号方向——恰好 400 节点即触 'ego'（阈值语义是"≥"）；
 * ② edgeLabelMode 三档分界——220/221 与 1000/1001 两侧各验一例；
 * ③ showArrows / allowForceDrag 闭区间——400 画/启用、401 不画/不启用；
 * ④ 判定不依赖 Math.random/Date.now——同输入恒等输出（确定性契约 R6 延伸）。
 */
import { describe, expect, it } from 'vitest';
import {
  ARROW_NODE_MAX,
  DEFAULT_EGO_NODE_THRESHOLD,
  EDGE_LABEL_MAX,
  FORCE_DRAG_NODE_MAX,
  GRAPH_STYLED_EDGE_MAX,
  allowForceDrag,
  defaultViewFor,
  edgeLabelMode,
  showArrows,
} from '../client/src/tabs/graph-canvas-data.js';

describe('常量锚定', () => {
  it('阈值与 spec 逐一对齐（400/220/1000/400/400）', () => {
    expect(DEFAULT_EGO_NODE_THRESHOLD).toBe(400);
    expect(EDGE_LABEL_MAX).toBe(220);
    expect(GRAPH_STYLED_EDGE_MAX).toBe(1000);
    expect(ARROW_NODE_MAX).toBe(400);
    expect(FORCE_DRAG_NODE_MAX).toBe(400);
  });
});

describe('defaultViewFor（方案3：大图默认 ego）', () => {
  it('空图与小图默认全图：0→full、399→full', () => {
    expect(defaultViewFor(0)).toBe('full');
    expect(defaultViewFor(399)).toBe('full');
  });
  it('阈值含等号方向：400→ego、500（服务端打样上限）→ego', () => {
    expect(defaultViewFor(400)).toBe('ego');
    expect(defaultViewFor(500)).toBe('ego');
    expect(defaultViewFor(1500)).toBe('ego'); // 旧上限尺寸（防回归：即便服务端多给也得落 ego）
  });
});

describe('edgeLabelMode（方案4：三档减法）', () => {
  it('≤220 边全标：220→all（小图行为不回归）', () => {
    expect(edgeLabelMode(0)).toBe('all');
    expect(edgeLabelMode(220)).toBe('all');
  });
  it('中间档只标因果：221→causal、1000→causal（含右端等号）', () => {
    expect(edgeLabelMode(221)).toBe('causal');
    expect(edgeLabelMode(1000)).toBe('causal');
  });
  it('超限全不标：1001→none、1200（服务端边上限）→none', () => {
    expect(edgeLabelMode(1001)).toBe('none');
    expect(edgeLabelMode(1200)).toBe('none');
    expect(edgeLabelMode(3000)).toBe('none');
  });
});

describe('showArrows（方案4：大图无箭头）', () => {
  it('400→true、401→false（闭区间）', () => {
    expect(showArrows(0)).toBe(true);
    expect(showArrows(400)).toBe(true);
    expect(showArrows(401)).toBe(false);
    expect(showArrows(1500)).toBe(false);
  });
});

describe('allowForceDrag（方案5：大图禁 force 拖拽）', () => {
  it('400→true、401→false（与 showArrows 同型不同源）', () => {
    expect(allowForceDrag(0)).toBe(true);
    expect(allowForceDrag(400)).toBe(true);
    expect(allowForceDrag(401)).toBe(false);
    expect(allowForceDrag(1500)).toBe(false);
  });
});

describe('确定性（R6 延伸）', () => {
  it('同输入重复调用恒等，负数输入不越档', () => {
    for (let i = 0; i < 10; i++) {
      expect(defaultViewFor(400)).toBe('ego');
      expect(edgeLabelMode(500)).toBe('causal');
    }
    expect(defaultViewFor(-1)).toBe('full');
    expect(edgeLabelMode(-1)).toBe('all');
    expect(showArrows(-1)).toBe(true);
    expect(allowForceDrag(-1)).toBe(true);
  });
});
