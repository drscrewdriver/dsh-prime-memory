import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { CostLedger } from '../src/store/cost-ledger.js';

function ready(): { db: DatabaseSync; ledger: CostLedger } {
  const db = new DatabaseSync(':memory:');
  const ledger = new CostLedger();
  ledger.init(db);
  return { db, ledger };
}

describe('CostLedger: token_cost 记账与聚合', () => {
  it('未 init 时 ready=false，聚合返回零值而不是抛错', () => {
    const idle = new CostLedger();
    expect(idle.ready).toBe(false);
    expect(idle.aggregateCost(0).total.calls).toBe(0);
    expect(idle.aggregateCostByLayer(0)).toEqual([]);
    idle.insertCostCall('p', 'm', 'l1-extract', 10, 10, 0, 0); // 不应抛错
  });

  it('偶数个样本的中位数取中间两者平均，并按 provider/model 分组', () => {
    const { ledger } = ready();
    ledger.insertCostCall('openai', 'gpt-a', 'l1-extract', 100, 10, 1, 0);
    ledger.insertCostCall('openai', 'gpt-a', 'l1-extract', 100, 20, 1, 0);
    ledger.insertCostCall('openai', 'gpt-b', 'l1-dedup', 100, 30, 0, 0);
    ledger.insertCostCall('anthropic', 'claude', 'l2', 100, 40, 0, 0);
    const { total, byModel } = ledger.aggregateCost(0);
    expect(total.calls).toBe(4);
    expect(total.outputTokens).toBe(100);
    expect(total.medianOutputTokens).toBe(25);
    expect(byModel.map((m) => m.model + ':' + m.calls)).toEqual(['claude:1', 'gpt-a:2', 'gpt-b:1']);
  });

  it('retentionDays 滚动清理旧明细，0 表示永久保留', () => {
    const { db, ledger } = ready();
    const old = Date.now() - 10 * 24 * 3600_000;
    db.prepare('INSERT INTO token_cost (ts, provider, model, layer) VALUES (?, ?, ?, ?)').run(old, 'p', 'old', 'l1');
    ledger.insertCostCall('p', 'fresh', 'l1', 1, 1, 0, 1);
    expect(ledger.aggregateCost(0).total.calls).toBe(1);
    ledger.insertCostCall('p', 'kept', 'l1', 1, 1, 0, 0);
    expect(ledger.aggregateCost(0).total.calls).toBe(2);
  });
});
