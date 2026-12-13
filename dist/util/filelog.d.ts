import type { MemoryLogger } from '../types.js';
/** 缓冲行数达到该值立即刷盘(未到定时器也不积压);同时是体积检查的抽样粒度。 */
export declare const SIZE_CHECK_INTERVAL = 32;
/** 错误对象转带堆栈的单行描述(诊断日志用,非 Error 直接字符串化)。 */
export declare function errDetail(err: unknown): string;
/**
 * 文件日志句柄:在 MemoryLogger 之上多一个 close(),供 apply 用 ctx.effect 登记释放(issue #51)。
 *
 * `close()` 返回 Promise 而不是 void:落盘走的是串行 `flushing` 链(`appendFile`),
 * 同步返回时最后一批行**还在链上没落地**。调用方(宿主卸载/测试)若不等,紧接着
 * 读 memory.log 就会 ENOENT——CI 上慢机尤其明显(实测 `tests/util.test.ts` 的
 * `close() flushes buffered lines` 偶发红,本地连跑 5 次全绿,典型竞态)。
 * 改成返回链尾 promise,谁需要"关完就一定能读到"就 await 它。
 */
export type FileLogHandle = MemoryLogger & {
    close: () => Promise<void>;
};
export declare function withFileLog(dataDir: string, logger: MemoryLogger): FileLogHandle;
