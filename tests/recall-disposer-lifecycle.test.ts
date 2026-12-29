/**
 * issue #102 回归：Agent 销毁后必须释放 systemPrompt.context() disposer，
 * 且插件不能强持有 Agent / 闭包导致其无法被 GC。
 *
 * 这里用最小 cordis 形状的假 ctx 直接驱动 registerRecall；GC 用例无 skip，
 * 取不到 gc 即失败（获准途径：v8.setFlagsFromString('--expose-gc') + vm.runInNewContext('gc')）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import v8 from 'node:v8';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { registerRecall } from '../src/hooks/recall.js';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger } from '../src/types.js';

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pm-recall-disposer-'));
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

interface AgentLike {
  id: string;
  ctx: { systemPrompt: { context: (options: Record<string, unknown>) => () => void } };
}

/** 假宿主为每个 agent 保留的 context 注册：dispose 会撤销注册（清空 options）。 */
interface HostRecord {
  agentId: string;
  options: Record<string, unknown> | null;
  disposeCalls: number;
}

function createAgent(records: HostRecord[], id: string): AgentLike {
  const record: HostRecord = { agentId: id, options: null, disposeCalls: 0 };
  records.push(record);
  const agent: AgentLike = {
    id,
    ctx: {
      systemPrompt: {
        context: (options) => {
          record.options = options;
          return () => {
            record.disposeCalls += 1;
            record.options = null;
          };
        },
      },
    },
  };
  return agent;
}

function makeHarness(ids: string[]) {
  const records: HostRecord[] = [];
  const makeAgent = (id: string): AgentLike => createAgent(records, id);
  const listed: AgentLike[] = ids.map((id) => makeAgent(id));
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const cleanups: Array<(() => void) | undefined> = [];
  const services = new Map<string, unknown>([
    ['agents', { list: () => listed, get: (id: string) => listed.find((a) => a.id === id) }],
  ]);
  const ctx = {
    on: (name: string, cb: (...args: unknown[]) => unknown) => {
      const arr = handlers.get(name) ?? [];
      arr.push(cb);
      handlers.set(name, arr);
      return () => {};
    },
    get: (name: string) => services.get(name),
    effect: (cb: () => (() => void) | undefined) => {
      cleanups.push(cb());
    },
  } as unknown as Context;
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as MemoryLogger;
  registerRecall(
    ctx,
    { recall: {} } as unknown as MemoryConfig,
    {
      l1: {} as never,
      scenes: { chat: {} as never, work: {} as never },
      persona: { chat: {} as never, work: {} as never },
    },
    logger,
    { get: () => ({ enabled: true }) } as never,
    { get: () => 'auto', resolvedRecall: () => true, hasEntry: () => false } as never,
    dir!,
  );
  const emit = (name: string, ...args: unknown[]): void => {
    for (const cb of handlers.get(name) ?? []) cb(...args);
  };
  const cleanup = (): void => {
    for (const fn of cleanups.splice(0)) fn?.();
  };
  return { records, makeAgent, listed, agents: listed, emit, cleanup };
}

function setUp(ids: string[]) {
  return makeHarness(ids);
}

