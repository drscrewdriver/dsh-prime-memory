import { describe, expect, it } from 'vitest';
import type { VectorIndexView } from '../src/contract.js';
import {
  vectorIndexState,
  VECTOR_INDEX_NOTE_KEYS,
  VECTOR_INDEX_REBUILD_HINT_KEYS,
} from '../client/src/tabs/embedding-vector-state.js';

function view(over: Partial<VectorIndexView> = {}): VectorIndexView {
  const count = { embedded: 5, total: 5, missing: 0, skipped: 0 };
  return {
    l1: { ...count },
    l0: { ...count },
    vecLoaded: true,
    vecTablesReady: true,
    degraded: false,
    ...over,
  };
}

describe('vectorIndexState (#85)', () => {
  it('ok：扩展已加载、向量表已建立且未降级', () => {
    expect(vectorIndexState(view(), { phase: 'ready' }, false)).toBe('ok');
  });

  it('installing：运行时安装中优先于降级状态', () => {
    const broken = view({ vecLoaded: false, vecTablesReady: false, degraded: true });
    expect(vectorIndexState(broken, { phase: 'installing' }, false)).toBe('installing');
  });

  it('installing：applyBusy 同样进入安装态', () => {
    const broken = view({ vecLoaded: false, vecTablesReady: false, degraded: true });
    expect(vectorIndexState(broken, { phase: 'error' }, true)).toBe('installing');
  });

  it('pending：vec 已加载但表尚未建立', () => {
    expect(vectorIndexState(view({ vecTablesReady: false }), { phase: 'ready' }, false)).toBe('pending');
  });

  it('unavailable：库降级或 sqlite-vec 未加载', () => {
    expect(vectorIndexState(view({ degraded: true }), { phase: 'ready' }, false)).toBe('unavailable');
    expect(vectorIndexState(view({ vecLoaded: false, vecTablesReady: false }), { phase: 'ready' }, false))
      .toBe('unavailable');
  });

  it('legacy：旧宿主未上报 vectors 时提示旧宿主', () => {
    expect(vectorIndexState(undefined, { phase: 'ready' }, false)).toBe('legacy');
  });

  it('旧宿主缺少能力字段时回退 embedded>=0 判定', () => {
    const legacyOk = { l1: { embedded: 3 }, l0: { embedded: 0 } } as unknown as VectorIndexView;
    const legacyBad = { l1: { embedded: -1 }, l0: { embedded: 0 } } as unknown as VectorIndexView;
    expect(vectorIndexState(legacyOk, { phase: 'ready' }, false)).toBe('ok');
    expect(vectorIndexState(legacyBad, { phase: 'ready' }, false)).toBe('unavailable');
  });

  it('installing 文案不含 sqlite-vec 错误，unavailable 才显示真实错误', () => {
    expect(VECTOR_INDEX_NOTE_KEYS.installing).toContain('推理运行时安装中');
    expect(VECTOR_INDEX_NOTE_KEYS.installing).not.toContain('sqlite-vec');
    expect(VECTOR_INDEX_NOTE_KEYS.pending).toContain('尚未建立');
    expect(VECTOR_INDEX_NOTE_KEYS.unavailable).toContain('sqlite-vec');
    expect(VECTOR_INDEX_REBUILD_HINT_KEYS.installing).not.toContain('sqlite-vec');
  });
});
