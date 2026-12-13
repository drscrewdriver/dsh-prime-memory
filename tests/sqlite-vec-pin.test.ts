/**
 * `sqlite-vec` 依赖**钉死**判据（真依赖 → 精确版本，不允许范围）。
 *
 * 为什么不是范围：`sqlite-vec` 是带原生扩展的**运行时真依赖**（向量检索靠它的
 * `load()` 把扩展装进 `node:sqlite`），不是「有就快一点、没有就回退」的可选加速件。
 * 范围声明（`^0.1.7-alpha.2`）意味着下一次 `install` 可以静默换掉扩展的 ABI 与导出面，
 * 而它的对外 API 在 0.1.x 线上已经变过（`load` / `getLoadablePath` 是现在被调用的两个）；
 * 真依赖 + 范围 = 用户装到的是从未被验证过的版本。
 *
 * 本文件把「精确」钉成可执行判据：
 * ① `dependencies.sqlite-vec` 里不得出现任何范围符号（`^ ~ > < = * x ||` 与空格区间）；
 * ② npm lock 的 importer 声明与解析到的版本都必须等于该精确值；
 * ③ pnpm lock 的 `specifier` 与 `version` 同理（两份 lock 都要，`npm ci` 与 `pnpm install`
 *    各自读一份，只钉一份等于没钉）。
 *
 * 红绿自证：把 `package.json` 改回 `"^0.1.7-alpha.2"` → ①②③ 全红；改回 `"0.1.9"` → 全绿。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (name: string): string => readFileSync(join(root, name), 'utf8');

interface Manifest {
  dependencies?: Record<string, string>;
}
interface NpmLock {
  packages?: Record<string, { version?: string; dependencies?: Record<string, string> }>;
}

const declared = (JSON.parse(read('package.json')) as Manifest).dependencies?.['sqlite-vec'] ?? '';
/** 纯 `x.y.z` 或 `x.y.z-pre`：没有 `^`/`~`/`>`/`<`/`*`/`||`/空格区间的任何余地。 */
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

describe('sqlite-vec 依赖钉死', () => {
  it('package.json 声明为精确版本，不含范围符号', () => {
    // 非空 → 它确实是依赖（被删掉的话这条会先红，避免"没声明也算通过"的空转）。
    expect(declared).not.toBe('');
    expect(declared).toMatch(EXACT);
  });

  it('npm lock 的 importer 与解析版本都等于该精确版本', () => {
    const lock = JSON.parse(read('package-lock.json')) as NpmLock;
    expect(lock.packages?.['']?.dependencies?.['sqlite-vec']).toBe(declared);
    expect(lock.packages?.['node_modules/sqlite-vec']?.version).toBe(declared);
  });

  it('pnpm lock 的 specifier 与 version 同样等于该精确版本', () => {
    const text = read('pnpm-lock.yaml');
    const block = /\n {6}sqlite-vec:\n(?: {8}[^\n]*\n)+/.exec(text);
    expect(block, 'pnpm-lock.yaml 里找不到 sqlite-vec 的 importer 块').not.toBeNull();
    const specifier = / {8}specifier: ([^\n]+)/.exec(block![0]);
    const version = / {8}version: ([^\n]+)/.exec(block![0]);
    expect(specifier?.[1]?.trim()).toBe(declared);
    expect(version?.[1]?.trim()).toBe(declared);
  });
});
