import { describe, expect, it, vi } from 'vitest';
import { settleShadow } from '../src/ext-memory/reconciler.js';
import { normContentKey } from '../src/ext-memory/util.js';
import type { ExternalMemoryDriver, ExtSpace } from '../src/ext-memory/types.js';
import type { ExtShadowRow, ExtSyncStore } from '../src/ext-memory/schema.js';

const SPACE = { spaceId: 'space-1', kind: 'profile' } as unknown as ExtSpace;

function shadowRow(over: Partial<Record<string, unknown>> = {}): ExtShadowRow {
  return {
    shadowId: 'sh1',
    driverId: 'drv1',
    spaceId: 'space-1',
    recordId: 'rec1',
    extKey: 'k1',
    externalId: undefined,
    aliasOf: undefined,
    extUri: undefined,
    dbDigest: 'd',
    extDigest: undefined,
    contentNorm: normContentKey('Hello World'),
    syncState: 'pending',
    lastSyncedAt: undefined,
    pendingOp: 'op-1',
    settleDeadline: 1000,
    ...over,
  } as unknown as ExtShadowRow;
}

function ctxWith(now: number) {
  const upserts: Array<Record<string, unknown>> = [];
  const ext = { upsertShadow: (row: Record<string, unknown>) => { upserts.push(row); } } as unknown as ExtSyncStore;
  return { ctx: { ext, scanLimit: 10, now }, upserts };
}

function driverWith(list: () => Promise<{ hits: Array<{ content: string; externalId: string }>; hasMore: boolean }>, spy = vi.fn()) {
  const wrapped = vi.fn(async () => { spy(); return list(); });
  return { id: 'drv1', list: wrapped } as unknown as ExternalMemoryDriver;
}

describe('settleShadow: awaiting-settle 按内容指纹回捞', () => {
  it('指纹命中即补链：externalId 落账、影子翻 clean', async () => {
    const { ctx, upserts } = ctxWith(500);
    const out = await settleShadow(driverWith(async () => ({ hits: [{ content: 'Hello World', externalId: 'ext-1' }], hasMore: false })), SPACE, shadowRow(), ctx);
    expect(out).toBe('linked');
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.externalId).toBe('ext-1');
    expect(upserts[0]!.syncState).toBe('clean');
  });

  it('未命中且未到期保持 pending，不写影子', async () => {
    const { ctx, upserts } = ctxWith(500);
    const out = await settleShadow(driverWith(async () => ({ hits: [], hasMore: false })), SPACE, shadowRow(), ctx);
    expect(out).toBe('pending');
    expect(upserts).toHaveLength(0);
  });

  it('未命中且已过期转 orphan 挂账（不猜）', async () => {
    const { ctx, upserts } = ctxWith(2000);
    const out = await settleShadow(driverWith(async () => ({ hits: [], hasMore: false })), SPACE, shadowRow(), ctx);
    expect(out).toBe('orphan');
    expect(upserts[0]!.syncState).toBe('orphan');
  });

  it('没有内容指纹时根本不扫远端', async () => {
    const spy = vi.fn();
    const { ctx } = ctxWith(500);
    const out = await settleShadow(driverWith(async () => ({ hits: [], hasMore: false }), spy), SPACE, shadowRow({ contentNorm: '' }), ctx);
    expect(out).toBe('pending');
    expect(spy).not.toHaveBeenCalled();
  });

  it('list 抖动只记 warn 并按 pending 处理，不冒泡', async () => {
    const { ctx } = ctxWith(500);
    const warn = vi.fn();
    const driver = { id: 'drv1', list: async () => { throw new Error('boom'); } } as unknown as ExternalMemoryDriver;
    const out = await settleShadow(driver, SPACE, shadowRow(), { ...ctx, logger: { warn, info: vi.fn(), debug: vi.fn() } as never });
    expect(out).toBe('pending');
    expect(warn).toHaveBeenCalled();
  });
});
