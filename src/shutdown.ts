/**
 * 启动期资源释放链。
 *
 * 存在理由(issue #65):`apply()` 的可失败窗口很长(十余处 await + 工具注册),
 * 而释放登记只能发生在**创建点** —— 末尾那段统一 effect 在 apply reject 时压根没
 * 注册过,cordis 回滚自然也撤不到它,于是后台 Worker 线程、嵌入管理器、外部驱动、
 * 定时器、`memory.db` 连接一起泄漏(现场表现为宿主侧的 `ECONNRESET` / `EPIPE`)。
 *
 * 本链在 apply 顶部建立,由一个**最早注册**的 `ctx.effect` 兜底 drain:
 * cordis 在 apply reject 后回滚该 fiber 全部 effect 并后进先出执行,最早注册的那条
 * 因此最后执行 —— 工具封印/定时器先撤,资源后拆。
 *
 * 顺序由 seq 显式给出,**不依赖注册顺序**:反向执行会先关库再关 worker。
 */

export type Teardown = () => unknown;

export class TeardownChain {
  private readonly items: Array<{ seq: number; run: Teardown }> = [];

  /** 首次 drain 的 promise;重复调用共用它 ⇒ 失败路径与正常路径各来一次也只跑一遍。 */
  private drained: Promise<void> | null = null;

  /** 登记一项释放;seq 小的先执行。 */
  add(seq: number, run: Teardown): void {
    this.items.push({ seq, run });
  }

  /**
   * 执行并清空。幂等(重复调用返回同一个 promise)。
   * 单项抛错只上报、不阻断后续项 —— 释放链存在的意义是「尽可能多撤一点」,
   * 让第二项的失败卡住第三项正好背离初衷。
   */
  drain(onError?: (err: unknown) => void): Promise<void> {
    this.drained ??= (async () => {
      const list = this.items.splice(0).sort((a, b) => a.seq - b.seq);
      for (const item of list) {
        try {
          await item.run();
        } catch (err) {
          onError?.(err);
        }
      }
    })();
    return this.drained;
  }

  /** 尚未执行的项数(诊断/测试用)。 */
  get size(): number {
    return this.items.length;
  }
}

/** 释放序号(数值即现行末尾 effect 的执行顺序)。 */
export const ShutdownSeq = {
  /** 孤儿定时器:到期后会去碰已关的 db / 已停的 driver。 */
  timers: 5,
  /** 不再取新任务。 */
  stopRunner: 10,
  /** 本地嵌入管理器(子进程 / 远程连接)。 */
  embed: 15,
  /** 捕获串行链排队消息先落盘,再拆它要写的库与 worker。 */
  flushCapture: 20,
  /** 模型下载队列(代理池等),与库无关。 */
  downloader: 25,
  /** 后台 Worker:必须先于 closeDb —— worker 还持有自己的连接,不 terminate 宿主关不掉。 */
  backend: 30,
  /** 外部驱动:关 fetch / 终止子进程(registry.disposeAll)。 */
  ext: 40,
  /** db.close + graphStore.close + resetTokenCost。 */
  closeDb: 50,
  /** 追踪写链排空(flush + 清 store);须在库关闭之后。 */
  trace: 70,
} as const;
