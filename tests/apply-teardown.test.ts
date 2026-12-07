/**
 * cordis 回滚语义的活文档 —— #65 修法的支点。
 *
 * 整个修法押在一个前提上:`apply()` reject 后,cordis **会**回滚该 fiber 已注册的
 * 全部 effect(`Fiber._reload()` catch → `_unload()` → `DisposableList.clear()`),
 * 且回滚按「后注册先执行」进行。
 *
 * 若下面第一条变红,说明前提不成立(换 cordis 大版本时最可能发生),
 * 那时 `TeardownChain` 就不是「兜底」而只是「正常停机路径」用的,必须在 apply
 * 外层补 try/catch —— 所以这条断言必须真跑一次真实 `Context`,不可替身化。
 */
import { Context } from '@deepseek-ai/cordis';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ShutdownSeq, TeardownChain } from '../src/shutdown.js';

const INDEX_SRC = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
const INDEX_LINES = INDEX_SRC.split('\n');

describe('cordis 的 apply 失败语义', () => {
  it('apply 抛错时 cordis 回滚已注册 effect(释放链因此能兜住失败路径)', async () => {
    const ctx = new Context();
    const spy = vi.fn();
    const chain = new TeardownChain();
    chain.add(ShutdownSeq.stopRunner, spy);

    const fiber = ctx.plugin({
      apply: async (c: Context): Promise<void> => {
        // 与 index.ts 同构:最早注册 ⇒ 回滚时最后执行。
        c.effect(() => () => chain.drain());
        throw new Error('boom');
      },
    });
    await fiber.await().catch(() => {
      /* apply reject 由 await() 重抛,这里只关心回滚是否发生 */
    });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('效果回滚是后注册先执行(最早注册的兜底 effect 因此最后跑)', async () => {
    const ctx = new Context();
    const order: string[] = [];

    const fiber = ctx.plugin({
      apply: (c: Context): void => {
        c.effect(() => () => {
          order.push('first-registered');
        });
        c.effect(() => () => {
          order.push('second-registered');
        });
      },
    });
    await fiber.await();
    await fiber.dispose();

    expect(order).toEqual(['second-registered', 'first-registered']);
  });
});

/**
 * 释放顺序回归(正常停机路径的语义不能变)。
 *
 * 期望序列是手写的:若有人调整 `ShutdownSeq` 的数值,这条会红 —— 它咬的是"顺序",
 * 不是"数字"。序号相同的两项(两个 timer)按登记顺序执行,这里不排序它们。
 */
describe('释放链的顺序', () => {
  const expected = ['timers', 'stopRunner', 'embed', 'flushCapture', 'downloader', 'backend', 'ext', 'closeDb', 'trace'] as const;

  it('正常停机按 释放序号 执行,worker 早于关库', async () => {
    const chain = new TeardownChain();
    const order: string[] = [];
    // 与 index.ts 的登记一一对应(登记顺序故意打乱:顺序只认 seq)。
    const pairs: Array<[keyof typeof ShutdownSeq, string]> = [
      ['closeDb', 'closeDb'],
      ['backend', 'backend'],
      ['trace', 'trace'],
      ['downloader', 'downloader'],
      ['ext', 'ext'],
      ['stopRunner', 'stopRunner'],
      ['flushCapture', 'flushCapture'],
      ['embed', 'embed'],
    ];
    for (const [seq, name] of pairs) chain.add(ShutdownSeq[seq], () => { order.push(name); });
    // 两个 timer 同 seq:按登记先后跑。
    chain.add(ShutdownSeq.timers, () => { order.push('timers'); });

    await chain.drain();

    expect(order).toEqual([...expected]);
  });
});

/**
 * 源码级不变量:每个「有句柄的资源」创建点附近必须有登记。
 *
 * 这是 #65 真正的复发闸 —— 新增一个 worker/连接/定时器却忘了登记时,
 * 单测不会跑到 apply 的中途失败路径上,只有这条会红。
 */
describe('index.ts 的登记不变量', () => {
  const points: Array<{ name: string; anchor: RegExp; seq: string }> = [
    { name: 'downloader', anchor: /const downloader = new ModelDownloadQueue/, seq: 'ShutdownSeq.downloader' },
    { name: 'db', anchor: /const db = new MemoryDb\(/, seq: 'ShutdownSeq.closeDb' },
    { name: 'extAssembly', anchor: /const extAssembly = await buildExtAssembly/, seq: 'ShutdownSeq.ext' },
    { name: 'embedManager', anchor: /const embedManager =/, seq: 'ShutdownSeq.embed' },
    { name: 'runner', anchor: /const runner = new MemoryRunner/, seq: 'ShutdownSeq.stopRunner' },
    { name: 'backend', anchor: /let backend: MemoryBackend = new InProcMemoryBackend/, seq: 'ShutdownSeq.backend' },
    { name: 'flushL0', anchor: /let flushL0: \(\(\) => Promise<void>\) \| undefined/, seq: 'ShutdownSeq.flushCapture' },
    { name: 'extWakeTimer', anchor: /let extWakeTimer: ReturnType/, seq: 'ShutdownSeq.timers' },
    { name: 'graphWarmupTimer', anchor: /let graphWarmupTimer: ReturnType/, seq: 'ShutdownSeq.timers' },
  ];

  for (const point of points) {
    it(`${point.name} 创建后 20 行内登记 ${point.seq}`, () => {
      const at = INDEX_LINES.findIndex((line) => point.anchor.test(line));
      expect(at, `未在 src/index.ts 找到 ${point.name} 的创建点`).toBeGreaterThanOrEqual(0);
      // 逐行匹配「真正的登记语句」:不能用 toContain —— 被注释掉的登记行也含该子串,
      // 这样守卫会被注释骗过(实测过一次)。
      const addRe = new RegExp(`^\\s*teardowns\\.add\\(\\s*${point.seq.replace('.', '\\.')}\\b`);
      const window = INDEX_LINES.slice(at, at + 20);
      expect(window.some((line) => addRe.test(line)), `${point.name} 之后 20 行内没有 ${point.seq} 的登记`).toBe(true);
    });
  }

  it('commands 子 fiber 的只读连接有释放', () => {
    expect(INDEX_SRC).toContain('ro?.close()');
  });

  it('旧的末尾统一 effect 与 db.close effect 都已摘除', () => {
    expect(INDEX_SRC).not.toContain('ctx.effect(() => () => db.close())');
    expect(INDEX_SRC).not.toContain('void stores.backend?.dispose();');
  });
});
