/**
 * #91 远程 embedding 批大小回归。
 *
 * 有些 OpenAI 兼容服务商对单次 /embeddings 的 input 条数有硬上限（阿里云百炼
 * text-embedding-v3/v4 为 10），而 EmbedHelper.batch / L1 reindex 会一次送 16~60+ 条。
 * 服务必须在批太大时拆小，而不是让整批 400 白白失败。
 */
import { describe, expect, it, vi } from 'vitest';
import { RemoteEmbeddingService } from '../src/store/embedding.js';

function unitVector(i: number, dims: number): number[] {
  return Array.from({ length: dims }, (_, j) => (j === i ? 1 : 0));
}

function requestInput(init?: RequestInit): string[] {
  const body = JSON.parse(String(init?.body ?? '{}')) as { input?: unknown };
  return Array.isArray(body.input) ? body.input.map(String) : [];
}

describe('#91 RemoteEmbeddingService batch limits', () => {
  it('caps an oversized batch at the default ceiling and preserves input order', async () => {
    const sizes: number[] = [];
    const dims = 70;
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      const input = requestInput(init);
      sizes.push(input.length);
      return Response.json({
        data: input.map((t, index) => ({ index, embedding: unitVector(Number(t.slice(1)), dims) })),
      });
    });
    try {
      const svc = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: dims });
      const texts = Array.from({ length: dims }, (_, i) => `t${i}`);
      const vecs = await svc.embedBatch(texts);
      expect(sizes).toEqual([32, 32, 6]);
      expect(vecs).toHaveLength(dims);
      vecs.forEach((vec, i) => {
        expect(vec[i]).toBe(1);
        expect(Array.from(vec).filter((v) => v === 1)).toHaveLength(1);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('halves the batch on a provider batch-size 400 and reuses the smaller limit', async () => {
    const dims = 25;
    const limit = 10;
    const requests: Array<{ size: number; ok: boolean }> = [];
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      const input = requestInput(init);
      if (input.length > limit) {
        requests.push({ size: input.length, ok: false });
        return new Response(
          JSON.stringify({
            error: {
              message: '<400> InternalError.Algo.InvalidParameter: Value error, batch size is invalid, it should not be larger than 10.: input.contents',
              type: 'invalid_request_error',
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      requests.push({ size: input.length, ok: true });
      return Response.json({
        data: input.map((t, index) => ({ index, embedding: unitVector(Number(t.slice(1)), dims) })),
      });
    });
    try {
      const svc = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: dims });
      const vecs = await svc.embedBatch(Array.from({ length: dims }, (_, i) => `t${i}`));
      expect(vecs).toHaveLength(dims);
      vecs.forEach((vec, i) => expect(vec[i]).toBe(1));
      const accepted = requests.filter((r) => r.ok);
      expect(accepted.length).toBeGreaterThan(1);
      expect(accepted.every((r) => r.size <= limit)).toBe(true);
      // 25 → 12 → 6: 前两次被拒，之后每次成功请求都不超过 10 条
      expect(requests.slice(0, 3).map((r) => [r.size, r.ok])).toEqual([[25, false], [12, false], [6, true]]);

      const before = requests.length;
      const second = await svc.embedBatch(Array.from({ length: 9 }, (_, i) => `t${i}`));
      expect(second).toHaveLength(9);
      // 记住已发现的上限 6:第二次直接按 6+3 发，没有再次触发 400
      expect(requests.slice(before)).toEqual([{ size: 6, ok: true }, { size: 3, ok: true }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not split a non-batch 400 (e.g. invalid key)', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls++;
      return new Response('{"error":{"message":"invalid api key"}}', { status: 400 });
    });
    try {
      const svc = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: 3, maxBatchSize: 2 });
      await expect(svc.embedBatch(['a', 'b'])).rejects.toThrow('HTTP 400');
      expect(calls).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
