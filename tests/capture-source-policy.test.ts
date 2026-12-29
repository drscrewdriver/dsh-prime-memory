/**
 * issue #97 捕获侧来源准入（registerCapture）：
 * 默认排除子代理（不缓冲/不写水位/不 enqueue 并持久 excluded）；agentPreset 名单命中排除；
 * inherit 时按父链 owner 的档位/排除（off/excluded 跳过、work/chat 用 owner 档位）；
 * resume 对账与实时路径同判；普通根会话与 fork 不被误判；启动 agents.list 做同样准入。
 */
import { describe, expect, it } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { registerCapture } from '../src/hooks/capture.js';
import type { CaptureSourcePolicy } from '../src/hooks/session-source.js';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger } from '../src/types.js';

type Mode = 'auto' | 'chat' | 'work' | 'off';
interface ModeEntry {
  mode: Mode;
  excluded?: boolean;
}
interface SessionLike {
  id: string;
  header?: Record<string, unknown>;
  snapshotEvents?: () => SessionEvent[];
}

let seq = 0;
function ev(type: string, data: unknown): SessionEvent {
  seq += 1;
  return { type, seq, time: Date.now(), data } as unknown as SessionEvent;
}
function bracket(turn: number, text: string, reason = 'completed'): SessionEvent[] {
  return [
    ev('turn/start', { turn }),
    ev('user/message', {
      id: 'm-' + ++seq,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    }),
    ev('assistant/message', {
      message: { role: 'assistant', content: [{ type: 'text', text: 'reply-' + text }] },
      turn: undefined,
      step: undefined,
    }),
    ev('turn/end', { turn, reason: { kind: reason } }),
  ];
}

function makeModes(entries: Record<string, ModeEntry> = {}, defaultMode: Mode = 'auto') {
  const map = new Map<string, ModeEntry>(Object.entries(entries).map(([k, v]) => [k, { ...v }]));
  const setExcludedCalls: Array<[string, boolean | undefined]> = [];
  return {
    map,
    setExcludedCalls,
    hasEntry: (id: string) => map.has(id),
    get: (id: string) => map.get(id)?.mode ?? defaultMode,
    isExcluded: (id: string) => map.get(id)?.excluded === true,
    setExcluded: (id: string, v: boolean | undefined) => {
      setExcludedCalls.push([id, v]);
      if (v === undefined) return;
      const e = map.get(id);
      map.set(id, { mode: e?.mode ?? defaultMode, excluded: v === true ? true : undefined });
    },
  };
}

const DEFAULT_POLICY: CaptureSourcePolicy = { subagent: 'exclude', excludeAgentPresets: [] };
const INHERIT: CaptureSourcePolicy = { subagent: 'inherit', excludeAgentPresets: [] };

function makeDeps(opts: {
  policy?: CaptureSourcePolicy;
  entries?: Record<string, ModeEntry>;
  defaultMode?: Mode;
  startupAgents?: Array<{ session: SessionLike }>;
} = {}) {
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const modes = makeModes(opts.entries, opts.defaultMode);
  const listed = opts.startupAgents ?? [];
  const byId = new Map<string, unknown>();
  const ctx = {
    on: (name: string, cb: (...args: unknown[]) => unknown) => {
      const arr = handlers.get(name) ?? [];
      arr.push(cb);
      handlers.set(name, arr);
      return () => {};
    },
    get: (name: string) =>
      name === 'agents'
        ? { list: () => listed, get: (id: string) => byId.get(id) }
        : undefined,
  } as unknown as Context;
  const recorded: Array<{ sid: string; turn: number }> = [];
  let maxTurn: number | undefined;
  const watermark = {
    record: (sid: string, turn: number) => recorded.push({ sid, turn }),
    maxTurn: () => maxTurn,
    hasAny: () => false,
  };
  const enqueued: Array<{ sid: string; messages: Array<{ role: string; content: string }>; mode: string }> = [];
  const runner = { enqueue: (sid: string, messages: never[], mode: string) => enqueued.push({ sid, messages, mode }) };
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as MemoryLogger;
  const live = { get: () => ({ enabled: true, capture: true, distill: true, recall: true }) };
  const cfg = {
    capture: {
      enabled: true,
      maxMessageChars: 4000,
      stripCodeBlocks: true,
      sources: opts.policy ?? DEFAULT_POLICY,
    },
  } as unknown as MemoryConfig;
  registerCapture(ctx, cfg, runner as never, watermark as never, logger, live as never, modes as never);
  const emit = (name: string, ...args: unknown[]): void => {
    for (const cb of handlers.get(name) ?? []) cb(...args);
  };
  const emitAsync = async (name: string, ...args: unknown[]): Promise<void> => {
    for (const cb of handlers.get(name) ?? []) await cb(...args);
  };
  const sendTurn = (session: SessionLike, turn = 1, text = 'hello', reason = 'completed'): void => {
    for (const e of bracket(turn, text, reason)) emit('session/event', session, e);
  };
  return { modes, recorded, enqueued, byId, emit, emitAsync, sendTurn, setMaxTurn: (v: number | undefined) => { maxTurn = v; } };
}

