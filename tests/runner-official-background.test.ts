/**
 * runner 背景窗读切测试(0.4 线):官方 readSession 行的形状映射、
 * 切片轮次剔除、截尾与空窗降级口径。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryRunner, type MemoryStores } from '../src/pipeline/runner.js';
import { OfficialSessionGateway } from '../src/official/session.js';
import type { Context } from '@deepseek-ai/cordis';
import type { ConversationMessage, MemoryLogger } from '../src/types.js';
import type { MemoryConfig } from '../src/config.js';

let dir: string;
async function tmp(): Promise<string> {
  if (!dir) dir = await mkdtemp(join(tmpdir(), 'dsh-official-bg-'));
  return dir;
}
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

const noopLogger: MemoryLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function gatewayWith(snapshot: unknown): OfficialSessionGateway {
  return new OfficialSessionGateway({
    getQuery: () => ({ readSession: async () => snapshot, listSessions: async () => [] }),
  });
}

async function makeRunner(official: OfficialSessionGateway): Promise<MemoryRunner> {
  const stores = {
    official,
    l1: {} as never,
    scenes: {} as never,
    persona: {} as never,
    state: {} as never,
  } as unknown as MemoryStores;
  const ctx = { effect: () => () => {} } as unknown as Context;
  const cfg = { dataDir: await tmp(), extract: { enabled: true, minMessages: 2, backgroundMessages: 3 } } as unknown as MemoryConfig;
  return new MemoryRunner(ctx, cfg, stores, noopLogger, { get: () => ({}) } as never);
}

async function backgroundOf(runner: MemoryRunner, sessionId: string, n: number, sliceTurns: ReadonlySet<number>): Promise<ConversationMessage[]> {
  const inner = runner as unknown as {
    officialBackground(sid: string, n: number, turns: ReadonlySet<number>): Promise<ConversationMessage[]>;
  };
  return inner.officialBackground(sessionId, n, sliceTurns);
}

function snapshotOf(events: unknown[]): unknown {
  return { session: { id: 's1' }, events };
}

const events = [
  { type: 'step/start', seq: 0, time: 900, data: { turn: 1, step: 0 } },
  { type: 'user/message', seq: 1, time: 1000, data: { content: '背景一' } },
  { type: 'step/start', seq: 2, time: 1001, data: { turn: 1, step: 1 } },
  { type: 'assistant/message', seq: 3, time: 1001, data: { message: { content: [{ type: 'text', text: '背景二' }] } } },
  { type: 'step/start', seq: 4, time: 1002, data: { turn: 2, step: 0 } },
  { type: 'tool/call', seq: 5, time: 1002, data: { message: { content: [{ type: 'text', text: '工具噪声' }] } } },
  { type: 'user/message', seq: 6, time: 1003, data: { content: '切片轮消息' } },
  { type: 'step/start', seq: 7, time: 1004, data: { turn: 3, step: 0 } },
  { type: 'assistant/message', seq: 8, time: 1004, data: { message: { content: [{ type: 'text', text: '尾段' }] } } },
];

describe('runner 背景窗读切(官方 readSession)', () => {
  it('形状映射 + 切片轮次整轮剔除 + 截尾保尾段', async () => {
    const runner = await makeRunner(gatewayWith(snapshotOf(events)));
    const out = await backgroundOf(runner, 's1', 3, new Set([2]));
    expect(out.map((m) => m.content)).toEqual(['背景一', '背景二', '尾段']);
    expect(out[2]!.id).toBe('session:s1:8');
    expect(out[2]!.anchor).toEqual({ sessionId: 's1', turn: 3 });
  });

  it('服务缺席/拉取失败 → 空窗降级 warn,不抛', async () => {
    const runnerAbsent = await makeRunner(new OfficialSessionGateway({}));
    expect(await backgroundOf(runnerAbsent, 's1', 3, new Set())).toEqual([]);
    const runnerFail = await makeRunner(new OfficialSessionGateway({
      getQuery: () => ({ readSession: async () => { throw new Error('boom'); } }),
    }));
    const warns: string[] = [];
    (runnerFail as unknown as { logger: MemoryLogger }).logger = { ...noopLogger, warn: (m: string) => warns.push(m) };
    expect(await backgroundOf(runnerFail, 's1', 3, new Set())).toEqual([]);
    expect(warns.some((m) => m.includes('背景窗') && m.includes('空窗降级'))).toBe(true);
  });

  it('n<=0 直接空(不发请求)', async () => {
    let calls = 0;
    const runner = await makeRunner(new OfficialSessionGateway({
      getQuery: () => ({ readSession: async () => { calls += 1; return snapshotOf(events); } }),
    }));
    expect(await backgroundOf(runner, 's1', 0, new Set())).toEqual([]);
    expect(calls).toBe(0);
  });
});
