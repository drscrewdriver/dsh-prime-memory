/**
 * #75/#92/#95 触屏图谱验收面：
 * - touchPanDelta 纯数学(与鼠标平移同式:dist / CAM_DEFAULT.dist)；
 * - #92/#95 轻点判定 isTouchTap:触屏默认 10px 才算点击,拖过的平移收尾不算；
 * - #95 双指捏合 pinchZoomDistance:按两指间距比改 dist 并夹 [DIST_MIN, DIST_MAX]；
 * - dist/client.js 产物文本：2D zoom-canvas 带 pinch+wheel trigger；3D touch 监听 add/remove 成对；
 *   含新触屏提示文案且退役的旧滚轮-only 文案不在产物里；
 * - #95 3D 接线落在 Scene3D 的 createSceneTouchController 桥接(行为级用例见 client-scene3d-touch.test.ts)。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOUCH_TAP_MAX_PX, isTouchTap, pinchZoomDistance, touchPanDelta } from '../client/src/explorer/touch-pan.js';

describe('touchPanDelta (#75)', () => {
  it('(10,0)→(30,5) at dist=1200 → {dx:20, dy:5}; dist=2400 doubles', () => {
    expect(touchPanDelta({ x: 10, y: 0 }, { x: 30, y: 5 }, 1200)).toEqual({ dx: 20, dy: 5 });
    expect(touchPanDelta({ x: 10, y: 0 }, { x: 30, y: 5 }, 2400)).toEqual({ dx: 40, dy: 10 });
    expect(touchPanDelta({ x: 10, y: 0 }, { x: 10, y: 0 }, 1200)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('isTouchTap (#92/#95)', () => {
  it('defaults to the 10px touch threshold', () => {
    expect(TOUCH_TAP_MAX_PX).toBe(10);
    const a = { x: 100, y: 100 };
    expect(isTouchTap(a, { x: 100, y: 100 })).toBe(true);
    expect(isTouchTap(a, { x: 103, y: 100 })).toBe(true);
    expect(isTouchTap(a, { x: 107, y: 107 })).toBe(true); // hypot ≈ 9.9
    expect(isTouchTap(a, { x: 110.1, y: 100 })).toBe(false);
    expect(isTouchTap(a, { x: 115, y: 100 })).toBe(false);
    expect(isTouchTap(a, { x: 130, y: 100 })).toBe(false);
  });

  it('honours an explicit custom maxPx (e.g. mouse up keeps 4px)', () => {
    const a = { x: 100, y: 100 };
    expect(isTouchTap(a, { x: 103, y: 100 }, 4)).toBe(true);
    expect(isTouchTap(a, { x: 104.1, y: 100 }, 4)).toBe(false);
  });
});

describe('pinchZoomDistance (#95)', () => {
  it('spreading fingers shrinks dist; pinching together grows it', () => {
    expect(pinchZoomDistance(1200, 100, 200)).toBe(600);
    expect(pinchZoomDistance(1200, 200, 100)).toBe(2400);
  });

  it('clamps to [DIST_MIN, DIST_MAX] = [380, 3200]', () => {
    expect(pinchZoomDistance(400, 100, 1000)).toBe(380);
    expect(pinchZoomDistance(3000, 100, 10)).toBe(3200);
  });

  it('invalid / zero spans leave the camera distance unchanged', () => {
    expect(pinchZoomDistance(1200, 100, 0)).toBe(1200);
    expect(pinchZoomDistance(1200, Number.NaN, 50)).toBe(1200);
    expect(pinchZoomDistance(1200, 0, 50)).toBe(1200);
  });
});

describe('dist/client.js touch markers (#75/#95)', () => {
  const bundle = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8');
  const scene3d = readFileSync(new URL('../client/src/explorer/Scene3D.tsx', import.meta.url), 'utf8');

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

  it('Scene3D bridges all touch events through createSceneTouchController (no touchRef)', () => {
    expect(scene3d).toContain('createSceneTouchController(');
    expect(scene3d).toContain('sceneTouch.start(ev.touches)');
    expect(scene3d).toContain('sceneTouch.move(ev.touches)');
    expect(scene3d).toContain('sceneTouch.end(ev.touches, ev.changedTouches)');
    expect(scene3d).toContain('sceneTouch.leave()');
    expect(scene3d).not.toContain('touchRef');
  });

  it('mouse onUp still uses the 4px click threshold and shared activateHit path (#92)', () => {
    const upAt = bundle.indexOf('const onUp = (ev) => {');
    expect(upAt, 'onUp handler').toBeGreaterThan(-1);
    expect(bundle.slice(upAt, upAt + 500)).toContain('activateHit(hit)');
    expect(scene3d).toContain('> 4) return;');
  });
});