describe('capture 默认来源排除', () => {
  it('子代理 session/event：不缓冲、不写水位、不 enqueue，并持久 excluded（只写一次）', () => {
    const d = makeDeps();
    const session: SessionLike = {
      id: 'child-1',
      header: { origin: 'subagent', delegationDepth: 1, parentSession: 'parent' },
    };
    d.sendTurn(session, 1);
    d.sendTurn(session, 2);
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);
    expect(d.modes.isExcluded('child-1')).toBe(true);
    expect(d.modes.setExcludedCalls).toEqual([['child-1', true]]);
  });

  it('agent/created 入口先准入：delegationDepth>0 即 excluded，与 source 无关', async () => {
    const d = makeDeps();
    const session: SessionLike = { id: 'child-2', header: { delegationDepth: 2 } };
    await d.emitAsync('agent/created', { agent: { id: 'child-2', session }, source: 'startup' });
    expect(d.modes.isExcluded('child-2')).toBe(true);
    expect(d.modes.setExcludedCalls).toEqual([['child-2', true]]);
    d.sendTurn(session, 1);
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);
  });

  it('启动 agents.list() 也做来源准入：已存在的子代理被排除，根会话不受影响', () => {
    const d = makeDeps({
      startupAgents: [
        { session: { id: 'child-start', header: { origin: 'subagent' } } },
        { session: { id: 'root-start', header: {} } },
      ],
    });
    expect(d.modes.isExcluded('child-start')).toBe(true);
    expect(d.modes.isExcluded('root-start')).toBe(false);
  });

  it('fork（parentSession+isSeeded，无 subagent 标记）与普通根会话不被排除、照常捕获', () => {
    const d = makeDeps();
    d.sendTurn({ id: 'fork-1', header: { parentSession: 'p', isSeeded: true } }, 1, 'fork');
    d.sendTurn({ id: 'root-1', header: {} }, 1, 'root');
    expect(d.modes.isExcluded('fork-1')).toBe(false);
    expect(d.modes.isExcluded('root-1')).toBe(false);
    expect(d.modes.setExcludedCalls).toEqual([]);
    expect(d.enqueued.map((e) => e.sid)).toEqual(['fork-1', 'root-1']);
    expect(d.enqueued.every((e) => e.mode === 'auto')).toBe(true);
    expect(d.recorded.map((r) => r.sid)).toEqual(['fork-1', 'root-1']);
  });

  it('agentPreset 名单命中排除（根会话也拦）；未命中照常', () => {
    const d = makeDeps({ policy: { subagent: 'exclude', excludeAgentPresets: ['cron-job', 'headless'] } });
    d.sendTurn({ id: 'cron-1', header: { agentPreset: 'cron-job' } }, 1, 'cron');
    expect(d.modes.isExcluded('cron-1')).toBe(true);
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);

    d.sendTurn({ id: 'normal-1', header: { agentPreset: 'chat' } }, 1, 'normal');
    expect(d.modes.isExcluded('normal-1')).toBe(false);
    expect(d.enqueued.map((e) => e.sid)).toEqual(['normal-1']);
    expect(d.recorded.map((r) => r.sid)).toEqual(['normal-1']);
  });

  it('自动排除写入持久 excluded：rebuild/ruminate 既有 isExcluded 闸门读到 true', () => {
    const d = makeDeps();
    d.sendTurn({ id: 'child-gate', header: { origin: 'subagent' } }, 1);
    expect(d.modes.isExcluded('child-gate')).toBe(true);
    expect(d.modes.setExcludedCalls).toEqual([['child-gate', true]]);
    // 既有 rebuild.ts / ruminate.ts 以 modes.isExcluded(sessionId) 为闸门；上面即其读取到的持久结论。
  });
});

