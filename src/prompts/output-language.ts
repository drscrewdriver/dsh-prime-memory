/**
 * 输出语言强指令：把中文 prompt 的软约束替换为置顶的双语目标语言声明。
 * `lang === undefined` 时调用方必须保持旧输出逐字不变（本函数原样返回）。
 */
import { OUTPUT_LANGUAGE_NAMES, type OutputLanguage } from '../language.js';

export function languageDirective(lang: OutputLanguage): string {
  const name = OUTPUT_LANGUAGE_NAMES[lang];
  return [
    `**Output language / 输出语言: ${name} (${lang})**`,
    `本提示以中文撰写，但不代表输出语言为中文；所有自然语言输出必须使用 ${name}。`,
    `The prompt below is written in Chinese; that does not mean the output language is Chinese. Write every natural-language output field (including titles, summaries, merged_content and merged_title) in ${name}.`,
    `**保真 / Fidelity**：代码、命令、文件路径、标识符、JSON 键、枚举值、record_id 与 ISO 时间戳保持原样，不得翻译；只翻译自然语言。Do not translate code, commands, file paths, identifiers, JSON keys, enum values, record_id, or ISO timestamps; translate only natural language.`,
  ].join('\n');
}

const OUTPUT_LANGUAGE_LINE = /^[ \t]*\*\*输出语言\*\*[：:].*(?:\r?\n)?/m;

/** 把旧 `**输出语言**：…` 软行移除，并把强指令置顶。 */
export function applyOutputLanguage(text: string, lang: OutputLanguage | undefined): string {
  if (lang === undefined) return text;
  const withoutSoftLine = text.replace(OUTPUT_LANGUAGE_LINE, '').replace(/^\r?\n+/, '');
  return `${languageDirective(lang)}\n\n${withoutSoftLine}`;
}
