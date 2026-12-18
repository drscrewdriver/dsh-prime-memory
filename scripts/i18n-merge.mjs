/**
 * i18n 字典合成（开发工具）——把 `scripts/i18n-extract.mjs` 抽出的 key 与翻译产物
 * 合成 `client/src/locales/{en,ru,pt,de,es,fr,it,ja,ko}.ts`。
 *
 * 输入：
 *   - `client/src/locales/keys.json`（抽取器产出的 key 全集，中文原文）
 *   - 翻译产物：`out-*.json` 的 JSON 数组，每行 `{"zh": <原文>, "<loc>": "..."}`；
 *     `zh` 必填，各语字段可选（可一份文件含多语，也可每语一份）。
 *
 * 输出：
 *   - 九份字典（按 key 排序，稳定 diff）
 *   - 覆盖率报告：每语缺失 key 数量（缺失的 key 在运行期回退到中文/英文，不会露裸 key）
 *
 * 用法：`node scripts/i18n-merge.mjs <translations-dir>`
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES_DIR = path.join(root, 'client/src/locales');

/** 输出顺序固定；en 是 key 集与回退基准，必须第一。 */
const LOCALE_META = [
  { id: 'en', note: '英文文案（key = 中文原文）。' },
  { id: 'ru', note: '俄文文案（key = 中文原文）。' },
  { id: 'pt', note: '葡萄牙语文案（key = 中文原文）。' },
  { id: 'de', note: '德文文案（key = 中文原文）。' },
  { id: 'es', note: '西班牙语文案（key = 中文原文）。' },
  { id: 'fr', note: '法语文案（key = 中文原文）。' },
  { id: 'it', note: '意大利语文案（key = 中文原文）。' },
  { id: 'ja', note: '日语文案（key = 中文原文）。' },
  { id: 'ko', note: '韩语文案（key = 中文原文）。' },
];

const dir = process.argv[2]; // 可选：译稿目录（out-*.json）
const keys = JSON.parse(readFileSync(path.join(LOCALES_DIR, 'keys.json'), 'utf8'));
const keySet = new Set(keys);
const maps = Object.fromEntries(LOCALE_META.map(({ id }) => [id, new Map()]));
const problems = [];
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/;

/**
 * 基座：读现有字典。
 *
 * 这一步让 merge 变成**更新器**：只补新增 key、丢已经不在抽取集里的 key，
 * 而不是每次重跑都把整本字典清成“本次译稿覆盖到的部分”。没有基座时，
 * 一次忘了带全译稿的 merge 会把 1100 条译文洗成几十条。
 */
function seed(file, map) {
  const full = path.join(LOCALES_DIR, file);
  if (!existsSync(full)) return;
  const src = readFileSync(full, 'utf8');
  const body = src.slice(src.indexOf('{') + 1, src.lastIndexOf('}')).replace(/,\s*$/, '');
  for (const [k, v] of Object.entries(JSON.parse(`{${body}}`))) {
    if (keySet.has(k) && typeof v === 'string' && v.trim()) map.set(k, v);
  }
}
for (const { id } of LOCALE_META) seed(`${id}.ts`, maps[id]);

const outFiles = dir && existsSync(dir) ? readdirSync(dir).filter((f) => /^out-.*\.json$/.test(f)) : [];
for (const file of outFiles) {
  const rows = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
  if (!Array.isArray(rows)) {
    problems.push(`${file}: translation file must be a JSON array`);
    continue;
  }
  for (const row of rows) {
    if (!row || typeof row.zh !== 'string') {
      problems.push(`${file}: row without zh`);
      continue;
    }
    if (!keySet.has(row.zh)) {
      problems.push(`${file}: key not in extraction: ${JSON.stringify(row.zh).slice(0, 60)}`);
      continue;
    }
    for (const { id } of LOCALE_META) {
      if (typeof row[id] === 'string' && row[id].trim()) maps[id].set(row.zh, row[id]);
    }
    // ja 正常使用汉字；其余八语残留汉字一律视为漏翻/复制粘贴。
    for (const { id } of LOCALE_META) {
      if (id === 'ja') continue;
      if (typeof row[id] === 'string' && HAN.test(row[id])) {
        problems.push(`${file}: Chinese left in ${id}: ${row.zh}`);
      }
    }
  }
}

// 人工覆盖：生成物之上的一层，专治“同形异义”“术语定稿”。重跑 merge 不会丢。
const overridesPath = path.join(root, 'scripts/i18n-overrides.json');
if (existsSync(overridesPath)) {
  const overrides = JSON.parse(readFileSync(overridesPath, 'utf8'));
  for (const [k, pair] of Object.entries(overrides.entries || {})) {
    if (!keySet.has(k)) {
      problems.push(`override key not in extraction: ${JSON.stringify(k).slice(0, 60)}`);
      continue;
    }
    for (const { id } of LOCALE_META) {
      if (typeof pair[id] === 'string' && pair[id].trim()) maps[id].set(k, pair[id]);
    }
  }
  // 排版空格：中文里“共124条”不需要分隔，西文/俄文需要“Total 124 items”。
  // 放在字典层解决，而不是去改二十个拼接点 —— 一处生效、各语各按自己的习惯。
  const pad = (value, mode) => {
    if (typeof value !== 'string' || !value) return value;
    let out = value;
    if ((mode === 'leading' || mode === 'both') && !out.startsWith(' ')) out = ` ${out}`;
    if ((mode === 'trailing' || mode === 'both') && !out.endsWith(' ')) out = `${out} `;
    return out;
  };
  for (const [mode, list] of Object.entries(overrides.spacing || {})) {
    for (const k of list) {
      if (!keySet.has(k)) {
        problems.push(`spacing key not in extraction: ${JSON.stringify(k)}`);
        continue;
      }
      for (const { id } of LOCALE_META) {
        maps[id].set(k, pad(maps[id].get(k), mode));
      }
    }
  }
}

// 中文的角落括号「」在大多数西文里是异类：统一成各语言的引号。
// ja 保留「」（日语正常标点）；ko 也保留「」以免误伤引用格式。
for (const id of ['en', 'ru', 'pt', 'de', 'es', 'fr', 'it']) {
  const [open, close] = id === 'ru' ? ['«', '»'] : ['"', '"'];
  for (const [k, v] of maps[id]) maps[id].set(k, v.replace(/「/g, open).replace(/」/g, close));
}

const sorted = [...keys].sort((a, b) => a.localeCompare(b, 'zh'));
const render = (name, map, note) => {
  const lines = sorted
    .filter((k) => map.has(k))
    .map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(map.get(k))},`);
  return `/** ${note} 由 \`scripts/i18n-merge.mjs\` 生成，勿手改。 */\nexport const ${name}: Record<string, string> = {\n${lines.join('\n')}\n};\n`;
};

for (const { id, note } of LOCALE_META) {
  writeFileSync(path.join(LOCALES_DIR, `${id}.ts`), render(id, maps[id], note));
}

const summary = LOCALE_META.map(({ id }) => `${id}: ${maps[id].size} (missing ${sorted.filter((k) => !maps[id].has(k)).length})`).join(' | ');
console.log(`keys: ${sorted.length} | ${summary}`);
if (problems.length) {
  console.log(`problems: ${problems.length}`);
  for (const p of problems.slice(0, 20)) console.log('  -', p);
}
let missingAny = false;
for (const { id } of LOCALE_META) {
  const missing = sorted.filter((k) => !maps[id].has(k));
  if (missing.length) {
    missingAny = true;
    console.log(`missing ${id} sample:`, missing.slice(0, 10));
  }
}
if (problems.length || missingAny) process.exitCode = 1;