describe('#102 disposer 生命周期', () => {
  it('agent/disposed 后对应 disposer 恰好释放一次；重复 disposed 与未知 agent 不抛', async () => {
    const { agents, records, emit } = await setUp(['sess-1']);
    expect(records[0]?.disposeCalls).toBe(0);

    expect(() => emit('agent/disposed', { agent: agents[0] })).not.toThrow();
    expect(records[0]?.disposeCalls).toBe(1);

    expect(() => emit('agent/disposed', { agent: agents[0] })).not.toThrow();
    expect(() => emit('agent/disposed', { agent: { id: 'ghost', ctx: {} } })).not.toThrow();
    expect(records[0]?.disposeCalls).toBe(1);
  });

  it('同 id 的新旧 Agent 按对象身份隔离：旧实例 disposed 不释放新实例', async () => {
    const { agents, records, emit } = await setUp(['sess-1', 'sess-1']);
    expect(records).toHaveLength(2);
    const [oldAgent, newAgent] = agents;
    const [oldRec, newRec] = records;

    emit('agent/disposed', { agent: oldAgent });
    expect(oldRec?.disposeCalls).toBe(1);
    expect(newRec?.disposeCalls).toBe(0);

    emit('agent/disposed', { agent: oldAgent });
    expect(newRec?.disposeCalls).toBe(0);

    emit('agent/disposed', { agent: newAgent });
    expect(newRec?.disposeCalls).toBe(1);
  });

  it('插件热卸载 cleanup 释放仍存活 Agent 的注册，且之后的 disposed 不重复释放', async () => {
    const { agents, records, emit, cleanup } = await setUp(['sess-a', 'sess-b']);
    expect(records.map((r) => r.disposeCalls)).toEqual([0, 0]);

    cleanup();
    expect(records.map((r) => r.disposeCalls)).toEqual([1, 1]);

    expect(() => emit('agent/disposed', { agent: agents[0] })).not.toThrow();
    expect(records[0]?.disposeCalls).toBe(1);
  });

  it('未注册 Agent 上的 disposed 不抛（无 entry 直接返回）', async () => {
    const { emit } = await setUp([]);
    expect(() => emit('agent/disposed', { agent: { id: 'never', ctx: {} } })).not.toThrow();
  });

  it('同一 Agent 重复 agent/created 不重复注册 context', async () => {
    const { agents, records, emit } = await setUp(['sess-1']);
    expect(records).toHaveLength(1);
    emit('agent/created', { agent: agents[0] });
    expect(records).toHaveLength(1);
  });

  it('系统提示 text() 读到的画像内容使用捕获的 agent id', async () => {
    const { records, emit, agents } = await setUp(['sess-1']);
    const text = records[0]?.options?.text as (() => string) | undefined;
    expect(typeof text).toBe('function');
    // stores 为空时画像为空串，但回调应可正常执行（不抛）。
    expect(() => text?.()).not.toThrow();
    emit('agent/disposed', { agent: agents[0] });
  });
});

/** 在独立栈帧里建 Agent 并注册，只把 WeakRef 交回；避免测试函数自己的栈槽钉住 Agent。 */
function registeredThenDrop(h: ReturnType<typeof makeHarness>, id: string, fireDisposed: boolean): WeakRef<object> {
  const agent = h.makeAgent(id);
  h.listed.push(agent);
  h.emit('agent/created', { agent });
  const ref = new WeakRef(agent);
  if (fireDisposed) h.emit('agent/disposed', { agent });
  return ref;
}

describe('#102 GC：不卸载插件也可回收', () => {
  const gc: () => void = (() => {
    v8.setFlagsFromString('--expose-gc');
    const fn = vm.runInNewContext('gc') as unknown;
    if (typeof fn !== 'function') throw new Error('gc 不可用：--expose-gc + vm 未取到可调用 gc');
    return fn as () => void;
  })();

  async function collected(ref: WeakRef<object>): Promise<boolean> {
    for (let i = 0; i < 50; i += 1) {
      if (ref.deref() === undefined) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
      gc();
    }
    return ref.deref() === undefined;
  }

  it('agent/disposed 后丢弃强引用：插件存活（未 cleanup）时 Agent 被 GC', async () => {
    const h = makeHarness([]);
    try {
      const ref = registeredThenDrop(h, 'sess-gc-1', true);
      expect(h.records[0]?.disposeCalls).toBe(1);
      expect(h.records[0]?.options).toBeNull();
      h.listed.length = 0;
      expect(await collected(ref)).toBe(true);
    } finally {
      h.listed.length = 0;
      h.cleanup();
    }
  });

  it('未收到 disposed 事件也不强持有 Agent：只捕获 id 的回调让 Agent 可回收', async () => {
    const h = makeHarness([]);
    try {
      const ref = registeredThenDrop(h, 'sess-gc-2', false);
      expect(h.records[0]?.options).not.toBeNull();
      h.listed.length = 0;
      expect(await collected(ref)).toBe(true);
    } finally {
      h.listed.length = 0;
      h.cleanup();
    }
  });
});
