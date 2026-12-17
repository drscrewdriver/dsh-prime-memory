/**
 * 蒸馏输出语言：单一事实源（枚举、检测、解析链）。
 *
 * 纯规则、零依赖、无 IO；`auto` 跟随用户主语言而不是逐条消息，
 * 这样一段英文日志、一句 `ok` 或 `/pause` 不会把整轮蒸馏带偏。
 */
import type { MemoryConfig } from './config.js';
export declare const OUTPUT_LANGUAGES: readonly ["zh", "en", "ja", "ko", "de", "es", "fr", "it", "pt", "ru"];
export type OutputLanguage = (typeof OUTPUT_LANGUAGES)[number];
export type OutputLanguageSetting = 'auto' | OutputLanguage;
export declare const OUTPUT_LANGUAGE_NAMES: Record<OutputLanguage, string>;
export declare function isOutputLanguage(v: unknown): v is OutputLanguage;
/**
 * 剥离代码/命令/路径/标识符/HTML 后只留下自然语言。
 * 顺序有讲究：先处理围栏与行内代码，再处理 URL/路径，最后处理标识符。
 */
export declare function stripNonProse(text: string): string;
/** 单条消息语言：剥离后有效字母/CJK < 8 或纯命令/emoji 一律弃权。 */
export declare function detectMessageLanguage(text: string): OutputLanguage | undefined;
export interface LanguageVoteMessage {
    role: string;
    content: string;
}
/**
 * 主语言：每条 user 消息一票（不按字数），最高票占比 ≥ 0.6 才采纳。
 * 弃权消息不计入分母；非 user 消息不参与。
 */
export declare function detectMainLanguage(msgs: ReadonlyArray<LanguageVoteMessage>): {
    lang: OutputLanguage;
    confidence: number;
} | undefined;
/** 记录/值列表的多数语言：只计合法值；最高票并列时返回 undefined。 */
export declare function majorityOutputLanguage(values: readonly unknown[]): OutputLanguage | undefined;
export declare function resolveOutputLanguage(cfg: Pick<MemoryConfig, 'language'>, signals: {
    userMessages?: ReadonlyArray<LanguageVoteMessage>;
    sticky?: OutputLanguage;
    storeMajority?: OutputLanguage;
}): OutputLanguage;
/** 按层解析：显式配置 → 输入记录戳多数 → zh。 */
export declare function layerLanguage(cfg: Pick<MemoryConfig, 'language'>, records: ReadonlyArray<{
    metadata?: Record<string, unknown> | undefined;
}>): OutputLanguage;
