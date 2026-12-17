/**
 * 存量 L1 记忆按目标语言重新整理（#76 第二刀）。
 *
 * 与 `redistill-backfill`（按类型重排骨架）是两条独立任务：
 * - 本模块只做「换自然语言、不改事实」的语言重写，写回时盖 `dsh_output_lang = target`；
 * - 筛选判据是 `有效语言戳 !== target`（缺戳按历史中文 zh 计），已经带目标戳的记录不再入列；
 * - 显式入口是 `memory_redistill_language` 工具，缺省 dry-run 只读，`confirm:true` 才写盘；
 * - 单飞、按 `cfg.backfill.maxRecords` / `timeBudgetMs` 有界，逐条一个请求，每条即时提交；
 * - 写回经 `L1Store.appendNew`（JSONL 事实源 + 重嵌 + FTS + 文件同步同一收口），不绕过嵌入；
 * - 每条成功后通知调用方把对应族的 L2/L3 标脏；真正的 L2/L3 重蒸馏仍由常规管线消费脏标。
 *
 * 不在本模块内直接调用 L2/L3：用户显式要求的是重新整理存量 L1 的语言，场景与画像
 * 应沿常规管线按更新后的记录/场景重算，避免旁路再次引入另一套调度。
 */
import type { Context } from '@deepseek-ai/cordis';
import { type OutputLanguage } from './language.js';
import type { L1Store } from './store/l1.js';
import type { MemoryConfig } from './config.js';
import type { MemoryLogger, MemoryRecord } from './types.js';
export type LanguageRedistillPhase = 'idle' | 'scanning' | 'running' | 'done' | 'cancelled' | 'failed' | 'blocked';
/** 完整十语计数：键集固定，方便工具输出 schema 与渲染都不靠动态键。 */
export type LanguageCounts = Record<OutputLanguage, number>;
export declare function emptyLanguageCounts(): LanguageCounts;
export interface LanguageRedistillTarget {
    id: string;
    type: string;
    /** 当前有效语言（缺戳/非法戳按 zh）。 */
    current: OutputLanguage;
}
export interface LanguageRedistillPlan {
    items: LanguageRedistillTarget[];
    /** 待重蒸馏总数（全部匹配项）。 */
    total: number;
    /** 待重蒸馏记录按当前有效语言的分布。 */
    byLang: LanguageCounts;
    scanned: number;
}
export interface LanguageRedistillState {
    running: boolean;
    phase: LanguageRedistillPhase;
    target: OutputLanguage | null;
    /** 本次运行已完成条数（送过 LLM 或确认无需处理）。 */
    done: number;
    /** 本次运行本批要处理的总条数（进度分母）。 */
    total: number;
    detail: string;
    updated: number;
    skipped: number;
    failed: number;
    deferred: number;
    byLang: LanguageCounts;
    startedAt: string | null;
    finishedAt: string | null;
}
export declare function languageRedistillState(): LanguageRedistillState;
/** 等待在途任务结束（工具测试 / 优雅停机用）；空闲时立即返回当前快照。 */
export declare function waitForLanguageRedistill(): Promise<LanguageRedistillState>;
/** 请求中止在途任务：不再派下一条，在飞请求经同一个 AbortSignal 收工。 */
export declare function cancelLanguageRedistill(): LanguageRedistillState;
/**
 * 扫描待重蒸馏记录（纯读）。
 *
 * 判据严格按规格：有效语言戳 `!== target`。缺失/非法戳按 `zh` 处理（第一刀之前的历史
 * 记录默认就是中文产出），因此 target=zh 时不会把无戳老记录误列为待办；target=en 时
 * 无戳老记录会进入列表，并在写回后补盖 `dsh_output_lang=en`。
 */
export declare function scanLanguageRedistill(l1: Pick<L1Store, 'activeForSkeleton'>, target: OutputLanguage): LanguageRedistillPlan;
/** 目标语言重写提示词：只换自然语言，事实/标识符/路径/数字一律原样保留。 */
export declare function buildLanguageRedistillSystemPrompt(target: OutputLanguage): string;
export declare function buildLanguageRedistillUserPrompt(record: MemoryRecord, target: OutputLanguage): string;
/**
 * 提取必须逐字保留的技术 token（用于 LLM 输出闸门）。
 * 代码围栏/行内代码整段比对；URL、路径、CLI flag、标识符、版本、日期、数字逐项比对。
 */
export declare function protectedLanguageTokens(text: string): string[];
/**
 * 写回闸门：非空、确有变化、原文中的受保护技术 token 一个不少。
 * 模型转述/漏数字/改路径 → 不入库也不盖戳，原记录保留等待重试。
 */
export declare function languageRedistillPassesGate(oldContent: string, newContent: string): boolean;
export interface RedistillLanguageDeps {
    ctx: Context;
    cfg: MemoryConfig;
    l1: Pick<L1Store, 'activeForSkeleton' | 'getByIds' | 'appendNew' | 'vectorsReady'>;
    logger: MemoryLogger;
    /** 成功写回后逐条通知（工具入口用它把对应族 L2/L3 标脏）。 */
    onCommitted?: (record: MemoryRecord) => void | Promise<void>;
}
export interface LanguageRedistillRunOptions {
    maxRecords?: number;
    timeBudgetMs?: number;
    callTimeoutMs?: number;
}
/** 单条语言重写（一个请求只装一条）；输出非法/空返回 null，原记录不动。 */
export declare function redistillLanguageOne(ctx: Context, cfg: MemoryConfig, logger: MemoryLogger, target: OutputLanguage, record: MemoryRecord, callTimeoutMs?: number, externalSignal?: AbortSignal): Promise<string | null>;
/**
 * 启动后台语言重蒸馏（单飞）。已有任务在跑时返回 started=false + 当前快照，不排队不叠加。
 */
export declare function startLanguageRedistill(deps: RedistillLanguageDeps, target: OutputLanguage, opts?: LanguageRedistillRunOptions): {
    started: boolean;
    running: boolean;
    state: LanguageRedistillState;
};
/**
 * 执行一轮语言重蒸馏（导出供单测 await；生产走 {@link startLanguageRedistill} 的后台包装）。
 * 缺省上限取 `cfg.backfill`，硬钳不放开到无界；单条失败不阻塞其它条。
 */
export declare function runLanguageRedistillOnce(deps: RedistillLanguageDeps, target: OutputLanguage, opts?: LanguageRedistillRunOptions): Promise<LanguageRedistillState>;
