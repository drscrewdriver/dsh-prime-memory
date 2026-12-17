/**
 * L2 场景整合 prompt(文件操作 JSON 词表 + 上限预警 + PERSONA_UPDATE_REQUEST 标记)。
 *
 * 净室重写说明:本文件的 prompt 文案按重写规格(Phase 2 决策)逐字沿用——
 * prompt 内容直接决定蒸馏质量,是已发布行为的一部分,不属于可自由重写文本。
 */
import type { MemoryFamily, SceneSummary } from '../types.js';
import { type OutputLanguage } from '../language.js';
export interface ScenePromptParams {
    memoriesJson: string;
    sceneSummaries: string;
    sceneContents: string;
    currentTimestamp: string;
    existingSceneFiles: string[];
    maxScenes: number;
    family: MemoryFamily;
    /** 输出语言；缺省时 prompt 与旧版逐字一致。 */
    lang?: OutputLanguage;
}
/** L2 个人场景的四段标题骨架；其余八语先用英文骨架并要求译写标题。 */
export declare const SCENE_HEADINGS: {
    readonly zh: readonly ["用户核心特征", "用户偏好", "隐含信号", "核心叙事"];
    readonly en: readonly ["User Core Traits", "User Preferences", "Implicit Signals", "Core Narrative"];
};
export interface ScenePromptResult {
    systemPrompt: string;
    userPrompt: string;
}
/** 文件操作 JSON 契约（LLM 输出 → 工程侧执行）。 */
export interface SceneOp {
    op: 'write' | 'delete';
    path: string;
    content?: string;
}
/**
 * 组装 L2 prompt。sceneSummaries 为摘要文本；sceneContents 为"文件名 + 完整内容"文本块。
 */
export declare function buildScenePrompt(params: ScenePromptParams): ScenePromptResult;
/** 场景摘要文本（供 L2 prompt 与场景导航）。 */
export declare function formatSceneSummaries(scenes: SceneSummary[]): string;