describe('capture inherit：沿父链 owner 取档位/排除', () => {
  it('父显式 off → inherit 子代理不捕获（无水位无 enqueue，不把子代理误标 excluded）', () => {
    const d = makeDeps({ policy: INHERIT, entries: { parent: { mode: 'off' } } });
    d.sendTurn({ id: 'child-off', header: { origin: 'subagent', parentSession: 'parent' } }, 1);
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);
    expect(d.modes.isExcluded('child-off')).toBe(false);
    expect(d.modes.setExcludedCalls).toEqual([]);
  });

  it('父显式 work → inherit 子代理用 owner 档位 work，水位/排队的 sid 仍是子代理自身', () => {
    const d = makeDeps({ policy: INHERIT, entries: { parent: { mode: 'work' } } });
    d.sendTurn(
      { id: 'child-work', header: { origin: 'subagent', delegationDepth: 1, parentSession: 'parent' } },
      3,
      'hello-work',
    );
    expect(d.enqueued).toHaveLength(1);
    expect(d.enqueued[0].sid).toBe('child-work');
    expect(d.enqueued[0].mode).toBe('work');
    expect(d.recorded.map((r) => ({ sid: r.sid, turn: r.turn }))).toEqual([{ sid: 'child-work', turn: 3 }]);
  });

  it('父被持久 excluded → inherit 子代理不捕获', () => {
    const d = makeDeps({ policy: INHERIT, entries: { parent: { mode: 'auto', excluded: true } } });
    d.sendTurn({ id: 'child-ex', header: { origin: 'subagent', parentSession: 'parent' } }, 1);
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);
    expect(d.modes.isExcluded('child-ex')).toBe(false);
  });

  it('多级父链：中间层无显式条目，上溯到祖父显式 chat 并沿用其档位', () => {
    const d = makeDeps({ policy: INHERIT, entries: { grand: { mode: 'chat' } } });
    d.byId.set('mid', { id: 'mid', session: { header: { parentSession: 'grand' } } });
    d.sendTurn({ id: 'grandchild', header: { origin: 'subagent', parentSession: 'mid' } }, 2, 'hi');
    expect(d.enqueued).toHaveLength(1);
    expect(d.enqueued[0].sid).toBe('grandchild');
    expect(d.enqueued[0].mode).toBe('chat');
  });

  it('根会话在 inherit 策略下不受影响（自身 auto 正常捕获）', () => {
    const d = makeDeps({ policy: INHERIT });
    d.sendTurn({ id: 'root-inherit', header: {} }, 1, 'root');
    expect(d.enqueued).toHaveLength(1);
    expect(d.enqueued[0].mode).toBe('auto');
  });
});

describe('capture resume 对账与实时同一来源/继承判定', () => {
  it('默认排除：resume 的子代理不恢复尾轮、不写水位、不 enqueue，并持久 excluded', async () => {
    const d = makeDeps();
    const events = bracket(2, 'recovered', 'interrupted');
    const session: SessionLike = { id: 'child-resume', header: { origin: 'subagent' }, snapshotEvents: () => events };
    await d.emitAsync('agent/created', { agent: { id: 'child-resume', session }, source: 'resume' });
    expect(d.modes.isExcluded('child-resume')).toBe(true);
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);
  });

  it('inherit + 父 off：resume 不恢复（owner off 同样拦在恢复之前）', async () => {
    const d = makeDeps({ policy: INHERIT, entries: { parent: { mode: 'off' } } });
    d.setMaxTurn(1);
    const events = bracket(2, 'recovered', 'interrupted');
    const session: SessionLike = {
      id: 'child-resume-off',
      header: { origin: 'subagent', parentSession: 'parent' },
      snapshotEvents: () => events,
    };
    await d.emitAsync('agent/created', { agent: { id: 'child-resume-off', session }, source: 'resume' });
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);
  });

  it('inherit + 父 work：resume 恢复尾轮并以 owner 档位 work 入队', async () => {
    const d = makeDeps({ policy: INHERIT, entries: { parent: { mode: 'work' } } });
    d.setMaxTurn(1);
    const events = [...bracket(1, 'old', 'interrupted'), ...bracket(2, 'recovered', 'interrupted')];
    const session: SessionLike = {
      id: 'child-resume-work',
      header: { origin: 'subagent', delegationDepth: 1, parentSession: 'parent' },
      snapshotEvents: () => events,
    };
    await d.emitAsync('agent/created', { agent: { id: 'child-resume-work', session }, source: 'resume' });
    expect(d.recorded.map((r) => ({ sid: r.sid, turn: r.turn }))).toEqual([{ sid: 'child-resume-work', turn: 2 }]);
    expect(d.enqueued).toHaveLength(1);
    expect(d.enqueued[0].sid).toBe('child-resume-work');
    expect(d.enqueued[0].mode).toBe('work');
  });

  it('agentPreset 命中的自动化会话 resume 也不恢复', async () => {
    const d = makeDeps({ policy: { subagent: 'exclude', excludeAgentPresets: ['cron-job'] } });
    d.setMaxTurn(1);
    const events = bracket(2, 'recovered', 'interrupted');
    const session: SessionLike = { id: 'cron-resume', header: { agentPreset: 'cron-job' }, snapshotEvents: () => events };
    await d.emitAsync('agent/created', { agent: { id: 'cron-resume', session }, source: 'resume' });
    expect(d.modes.isExcluded('cron-resume')).toBe(true);
    expect(d.enqueued).toHaveLength(0);
    expect(d.recorded).toHaveLength(0);
  });
});
