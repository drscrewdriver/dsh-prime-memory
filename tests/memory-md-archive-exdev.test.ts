/**
 * 归档搬运的跨卷回退：`rename` 报 EXDEV 时退化为 `copyFile` + `unlink`，语义仍是「搬走」。
 *
 * 钉死三条判据：
 *   - EXDEV 是**正常路径**，不是失败：`moved=1`、归档里有正文、源文件已消失；
 *   - 只有 EXDEV 回退；其它 errno（如 EACCES）照旧走失败计数，不被吞掉；
 *   - `copyFile` 自己失败时，删掉可能写了一半的目标文件，再把错误抛给外层计 failed。
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryRecord } from '../src/types.js';

const state = vi.hoisted(() => ({ renameCode: 'EXDEV' as string | null, copyCode: null as string | null }));

function errnoErr(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (state.renameCode !== null) throw errnoErr(state.renameCode, `${state.renameCode}: rename '${from}' -> '${to}'`);
      return actual.rename(from, to);
    },
    copyFile: async (from: string, to: string) => {
      if (state.copyCode !== null) {
        // 模拟「复制到一半失败」：先落半个目标文件，再报错。
        await actual.writeFile(to, 'half-written');
        throw errnoErr(state.copyCode, `copyfile '${from}' -> '${to}'`);
      }
      return actual.copyFile(from, to);
    },
  };
});

const { ARCHIVE_FILES_DIR, moveProjectionFiles } = await import('../src/store/memory-md-archive.js');

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
beforeEach(() => {
  state.renameCode = 'EXDEV';
  state.copyCode = null;
});

function rec(id: string): MemoryRecord {
  const t = Date.parse('2026-10-12T00:00:00Z');
  return { id, content: `content ${id}`, type: 'work_fact', priority: 60, scene_name: 's', timestamps: [t], createdAt: t, updatedAt: t };
}

async function setup(): Promise<{ archiveDir: string; srcPath: string; record: MemoryRecord }> {
  const archiveDir = await mkdtemp(join(tmpdir(), 'dsh-exdev-archive-'));
  const srcDir = await mkdtemp(join(tmpdir(), 'dsh-exdev-src-'));
  dirs.push(archiveDir, srcDir);
  const record = rec('mem_a');
  const srcPath = join(srcDir, 'note.md');
  await writeFile(srcPath, '原文正文');
  return { archiveDir, srcPath, record };
}

function archivedPath(archiveDir: string, record: MemoryRecord, name = 'note.md'): string {
  return join(archiveDir, ARCHIVE_FILES_DIR, 'ws', record.type, name);
}

describe('moveProjectionFiles 跨卷回退', () => {
  it('EXDEV 时复制并删源，计 moved 而不是 failed', async () => {
    const { archiveDir, srcPath, record } = await setup();
    const out = await moveProjectionFiles(archiveDir, [record], new Map([[record.id, [{ absPath: srcPath, inWorkspace: true }]]]));

    expect(out).toEqual({ moved: 1, failed: 0, absent: 0 });
    expect(await readFile(archivedPath(archiveDir, record), 'utf8')).toBe('原文正文');
    await expect(readFile(srcPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('非 EXDEV 的错误照旧计 failed，源文件留在原地', async () => {
    state.renameCode = 'EACCES';
    const { archiveDir, srcPath, record } = await setup();
    const warned: string[] = [];
    const out = await moveProjectionFiles(archiveDir, [record], new Map([[record.id, [{ absPath: srcPath, inWorkspace: true }]]]), {
      warn: (m) => warned.push(m),
    });

    expect(out).toEqual({ moved: 0, failed: 1, absent: 0 });
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('EACCES');
    expect(await readFile(srcPath, 'utf8')).toBe('原文正文');
  });

  it('复制失败时清掉写了一半的目标文件，再按 failed 计数', async () => {
    state.copyCode = 'ENOSPC';
    const { archiveDir, srcPath, record } = await setup();
    const out = await moveProjectionFiles(archiveDir, [record], new Map([[record.id, [{ absPath: srcPath, inWorkspace: true }]]]));

    expect(out).toEqual({ moved: 0, failed: 1, absent: 0 });
    await expect(readFile(archivedPath(archiveDir, record), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(srcPath, 'utf8')).toBe('原文正文');
  });
});
