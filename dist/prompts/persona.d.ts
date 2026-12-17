/**
 * L3 画像蒸馏 prompt(first/incremental 双模式,分族词表)。
 *
 * 净室重写说明:本文件的 prompt 文案按重写规格(Phase 2 决策)逐字沿用——
 * prompt 内容直接决定蒸馏质量,是已发布行为的一部分,不属于可自由重写文本。
 */
import type { MemoryFamily } from '../types.js';
import { type OutputLanguage } from '../language.js';
export interface PersonaPromptParams {
    mode: 'first' | 'incremental';
    family: MemoryFamily;
    currentTime: string;
    totalProcessed: number;
    sceneCount: number;
    changedSceneCount: number;
    changedScenesContent: string;
    existingPersona?: string;
    triggerInfo?: string;
    /** 输出语言；缺省时 prompt 与旧版逐字一致。 */
    lang?: OutputLanguage;
}
export interface PersonaPromptResult {
    systemPrompt: string;
    userPrompt: string;
}
export declare const PERSONA_HEADINGS: {
    readonly zh: readonly ["核心原型", "基本信息", "长期偏好", "全景语境", "生活的肌理", "交互与认知协议", "深层洞察与演变"];
    readonly en: readonly ["Archetype", "Basic Information", "Long-term Preferences", "Context & Current State", "The Texture of Life", "Interaction & Cognitive Protocol", "Deep Insights & Evolution"];
};
export declare function buildPersonaPrompt(params: PersonaPromptParams): PersonaPromptResult;
