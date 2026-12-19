/**
 * L2 场景整合:把新记忆交给 LLM,输出文件操作 JSON,工程侧执行。
 * (UPDATE 优先 / MERGE / 上限预警 / heat 管理;Bm25 选相关场景全文作上下文。)
 */
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../config.js';
import { type OutputLanguage } from '../language.js';
import type { SceneStore } from '../store/scenes.js';
import type { MemoryFamily, MemoryLogger, MemoryRecord } from '../types.js';
export interface SceneResult {
    changed: number;
    personaRequestedReason?: string;
}
export declare function runSceneConsolidation(ctx: Context, cfg: MemoryConfig, scenes: SceneStore, newMemories: MemoryRecord[], logger: MemoryLogger, family: MemoryFamily, 
/** 存量语言重蒸馏脏标携带的目标语言（显式语言重排场景）；缺省按常规记录戳投票。 */
langOverride?: OutputLanguage, 
/** 触发本批整合的归属会话 id(#78);缺省回落到记录携带值或静态兜底。 */
ownerSessionId?: string): Promise<SceneResult>;
