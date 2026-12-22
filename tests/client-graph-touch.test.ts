/**
 * #75 触屏图谱验收面：
 * - touchPanDelta 纯数学(与鼠标平移同式:dist / CAM_DEFAULT.dist)；
 * - #92 轻点判定 isTouchTap:≤4px 才算点击,拖过的平移收尾不算；
 * - dist/client.js 产物文本：2D zoom-canvas 带 pinch+wheel trigger；3D touch 监听 add/remove 成对；
 *   含新触屏提示文案且退役的旧滚轮-only 文案不在产物里；touchend 走轻点→pickNearest→激活路径。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isTouchTap, touchPanDelta } from '../client/src/explorer/touch-pan.js';

describe('touchPanDelta (#75)', () => {
  it('(10,0)→(30,5) at dist=1200 → {dx:20, dy:5}; dist=2400 doubles', () => {
    expect(touchPanDelta({ x: 10, y: 0 }, { x: 30, y: 5 }, 1200)).toEqual({ dx: 20, dy: 5 });
    expect(touchPanDelta({ x: 10, y: 0 }, { x: 30, y: 5 }, 2400)).toEqual({ dx: 40, dy: 10 });
    expect(touchPanDelta({ x: 10, y: 0 }, { x: 10, y: 0 }, 1200)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('isTouchTap (#92)', () => {
  it('accepts a stationary or sub-4px single-finger tap', () => {
    expect(isTouchTap({ x: 100, y: 100 }, { x: 100, y: 100 })).toBe(true);
    expect(isTouchTap({ x: 100, y: 100 }, { x: 103, y: 100 })).toBe(true);
    expect(isTouchTap({ x: 100, y: 100 }, { x: 102, y: 102 })).toBe(true); // hypot ≈ 2.83
  });

  it('rejects a pan that moved more than the threshold', () => {
    expect(isTouchTap({ x: 100, y: 100 }, { x: 104.1, y: 100 })).toBe(false);
    expect(isTouchTap({ x: 100, y: 100 }, { x: 130, y: 105 })).toBe(false);
  });
});

describe('dist/client.js touch markers (#75)', () => {
  const bundle = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8');

  it('2D zoom-canvas declares pinch + wheel triggers', () => {
    expect(bundle).toContain('type: "zoom-canvas", trigger: ["pinch", "wheel"]');
  });

  it('3D touch listeners: touchstart/touchmove passive:false, touchend/touchcancel, add/remove paired', () => {
    const paired = [
      'canvas.addEventListener("touchstart", onTouchStart, { passive: false })',
      'canvas.addEventListener("touchmove", onTouchMove, { passive: false })',
      'canvas.addEventListener("touchend", onTouchEnd)',
      'canvas.addEventListener("touchcancel", onTouchCancel)',
      'canvas.removeEventListener("touchstart", onTouchStart)',
      'canvas.removeEventListener("touchmove", onTouchMove)',
      'canvas.removeEventListener("touchend", onTouchEnd)',
      'canvas.removeEventListener("touchcancel", onTouchCancel)',
    ];
    for (const s of paired) expect(bundle, s).toContain(s);
  });

  it('new touch hint strings are present; retired scroll-only hint strings are gone', () => {
    expect(bundle).toContain('单指触屏平移');
    expect(bundle).toContain('滚轮/双指缩放');
    expect(bundle).not.toContain('左拖旋转 · shift 拖平移 · 滚轮缩放 · 单击聚焦成 ego · 双击开记录');
    expect(bundle).not.toContain('拖动空白平移 · 滚轮缩放');
  });

  it('touchend picks a tapped node through the shared activation path (#92)', () => {
    const at = bundle.indexOf('const onTouchEnd = (ev) => {');
    expect(at, 'onTouchEnd handler').toBeGreaterThan(-1);
    const handler = bundle.slice(at, at + 800);
    expect(handler).toContain('isTouchTap');
    expect(handler).toContain('pickNearest(lastProjected');
    expect(handler).toContain('activateHit(hit)');
    // onUp 也必须还走同一激活路径（防触点修复把鼠标点击改丢）
    const upAt = bundle.indexOf('const onUp = (ev) => {');
    expect(upAt).toBeGreaterThan(-1);
    expect(bundle.slice(upAt, upAt + 500)).toContain('activateHit(hit)');
  });
});
