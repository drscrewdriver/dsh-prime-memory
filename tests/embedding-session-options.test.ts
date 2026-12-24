/**
 * #100: local embedding ONNX session options. The reporter's macOS M4 run hit
 * SIGTRAP in BFCArena; disabling the CPU arena on darwin stopped it. Windows
 * cannot reproduce the crash, so this suite pins the cross-platform contract:
 * exact option shape per platform and wiring of both local embedding channels.
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { embeddingSessionOptions } = require('../resources/embedding-session-options.cjs') as {
  embeddingSessionOptions: (platform?: string) => { enableMemPattern: boolean; enableCpuMemArena?: boolean };
};

describe('#100 embedding session options', () => {
  it('darwin 同时关闭 memPattern 与 CPU arena', () => {
    expect(embeddingSessionOptions('darwin')).toEqual({ enableMemPattern: false, enableCpuMemArena: false });
  });

  for (const platform of ['linux', 'win32']) {
    it(`${platform} 只保留既有 memPattern 开关，不新增 CPU arena 选项`, () => {
      expect(embeddingSessionOptions(platform)).toEqual({ enableMemPattern: false });
      expect('enableCpuMemArena' in embeddingSessionOptions(platform)).toBe(false);
    });
  }

  it('child 与 worker 两条本地嵌入通道都 require 并调用同一个 helper', () => {
    for (const file of ['../resources/embedding-child.cjs', '../resources/embedding-worker.cjs']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf-8');
      expect(src, file).toMatch(/require\('\.\/embedding-session-options\.cjs'\)/u);
      expect(src, file).toMatch(/session_options:\s*embeddingSessionOptions\(\)/u);
    }
  });

  it('构建拷贝清单把 helper 放到 dist 根（与两份 require 它的脚本同级）', () => {
    const copySrc = readFileSync(new URL('../scripts/copy-client.mjs', import.meta.url), 'utf-8');
    expect(copySrc).toContain("path.join(root, 'resources', 'embedding-session-options.cjs')");
    expect(copySrc).toContain("path.join(root, 'dist', 'embedding-session-options.cjs')");
  });
});
