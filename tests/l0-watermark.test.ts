import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { L0WatermarkStore } from '../src/store/l0-watermark.js';

function fresh() {
  const db = new DatabaseSync(':memory:');
  const store = new L0WatermarkStore();
  store.init(db);
  return { db, store };
}

describe('L0WatermarkStore: 写停后的水位语义', () => {
  it('record 单调前进：更小的 turn 不回退水位', () => {
    const { store } = fresh();
    store.record('s1', 5, 3);
    store.record('s1', 2, 9);
    expect(store.maxTurn('s1')).toBe(5);
    expect(store.hasAny('s1', 5)).toBe(true);
    expect(store.hasAny('s1', 6)).toBe(false);
  });

  it('未登记的会话没有水位，未 init 的实例全部安全 no-op', () => {
    const { store } = fresh();
    expect(store.maxTurn('nobody')).toBeUndefined();
    const idle = new L0WatermarkStore();
    idle.record('s1', 7);
    expect(idle.maxTurn('s1')).toBeUndefined();
    expect(idle.hasAny('s1', 1)).toBe(false);
  });

  it('ensureBaseline 从 l0_conversations 物化最大 turn，且不覆盖已有水位', () => {
    const { db, store } = fresh();
    db.exec("CREATE TABLE l0_conversations (session_id TEXT, turn INTEGER)");
    db.exec("INSERT INTO l0_conversations VALUES ('old', 4), ('old', 9), ('live', 2)");
    store.record('live', 8);
    store.ensureBaseline();
    expect(store.maxTurn('old')).toBe(9);
    expect(store.maxTurn('live')).toBe(8);
  });
});
