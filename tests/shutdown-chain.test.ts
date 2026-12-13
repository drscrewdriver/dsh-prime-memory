/**
 * 启动期释放链(#65)。
 *
 * 为什么钉这条:`apply()` 的可失败窗口很长(十余处 await + 工具注册),而释放登记
 * 只能发生在**创建点**;原来那段统一 effect 在 apply reject 时根本没登记过 —— 于是
 * 后台 Worker 线程、嵌入管理器、外部驱动、定时器、db 连接全部泄漏(issue #65 里
 * `ECONNRESET` / `EPIPE` 的现场就是它)。
 *
 * 释放链把「顺序」从注册顺序里摘出来:seq 显式给出,不押在 cordis 的 LIFO 上。
 * 本文件只钉链本身的语义;「apply 抛错时 cordis 真的会回滚」在 apply-teardown.test.ts。
 */
import { describe, expect, it, vi } from 'vitest';
import { ShutdownSeq, TeardownChain } from '../src/shutdown.js';

describe('TeardownChain.drain', () => {
  it('按 seq 升序执行,与 add 顺序无关', async () => {
    const chain = new TeardownChain();
    const order: string[] = [];
    chain.add(ShutdownSeq.backend, () => {
      order.push('backend');
    });
    chain.add(ShutdownSeq.stopRunner, () => {
      order.push('stopRunner');
    });
    chain.add(ShutdownSeq.downloader, () => {
      order.push('downloader');
    });

    await chain.drain();

    expect(order).toEqual(['stopRunner', 'downloader', 'backend']);
  });

  it('重复 drain 只执行一次(失败路径与正常路径可能各来一次)', async () => {
    const chain = new TeardownChain();
    const spy = vi.fn();
    chain.add(ShutdownSeq.closeDb, spy);

    await Promise.all([chain.drain(), chain.drain()]);
    await chain.drain();

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('单项抛错不阻断后续项,onError 收到一次', async () => {
    const chain = new TeardownChain();
    const order: string[] = [];
    const boom = new Error('boom');
    const onError = vi.fn();
    chain.add(10, () => {
      order.push('first');
    });
    chain.add(20, () => {
      order.push('second');
      throw boom;
    });
    chain.add(30, () => {
      order.push('third');
    });

    await chain.drain(onError);

    expect(order).toEqual(['first', 'second', 'third']);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(boom);
  });

  it('异步 disposer 被 await 后才跑下一项', async () => {
    const chain = new TeardownChain();
    const order: string[] = [];
    chain.add(10, async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('slow');
    });
    chain.add(20, () => {
      order.push('fast');
    });

    await chain.drain();

    expect(order).toEqual(['slow', 'fast']);
  });
});

describe('ShutdownSeq', () => {
  it('worker 必须早于关库:backend < ext < closeDb', () => {
    expect(ShutdownSeq.backend).toBeLessThan(ShutdownSeq.ext);
    expect(ShutdownSeq.ext).toBeLessThan(ShutdownSeq.closeDb);
  });

  it('定时器最先撤,以免孤儿回调碰已关资源', () => {
    for (const key of ['stopRunner', 'embed', 'flushCapture', 'backend', 'ext', 'closeDb'] as const) {
      expect(ShutdownSeq.timers).toBeLessThan(ShutdownSeq[key]);
    }
  });

  it('捕获串行链先冲刷,再关 worker 与库', () => {
    expect(ShutdownSeq.flushCapture).toBeLessThan(ShutdownSeq.backend);
    expect(ShutdownSeq.flushCapture).toBeLessThan(ShutdownSeq.closeDb);
  });
});
