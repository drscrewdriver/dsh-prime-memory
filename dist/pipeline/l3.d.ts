/**
 * L3 画像蒸馏:把变化场景交给 LLM,直接产出 persona-<family>.md 完整内容。
 * 触发条件(persona-trigger):L2 主动请求 / 冷启动 / 恢复 / 间隔阈值。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../config.js';
import type { PersonaStore } from '../store/persona.js';
import type { SceneStore } from '../store/scenes.js';
import type { MemoryState } from '../store/state.js';
import type { MemoryFamily, MemoryLogger } from '../types.js';
export interface PersonaResult {
    generated: boolean;
    reason: string;
}
export declare function runPersona(ctx: Context, cfg: MemoryConfig, scenes: SceneStore, persona: PersonaStore, state: MemoryState, logger: MemoryLogger, family: MemoryFamily, 
/** 任务8:触发本轮蒸馏的会话 id(可选,来自 runner 的 runTurn 作用域)。无值不传。 */
sessionId?: string): Promise<PersonaResult>;
