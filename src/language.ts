/**
 * 蒸馏输出语言：单一事实源（枚举、检测、解析链）。
 *
 * 纯规则、零依赖、无 IO；`auto` 跟随用户主语言而不是逐条消息，
 * 这样一段英文日志、一句 `ok` 或 `/pause` 不会把整轮蒸馏带偏。
 */
import type { MemoryConfig } from './config.js';

export const OUTPUT_LANGUAGES = ['zh', 'en', 'ja', 'ko', 'de', 'es', 'fr', 'it', 'pt', 'ru'] as const;
export type OutputLanguage = (typeof OUTPUT_LANGUAGES)[number];
export type OutputLanguageSetting = 'auto' | OutputLanguage;

export const OUTPUT_LANGUAGE_NAMES: Record<OutputLanguage, string> = {
  zh: '中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  pt: 'Português',
  ru: 'Русский',
};

export function isOutputLanguage(v: unknown): v is OutputLanguage {
  return typeof v === 'string' && (OUTPUT_LANGUAGES as readonly string[]).includes(v);
}

const LATIN_FUNCTION_WORDS: Record<Exclude<OutputLanguage, 'zh' | 'ja' | 'ko' | 'ru'>, ReadonlySet<string>> = {
  en: new Set(
    `the and is are was were be been being have has had do does did will would can could should this that these those with from for of to in on at by about as but or not no yes you your we our they their he she it its my me i what which who how when where why there here if then than so very just also really want need please thanks thank let make use using get got hello like`.split(
      ' ',
    ),
  ),
  de: new Set(
    `der die das und ist nicht ein eine einen einem einer mit von zu den dem des sich auf fur ich du wir sie es auch aber oder wie was warum bitte danke kann konnen mussen soll werden hat haben bei aus nach uber nur noch schon sehr wenn dass weil mochte gerne brauche machen guten morgen tag hallo`.split(
      ' ',
    ),
  ),
  fr: new Set(
    `le la les des de du un une et est sont je tu il elle nous vous ils elles que qui quoi pas ne dans sur pour avec sans au aux ce cette ces mais ou donc car tres merci bonjour peux faut etre avoir mon ma mes votre vos leur aussi comme quand pourquoi voudrais aimerais besoin plait svp oui non`.split(
      ' ',
    ),
  ),
  es: new Set(
    `el la los las un una unos unas de del que y es son estoy esta estan en por para con sin al se me te nos lo le les mi mis tu tus su sus pero o como cuando porque muy gracias hola quiero necesito puedo hay este esta estos estas tambien mas ya no buenos dias buenas tardes favor`.split(
      ' ',
    ),
  ),
  it: new Set(
    `il lo la i gli le un uno una di del della dei delle che e sono in per con senza al alla mi ti ci si non ma o come quando perche molto grazie ciao voglio bisogno posso questo questa questi queste anche piu gia ho hai ha abbiamo avete hanno vorrei buongiorno buonasera favore`.split(
      ' ',
    ),
  ),
  pt: new Set(
    `o a os as um uma uns umas de do da dos das que e sao em no na nos nas por para com sem ao se me te meu minha meus minhas seu sua seus suas mas ou como quando porque muito obrigado obrigada ola quero preciso posso isto este esta estes estas tambem mais ja nao esta estou tem tenho ha gostaria bom dia boa tarde favor`.split(
      ' ',
    ),
  ),
};

function stripAccents(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '');
}

/**
 * 剥离代码/命令/路径/标识符/HTML 后只留下自然语言。
 * 顺序有讲究：先处理围栏与行内代码，再处理 URL/路径，最后处理标识符。
 */
export function stripNonProse(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(
      /^[ \t]*(?:\$[ \t]+)?(?:npm|pnpm|yarn|npx|node|cargo|git|python3?|pip3?|docker|kubectl|cd|ls|cat|grep|sed|awk|curl|wget|bash|sh)\b[^\n]*$/gm,
      ' ',
    )
    .replace(/<[^>\n]+>/g, ' ')
    .replace(/\bhttps?:\/\/[^\s)]+/gi, ' ')
    .replace(/\bwww\.[^\s)]+/gi, ' ')
    .replace(/\b[A-Za-z]:[\\/][^\s]+/g, ' ')
    .replace(/(?:^|\s)~?\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*/g, ' ')
    .replace(/--[A-Za-z0-9][\w-]*/g, ' ')
    .replace(/\b[A-Za-z][A-Za-z0-9]*(?:[_./:@-][A-Za-z0-9_-]+)+\b/g, ' ')
    .replace(/\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+\b/g, ' ')
    .replace(/\b[A-Za-z]*\d[A-Za-z0-9]*\b/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ');
}

