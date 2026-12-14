import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerPersonaAuditTimer, type PersonaAuditDeps } from '../src/persona-audit-wiring.js';

function depsWith(enabled: boolean): { deps: PersonaAuditDeps; logger: { warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> } } {
  const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
  const deps = {
    dataDir: '/tmp/persona-audit-none',
    dbPath: '/tmp/persona-audit-none/memory.db',
    cfg: { audit: { enabled, intervalMs: 60_000, windowDays: 7, autoRetire: false }, memExport: { root: '' } },
    logger,
  } as unknown as PersonaAuditDeps;
  return { deps, logger };
}

describe('persona-audit-wiring: 定时器装在 ctx.effect 里', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('定时器随 effect 建立、首轮 5 分钟后跑，dispose 清干净', () => {
    vi.useFakeTimers();
    const { deps } = depsWith(false);
    let disposer: (() => void) | null = null;
    const ctx = { effect: (fn: () => () => void) => { disposer = fn(); } } as never;
    registerPersonaAuditTimer(ctx, deps);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(300_000);
    expect(vi.getTimerCount()).toBe(1); // 首轮 tick 之后挂上 interval
    disposer!();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('开关在 tick 内判：enabled=false 时到点也不产出任何日志/文件', () => {
    vi.useFakeTimers();
    const { deps, logger } = depsWith(false);
    registerPersonaAuditTimer({ effect: (fn: () => () => void) => { fn(); } } as never, deps);
    vi.advanceTimersByTime(900_000);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });
});
