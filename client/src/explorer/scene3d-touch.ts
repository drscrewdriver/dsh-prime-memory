/**
 * #95 3D 图谱触屏手势状态机(纯 TS,无 DOM/React 依赖,可在 node 环境用 vitest 重放事件序列)。
 * 负责单指平移/轻点跳转与双指自算缩放(#95 真机 #92 仍失效的根因是依赖浏览器原生缩放 + 4px 阈值过严)。
 * 关键边界:任何双指手势后 tapBlocked 直到所有手指抬起,捏合收尾不误触发轻点;
 * 剩一指时以当前位置为新基准继续平移,不产生跳变。
 */
import { isTouchTap, pinchZoomDistance, touchPanDelta, type TouchPoint } from './touch-pan.js';

export interface TouchLike {
  clientX: number;
  clientY: number;
}

export interface TouchListLike {
  readonly length: number;
  readonly [i: number]: TouchLike | undefined;
}

export interface TouchCamera {
  dist: number;
  panX: number;
  panY: number;
}

export interface SceneTouchHost {
  cam(): TouchCamera;
  toLocal(t: TouchLike): TouchPoint;
  pick(pt: TouchPoint): string | null;
  activate(hit: string): void;
  changed(): void;
}

export interface SceneTouchController {
  start(touches: TouchListLike): boolean;
  move(touches: TouchListLike): boolean;
  end(touches: TouchListLike, changed: TouchListLike): void;
  cancel(): void;
  leave(): void;
}

export function createSceneTouchController(host: SceneTouchHost): SceneTouchController {
  let pan: { start: TouchPoint; last: TouchPoint } | null = null;
  let pinchSpan: number | null = null;
  let tapBlocked = false;

  const point = (t: TouchLike | undefined): TouchPoint | null => (t ? { x: t.clientX, y: t.clientY } : null);
  /** 两指间距(px);不足两指/取点失败/重合(0)返回 null(不更新捏合基准)。 */
  const spanOf = (touches: TouchListLike): number | null => {
    const a = point(touches[0]);
    const b = point(touches[1]);
    if (!a || !b) return null;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    return d > 0 ? d : null;
  };

  const start = (touches: TouchListLike): boolean => {
    const n = touches.length;
    if (n >= 2) {
      pinchSpan = n === 2 ? spanOf(touches) : null;
      pan = null;
      tapBlocked = true;
      return true;
    }
    if (n === 1) {
      const p = point(touches[0]);
      if (!p) return false;
      pinchSpan = null;
      tapBlocked = false;
      pan = { start: p, last: p };
      return true;
    }
    return false;
  };

  const move = (touches: TouchListLike): boolean => {
    const n = touches.length;
    if (n === 2) {
      const d = spanOf(touches);
      if (d === null) { pinchSpan = null; return true; }
      if (pinchSpan === null) { pinchSpan = d; return true; }
      if (Math.abs(d - pinchSpan) >= 1) {
        const cam = host.cam();
        const next = pinchZoomDistance(cam.dist, pinchSpan, d);
        if (next !== cam.dist) { cam.dist = next; host.changed(); }
        pinchSpan = d;
      }
      return true;
    }
    if (n === 1) {
      pinchSpan = null;
      const p = point(touches[0]);
      const prev = pan;
      if (!p || !prev) return true;
      const cam = host.cam();
      const delta = touchPanDelta(prev.last, p, cam.dist);
      cam.panX += delta.dx;
      cam.panY += delta.dy;
      pan = { start: prev.start, last: p };
      host.changed();
      return true;
    }
    if (n > 2) { pinchSpan = null; return true; }
    return false;
  };

  const end = (touches: TouchListLike, changed: TouchListLike): void => {
    pinchSpan = null;
    if (touches.length > 0) {
      // 双指收尾/仍有手指在屏幕:本手势不再算轻点,并把剩余手指当前位置作为新的平移基准。
      tapBlocked = true;
      const p = point(touches[0]);
      pan = p ? { start: p, last: p } : null;
      return;
    }
    const wasBlocked = tapBlocked;
    const prev = pan;
    pan = null;
    tapBlocked = false;
    if (wasBlocked || !prev) return;
    const t = changed[0];
    if (!t) return;
    if (!isTouchTap(prev.start, { x: t.clientX, y: t.clientY })) return;
    const hit = host.pick(host.toLocal(t));
    if (hit) host.activate(hit);
  };

  const reset = (): void => {
    pan = null;
    pinchSpan = null;
    tapBlocked = false;
  };

  return { start, move, end, cancel: reset, leave: reset };
}
