/**
 * L0 存量计数门面(T8.4 l0 写路径退役后)。
 *
 * capture 已停写 l0 正文三表与 JSONL 事实源(见 hooks/capture.ts 与
 * store/l0-watermark.ts),历史读面改经官方会话服务(sessionQuery /
 * sessionSearch,硬依赖无本地回退)——本类只剩状态面板的只读计数与
 * 旧冻结 L0 清理入口。存量清退后表为空壳,计数自然归零。
 */
import type { MemoryDb } from './sqlite.js';

export class L0Store {
  constructor(private readonly db: MemoryDb) {}

  /** 今日已捕获消息数(SQL 计数,不再读整文件;写停后归零,面板口径保留)。 */
  async countToday(): Promise<number> {
    const d = new Date();
    return this.db.countL0Since(new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString());
  }

  /** 该会话累计已捕获消息数(session-stats 数据源;索引 COUNT)。 */
  async countBySession(sessionId: string): Promise<number> {
    return this.db.countL0BySession(sessionId);
  }

  /** 旧冻结 L0 正文表统计（只读预演）。 */
  legacyL0Stats(): import('./sqlite.js').LegacyL0Stats {
    return this.db.legacyL0Stats();
  }

  /** 退役旧冻结 L0 正文表（显式维护动作；L1/图谱/外部表不动）。 */
  retireLegacyL0(): import('./sqlite.js').LegacyL0RetireResult {
    return this.db.retireLegacyL0();
  }
}
