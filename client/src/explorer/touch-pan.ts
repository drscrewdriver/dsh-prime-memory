/**
 * 3D 触屏单指平移的纯数学(#75)。
 * 像素位移按相机距离缩放(与鼠标平移同式:dist / CAM_DEFAULT.dist),便于单测。
 */
import { CAM_DEFAULT } from './projection.js';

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
 * 单指抬指是否算「轻点」：起止位移不超过阈值（与鼠标 up 的 4px 同口径）。
 * 只有轻点才触发节点 pick；拖过的平移收尾不算点击。
 */
export function isTouchTap(start: TouchPoint, end: TouchPoint, maxPx = 4): boolean {
  return Math.hypot(end.x - start.x, end.y - start.y) <= maxPx;
}
