/**
 * 3D 触屏单指平移与双指缩放的纯数学(#75/#95)。
 * 像素位移按相机距离缩放(与鼠标平移同式:dist / CAM_DEFAULT.dist),便于单测。
 */
import { CAM_DEFAULT, DIST_MAX, DIST_MIN } from './projection.js';

/** 触屏轻点容差(px):#95 真机实测手指抖动常超 4px;鼠标 onUp 仍用 4px 不变。 */
export const TOUCH_TAP_MAX_PX = 10;

export interface TouchPoint {
  x: number;
  y: number;
}

/** 单指从 prev 移到 next 的平移增量(已按当前相机距离缩放)。 */
export function touchPanDelta(prev: TouchPoint, next: TouchPoint, dist: number): { dx: number; dy: number } {
  const k = dist / CAM_DEFAULT.dist;
  return { dx: (next.x - prev.x) * k, dy: (next.y - prev.y) * k };
}

/**
 * 单指抬指是否算「轻点」:起止位移不超过阈值(触屏默认 10px,鼠标 up 仍 4px)。
 * 只有轻点才触发节点 pick;拖过的平移收尾不算点击。
 */
export function isTouchTap(start: TouchPoint, end: TouchPoint, maxPx = TOUCH_TAP_MAX_PX): boolean {
  return Math.hypot(end.x - start.x, end.y - start.y) <= maxPx;
}

/**
 * 双指捏合缩放:按两指间距比缩放当前相机距离并夹到 [DIST_MIN, DIST_MAX]。
 * 张开(prevSpan < nextSpan) → dist 变小(拉近);合拢 → dist 变大(拉远)。
 * 任意间距非有限或 <= 0 时原样返回,避免除零/NaN 污染相机。
 */
export function pinchZoomDistance(currentDist: number, prevSpan: number, nextSpan: number): number {
  if (!Number.isFinite(prevSpan) || !Number.isFinite(nextSpan) || prevSpan <= 0 || nextSpan <= 0) return currentDist;
  return Math.min(DIST_MAX, Math.max(DIST_MIN, currentDist * (prevSpan / nextSpan)));
}
