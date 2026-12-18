import type { RuntimeProgress, VectorIndexView } from '../../../src/contract.js';

/** 向量索引展示状态（#85）。 */
export type VectorIndexState = 'ok' | 'installing' | 'pending' | 'unavailable' | 'legacy';

/** 非 ok 状态对应的 vecNote 文案 key（中文原文，经 tr() 取译文）。 */
export const VECTOR_INDEX_NOTE_KEYS: Record<Exclude<VectorIndexState, 'ok'>, string> = {
  installing: "推理运行时安装中，完成后自动建立向量索引并重嵌",
  pending: "向量索引尚未建立",
  unavailable: "向量索引不可用（sqlite-vec 扩展缺失或检索库降级），重建无从谈起",
  legacy: "向量索引：宿主版本较旧，未上报计数",
};

/** 非 ok 状态对应的 rebuildHint 文案 key。 */
export const VECTOR_INDEX_REBUILD_HINT_KEYS: Record<Exclude<VectorIndexState, 'ok'>, string> = {
  installing: "推理运行时安装中，完成后可重建索引",
  pending: "向量索引尚未建立，模型就绪后会自动建立",
  unavailable: "向量能力不可用",
  legacy: "宿主版本较旧，未上报向量索引",
};

/**
 * 由宿主上报的向量计数/能力字段、运行时进度和切换忙碌标记推导展示状态。
 *
 * 规则（优先级从上到下）：
 * 1. runtime.phase==='installing' 或 applyBusy → installing（安装态覆盖一切错误文案）；
 * 2. 旧宿主没有显式 vecLoaded 字段 → 回退旧规则 embedded>=0 判 ok，否则 unavailable；
 * 3. vecLoaded===true 且 vecTablesReady!==true → pending（模型/维度尚未就绪，不是坏）；
 * 4. degraded 或 vecLoaded===false → unavailable；
 * 5. 其余 → ok。
 */
export function vectorIndexState(
  vec: VectorIndexView | null | undefined,
  runtime: Pick<RuntimeProgress, 'phase'> | null | undefined,
  applyBusy: boolean,
): VectorIndexState {
  if (runtime?.phase === 'installing' || applyBusy) return 'installing';
  if (!vec) return 'legacy';
  if (typeof vec.vecLoaded !== 'boolean') {
    return vec.l1?.embedded >= 0 && vec.l0?.embedded >= 0 ? 'ok' : 'unavailable';
  }
  if (vec.vecLoaded === true && vec.vecTablesReady !== true) return 'pending';
  if (vec.degraded || vec.vecLoaded === false) return 'unavailable';
  return 'ok';
}
