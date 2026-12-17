/**
 * 输出语言强指令：把中文 prompt 的软约束替换为置顶的双语目标语言声明。
 * `lang === undefined` 时调用方必须保持旧输出逐字不变（本函数原样返回）。
 */
import { type OutputLanguage } from '../language.js';
export declare function languageDirective(lang: OutputLanguage): string;
/** 把旧 `**输出语言**：…` 软行移除，并把强指令置顶。 */
export declare function applyOutputLanguage(text: string, lang: OutputLanguage | undefined): string;
