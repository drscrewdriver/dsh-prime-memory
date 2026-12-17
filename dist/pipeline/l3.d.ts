/**
 * L3 画像蒸馏:把变化场景交给 LLM,直接产出 persona-<family>.md 完整内容。
 * 触发条件(persona-trigger):L2 主动请求 / 冷启动 / 恢复 / 间隔阈值。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../config.js';
import { type OutputLanguage } from '../language.js';
import type { PersonaStore } from '../store/persona.js';
import type { SceneStore } from '../store/scenes.js';
import type { MemoryState } from '../store/state.js';
import type { MemoryFamily, MemoryLogger, MemoryRecord } from '../types.js';
export interface PersonaResult {
    generated: boolean;
    reason: string;
}
export interface PersonaRunOptions {
    /** 本轮新写入的 L1 记录（用它们的输出语言戳投票）。 */
    newMemories?: readonly MemoryRecord[];
    /** 会话粘住值；直接注入时优先于 outputLangOf。 */
    sticky?: OutputLanguage;
    /** 按 sessionId 读取会话粘住值。 */
    outputLangOf?: (sessionId: string) => OutputLanguage | undefined;
}
export declare function runPersona(ctx: Context, cfg: MemoryConfig, scenes: SceneStore, persona: PersonaStore, state: MemoryState, logger: MemoryLogger, family: MemoryFamily, 
/** 任务8:触发本轮蒸馏的会话 id(可选,来自 runner 的 runTurn 作用域)。无值不传。 */
sessionId?: string, 
/** 输出语言信号：本轮新记忆戳 / 会话粘住值。 */
options?: PersonaRunOptions): Promise<PersonaResult>;