function countScript(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

function classifyLatin(text: string): OutputLanguage {
  const words = stripAccents(text.toLowerCase()).match(/[a-z]+/g) ?? [];
  if (words.length === 0) return 'en';
  const totals: Record<string, number> = {};
  const uniques: Record<string, number> = {};
  for (const lang of Object.keys(LATIN_FUNCTION_WORDS) as Array<keyof typeof LATIN_FUNCTION_WORDS>) {
    totals[lang] = 0;
    uniques[lang] = 0;
    for (const w of words) {
      if (LATIN_FUNCTION_WORDS[lang].has(w)) totals[lang]++;
    }
  }
  for (const w of words) {
    const owners = (Object.keys(LATIN_FUNCTION_WORDS) as Array<keyof typeof LATIN_FUNCTION_WORDS>).filter((lang) =>
      LATIN_FUNCTION_WORDS[lang].has(w),
    );
    if (owners.length === 1) uniques[owners[0]]++;
  }
  let best: keyof typeof LATIN_FUNCTION_WORDS = 'en';
  for (const lang of Object.keys(LATIN_FUNCTION_WORDS) as Array<keyof typeof LATIN_FUNCTION_WORDS>) {
    if (uniques[lang] > uniques[best]) best = lang;
  }
  const uniqueBest = uniques[best];
  if (uniqueBest === 0) {
    for (const lang of Object.keys(LATIN_FUNCTION_WORDS) as Array<keyof typeof LATIN_FUNCTION_WORDS>) {
      if (totals[lang] > totals[best]) best = lang;
    }
  }
  return uniqueBest === 0 && totals[best] === 0 ? 'en' : best;
}

/** 单条消息语言：剥离后有效字母/CJK < 8 或纯命令/emoji 一律弃权。 */
export function detectMessageLanguage(text: string): OutputLanguage | undefined {
  const prose = stripNonProse(text);
  const han = countScript(prose, /\p{Script=Han}/gu);
  const kana = countScript(prose, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const hangul = countScript(prose, /\p{Script=Hangul}/gu);
  const cyrillic = countScript(prose, /\p{Script=Cyrillic}/gu);
  const latin = countScript(prose, /\p{Script=Latin}/gu);
  const effective = han + kana + hangul + cyrillic + latin;
  if (effective < 8) return undefined;

  const scores: Array<[OutputLanguage | 'latin', number]> = [
    ['zh', kana > 0 ? 0 : han],
    ['ja', kana > 0 ? han + kana : 0],
    ['ko', hangul],
    ['ru', cyrillic],
    ['latin', latin],
  ];
  let best: OutputLanguage | 'latin' = 'latin';
  let bestScore = -1;
  for (const [lang, score] of scores) {
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  return best === 'latin' ? classifyLatin(prose) : best;
}

export interface LanguageVoteMessage {
  role: string;
  content: string;
}

/**
 * 主语言：每条 user 消息一票（不按字数），最高票占比 ≥ 0.6 才采纳。
 * 弃权消息不计入分母；非 user 消息不参与。
 */
export function detectMainLanguage(
  msgs: ReadonlyArray<LanguageVoteMessage>,
): { lang: OutputLanguage; confidence: number } | undefined {
  const counts = new Map<OutputLanguage, number>();
  let votes = 0;
  for (const m of msgs) {
    if (m.role !== 'user') continue;
    const lang = detectMessageLanguage(m.content);
    if (!lang) continue;
    votes++;
    counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  if (votes === 0) return undefined;
  let top: OutputLanguage | undefined;
  let topCount = 0;
  for (const [lang, n] of counts) {
    if (n > topCount) {
      top = lang;
      topCount = n;
    }
  }
  if (!top) return undefined;
  const confidence = topCount / votes;
  return confidence >= 0.6 ? { lang: top, confidence } : undefined;
}

/** 记录/值列表的多数语言：只计合法值；最高票并列时返回 undefined。 */
export function majorityOutputLanguage(values: readonly unknown[]): OutputLanguage | undefined {
  const counts = new Map<OutputLanguage, number>();
  for (const v of values) {
    if (!isOutputLanguage(v)) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  if (counts.size === 0) return undefined;
  let top: OutputLanguage | undefined;
  let topCount = 0;
  let tied = false;
  for (const [lang, n] of counts) {
    if (n > topCount) {
      top = lang;
      topCount = n;
      tied = false;
    } else if (n === topCount) {
      tied = true;
    }
  }
  return tied ? undefined : top;
}

export function resolveOutputLanguage(
  cfg: Pick<MemoryConfig, 'language'>,
  signals: {
    userMessages?: ReadonlyArray<LanguageVoteMessage>;
    sticky?: OutputLanguage;
    storeMajority?: OutputLanguage;
  },
): OutputLanguage {
  const explicit = cfg.language?.output;
  if (explicit !== 'auto' && isOutputLanguage(explicit)) return explicit;
  const detected = detectMainLanguage(signals.userMessages ?? []);
  if (detected) return detected.lang;
  if (isOutputLanguage(signals.sticky)) return signals.sticky;
  if (isOutputLanguage(signals.storeMajority)) return signals.storeMajority;
  return 'zh';
}

/** 按层解析：显式配置 → 输入记录戳多数 → zh。 */
export function layerLanguage(
  cfg: Pick<MemoryConfig, 'language'>,
  records: ReadonlyArray<{ metadata?: Record<string, unknown> | undefined }>,
): OutputLanguage {
  const explicit = cfg.language?.output;
  if (explicit !== 'auto' && isOutputLanguage(explicit)) return explicit;
  const majority = majorityOutputLanguage(records.map((r) => r.metadata?.dsh_output_lang));
  return majority ?? 'zh';
}
