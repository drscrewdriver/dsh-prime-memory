/** #95 3D 触屏手势状态机行为级测试：直接重放 start/move/end 序列，断言相机/激活/回调副作用。 */
import { describe, expect, it, vi } from 'vitest';
import { createSceneTouchController, type TouchLike, type TouchListLike } from '../client/src/explorer/scene3d-touch.js';

const p = (x: number, y: number): TouchLike => ({ clientX: x, clientY: y });
const list = (...pts: TouchLike[]): TouchListLike => {
  const o: Record<number, TouchLike> = {};
  pts.forEach((pt, i) => { o[i] = pt; });
  return Object.assign(o, { length: pts.length }) as unknown as TouchListLike;
};

function make() {
  const cam = { dist: 1200, panX: 0, panY: 0 };
  const pick = vi.fn((): string | null => 'n1');
  const activate = vi.fn();
  const changed = vi.fn();
  const toLocal = vi.fn((t: TouchLike) => ({ x: t.clientX, y: t.clientY }));
  const controller = createSceneTouchController({ cam: () => cam, toLocal, pick, activate, changed });
  return { cam, pick, activate, changed, toLocal, controller };
}

describe('createSceneTouchController (#95)', () => {
  it('① single-finger tap activates the picked node', () => {
    const h = make();
    expect(h.controller.start(list(p(100, 100)))).toBe(true);
    h.controller.end(list(), list(p(106, 102)));
    expect(h.activate).toHaveBeenCalledTimes(1);
    expect(h.activate).toHaveBeenCalledWith('n1');
    expect(h.pick).toHaveBeenCalledWith({ x: 106, y: 102 });
  });

  it('② single-finger drag pans by dist-scaled delta and does not activate on release', () => {
    const h = make();
    h.controller.start(list(p(10, 10)));
    expect(h.controller.move(list(p(40, 15)))).toBe(true);
    expect(h.cam.panX).toBe(30);
    expect(h.cam.panY).toBe(5);
    expect(h.changed).toHaveBeenCalled();
    h.controller.end(list(), list(p(40, 15)));
    expect(h.activate).not.toHaveBeenCalled();
  });

  it('③ two-finger pinch updates only cam.dist by span ratio and clamps to [380, 3200]', () => {
    const h = make();
    expect(h.controller.start(list(p(0, 0), p(100, 0)))).toBe(true);
    expect(h.controller.move(list(p(0, 0), p(200, 0)))).toBe(true);
    expect(h.cam.dist).toBe(600);
    expect(h.changed).toHaveBeenCalled();
    expect(h.cam.panX).toBe(0);
    expect(h.cam.panY).toBe(0);
    h.controller.move(list(p(0, 0), p(150, 0)));
    expect(h.cam.dist).toBe(800); // relative to previous span 200
    h.controller.move(list(p(0, 0), p(400, 0)));
    expect(h.cam.dist).toBe(380); // 800 * 150 / 400 = 300, clamped to DIST_MIN
    h.controller.move(list(p(0, 0), p(50, 0)));
    expect(h.cam.dist).toBe(3040); // relative to the clamped frame's span 400: 380 * 400 / 50

    const low = make();
    low.cam.dist = 400;
    low.controller.start(list(p(0, 0), p(100, 0)));
    low.controller.move(list(p(0, 0), p(1000, 0)));
    expect(low.cam.dist).toBe(380);

    const high = make();
    high.cam.dist = 3000;
    high.controller.start(list(p(0, 0), p(100, 0)));
    high.controller.move(list(p(0, 0), p(10, 0)));
    expect(high.cam.dist).toBe(3200);

    const zero = make();
    zero.controller.start(list(p(0, 0), p(100, 0)));
    zero.controller.move(list(p(0, 0), p(0, 0)));
    expect(zero.cam.dist).toBe(1200);
  });

  it('④ pinch ending with one finger left never triggers a tap until all fingers lift', () => {
    const h = make();
    h.controller.start(list(p(0, 0), p(100, 0)));
    h.controller.move(list(p(0, 0), p(200, 0)));
    h.controller.end(list(p(50, 0)), list(p(0, 0)));
    h.controller.end(list(), list(p(50, 0)));
    expect(h.activate).toHaveBeenCalledTimes(0);
    h.controller.start(list(p(10, 10)));
    h.controller.end(list(), list(p(10, 10)));
    expect(h.activate).toHaveBeenCalledTimes(1);
  });

  it('⑤ remaining finger after pinch is re-based for smooth panning and never taps', () => {
    const h = make();
    h.controller.start(list(p(0, 0), p(100, 0)));
    h.controller.end(list(p(60, 20)), list(p(0, 0)));
    h.controller.move(list(p(70, 25)));
    expect(h.cam.panX).toBe(10);
    expect(h.cam.panY).toBe(5); // relative to the remaining finger, not old origin
    h.controller.end(list(), list(p(70, 25)));
    expect(h.activate).not.toHaveBeenCalled();
  });

  it('⑥ cancel/leave clear all gesture state; later taps and pinches use fresh baselines', () => {
    for (const how of ['cancel', 'leave'] as const) {
      const h = make();
      h.controller.start(list(p(0, 0), p(100, 0)));
      h.controller.move(list(p(0, 0), p(200, 0)));
      expect(h.cam.dist).toBe(600);
      h.controller[how]();
      h.controller.start(list(p(10, 10)));
      h.controller.end(list(), list(p(10, 10)));
      expect(h.activate).toHaveBeenCalledTimes(1);
      expect(h.cam.dist).toBe(600);
      h.cam.dist = 1200;
      h.controller.start(list(p(0, 0), p(50, 0)));
      h.controller.move(list(p(0, 0), p(100, 0)));
      expect(h.cam.dist).toBe(600); // fresh span 50→100, unaffected by the old 100→200 pinch
    }
  });

  it('⑦ three-finger start/move returns true without throwing or panicking', () => {
    const h = make();
    expect(h.controller.start(list(p(0, 0), p(10, 0), p(20, 0)))).toBe(true);
    expect(h.controller.move(list(p(0, 0), p(10, 0), p(20, 0)))).toBe(true);
    h.controller.end(list(p(0, 0), p(10, 0)), list(p(20, 0)));
    expect(h.activate).not.toHaveBeenCalled();
  });
});
