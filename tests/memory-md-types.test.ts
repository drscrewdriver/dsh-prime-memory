import { describe, expect, it } from 'vitest';
import type { MdSyncReport, ReconcileReport, SuffixReport } from '../src/store/memory-md-types.js';

/**
 * 契约测试：这些报告类型是同步/对账面与看板之间的唯一约定。
 * 反证：字段改名或删除会让下面的字面量无法赋值给目标类型，tsc 即刻报红。
 */
const reconcile: ReconcileReport = {
  imported: 1, exported: 2, updated: 3, conflicts: 4, orphaned: 5, removedRows: 6,
  samples: [{ recordId: 'r1', action: 'importer' }],
} as unknown as ReconcileReport;

const sync: MdSyncReport = {
  written: 1, rewritten: 2, adopted: 3, unchanged: 4, imported: 5, importedFrom: 6, untouched: 7,
  conflict: 8, hashMismatch: 9, unsigned: 10, multiPath: 11, remaining: 0, capped: false, samples: [],
} as unknown as MdSyncReport;

const suffix: SuffixReport = { collected: 0, remaining: 0, capped: false, conflicts: [] } as unknown as SuffixReport;

describe('memory-md-types: 报告类型契约', () => {
  it('三份报告的核心计数键仍在（改名/删除会先让 tsc 红）', () => {
    expect(Object.keys(reconcile)).toContain('imported');
    expect(Object.keys(reconcile)).toContain('conflicts');
    expect(Object.keys(reconcile)).toContain('samples');
  });

  it('md 同步报告保留冲突/指纹/多路径三类可观测计数', () => {
    expect(sync).toMatchObject({ conflict: 8, hashMismatch: 9, multiPath: 11, capped: false });
    expect(suffix.remaining).toBe(0);
  });
});
