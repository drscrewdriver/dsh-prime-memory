/**
 * #83 悬浮卡「已捕获轮次」验收面：
 * - watermark 记 (sid,5,6) → dsh-memory/session-stats 返回 capturedTurns===5，l0Count 仍为 0；
 * - 旧宿主/旧桩缺 capturedTurns → 回退 0，不抛；
 * - index.ts 注入表达式钉死为零 I/O 的 l0Watermark.maxTurn。
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { registerMemoryRpc, type SessionInfoSource } from '../src/stats.js';
import { MemoryDb } from '../src/store/sqlite.js';
import { SessionModeStore } from '../src/store/session-modes.js';
import { emptyOccupancyLedger } from '../src/util/context-occupancy.js';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger } from '../src/types.js';

const noopLogger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {} };
let root = '';
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function harness(override?: Partial<SessionInfoSource>) {
  if (!root) root = await mkdtemp(join(tmpdir(), 'dsh-captured-turns-'));
  const dir = join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  const db = new MemoryDb(join(dir, 'memory.db'), 0);
  db.init();
  const modes = new SessionModeStore(dir, 'auto');
  await modes.init();
  const cfg = { dataDir: dir, family: 'auto', recall: { enabled: true } } as unknown as MemoryConfig;
  const state = { forFamily: () => ({ lastExtractAt: 0 }) };
  const sessionInfo: SessionInfoSource = {
    recallStats: () => undefined,
    memoryOccupancy: () => emptyOccupancyLedger(),
    runnerView: () => ({ pendingSlice: 0, parkedSlices: 0, threshold: null, producedRecords: 0, lastDistillAt: null }),
    l0Count: async () => 0,
    capturedTurns: (sid) => db.l0Watermark.maxTurn(sid) ?? 0,
    capabilities: () => ({ ftsSearch: true, vectorSearch: false }),
    ...override,
  };
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
  const ctx = {
    get: (name: string) => {
      if (name === 'webServer') {
        return {
          register: (route: { handler: (req: unknown, res: unknown) => Promise<void> }) => {
            handler = route.handler;
            return () => {};
          },
        };
      }
      return undefined;
    },
    on: () => () => {},
    effect: (fn: () => (() => void) | void) => {
      const d = fn();
      return typeof d === 'function' ? d : () => {};
    },
    llm: {} as never,
  } as unknown as Parameters<typeof registerMemoryRpc>[0];
  registerMemoryRpc(
    ctx,
    cfg,
    { state, graph: db.graphStore } as never,
    noopLogger,
    undefined,
    undefined,
    modes,
    dir,
    undefined,
    undefined,
    sessionInfo,
  );
  const call = async (endpoint: string, payload?: unknown): Promise<unknown> => {
    const req = new PassThrough() as PassThrough & { headers: Record<string, string>; method: string; url: string };
    req.headers = { host: 'localhost' };
    req.method = 'POST';
    req.url = `/dsh-memory/rpc/${endpoint.slice('dsh-memory/'.length)}`;
    req.end(JSON.stringify(payload ?? {}));
    const captured = { statusCode: 0, body: '' };
    const res = {
      writeHead(status: number) {
        captured.statusCode = status;
      },
      end(body?: string) {
        captured.body = body ?? '';
      },
    };
    await handler!(req as unknown, res as unknown);
    const parsed = JSON.parse(captured.body) as { ok: boolean; value?: unknown; error?: { message: string } };
    if (captured.statusCode !== 200 || !parsed.ok) throw new Error(parsed.error?.message ?? `HTTP ${captured.statusCode}`);
    return parsed.value;
  };
  return { db, call };
}

describe('#83 session-stats capturedTurns', () => {
  it('watermark (sid,5,6) → capturedTurns===5；l0Count 仍为 0', async () => {
    const h = await harness();
    h.db.l0Watermark.record('sid-wm', 5, 6);
    const r = (await h.call('dsh-memory/session-stats', { sessionId: 'sid-wm' })) as {
      supported: boolean;
      capturedTurns: number;
      l0Count: number;
    };
    expect(r.supported).toBe(true);
    expect(r.capturedTurns).toBe(5);
    expect(r.l0Count).toBe(0);
    // 未登记过水位的会话 → 0，不抛
    const empty = (await h.call('dsh-memory/session-stats', { sessionId: 'sid-none' })) as { capturedTurns: number };
    expect(empty.capturedTurns).toBe(0);
    h.db.close();
  });

  it('SessionInfoSource 未提供 capturedTurns（旧装配/旧桩）→ 回退 0，l0Count 照旧', async () => {
    // 用 legacy source 覆盖 harness 的 capturedTurns（undefined 覆盖后 source 上即无该能力）
    const legacy: SessionInfoSource = {
      recallStats: () => undefined,
      memoryOccupancy: () => emptyOccupancyLedger(),
      runnerView: () => ({ pendingSlice: 0, parkedSlices: 0, threshold: null, producedRecords: 0, lastDistillAt: null }),
      l0Count: async () => 7,
      capabilities: () => ({ ftsSearch: true, vectorSearch: false }),
    };
    const h = await harness({ ...legacy, capturedTurns: undefined });
    const r = (await h.call('dsh-memory/session-stats', { sessionId: 'sid-wm' })) as { capturedTurns: number; l0Count: number };
    expect(r.capturedTurns).toBe(0);
    expect(r.l0Count).toBe(7);
    h.db.close();
  });

  it('index.ts 注入走零 I/O 的 l0Watermark.maxTurn（源码钉死）', () => {
    const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(src).toContain('capturedTurns: (sid) => db.l0Watermark.maxTurn(sid) ?? 0,');
  });
});
