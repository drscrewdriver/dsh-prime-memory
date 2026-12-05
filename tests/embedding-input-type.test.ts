/**
 * #62 input_type（非对称检索）请求面回归。
 *
 * 钉两件事：
 *   1. **空值零漂移**——`inputType` 为 ''/缺省时请求体逐字保持 `{ model, input }`
 *      （存量远程端点不吃多余字段，多一个键都可能被严格校验的服务 400）；
 *   2. **非空即发送**——'query'/'document' 以 `input_type` 键随请求体发出。
 * 另钉 providerInfo 不含 inputType：只改 input_type 不得被 swapProvider 判成
 * 换 provider（那会清空向量表重建）。
 */
import { describe, expect, it, vi } from 'vitest';
import { RemoteEmbeddingService } from '../src/store/embedding.js';

function stubFetchCapture(): { bodies: Array<Record<string, unknown>> } {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return Response.json({ data: [{ index: 0, embedding: [1, 0, 0] }] });
  });
  return { bodies };
}

describe('#62 input_type 请求体', () => {
  it("inputType='' / 缺省：请求体逐字不含 input_type（存量形态零漂移）", async () => {
    const { bodies } = stubFetchCapture();
    try {
      const a = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: 3, inputType: '' });
      await a.embed('hello');
      const b = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: 3 });
      await b.embed('hello');
      expect(bodies.length).toBe(2);
      for (const body of bodies) {
        expect('input_type' in body).toBe(false);
        expect(Object.keys(body).sort()).toEqual(['input', 'model']);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("inputType='query'/'document'：请求体带 input_type，其余键不变", async () => {
    const { bodies } = stubFetchCapture();
    try {
      const q = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: 3, inputType: 'query' });
      await q.embed('hello');
      const d = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: 3, inputType: 'document' });
      await d.embed('hello');
      expect(bodies[0]).toEqual({ model: 'm', input: ['hello'], input_type: 'query' });
      expect(bodies[1]).toEqual({ model: 'm', input: ['hello'], input_type: 'document' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('providerInfo 不带 inputType：只改 input_type 不得触发 swapProvider 重建', () => {
    const svc = new RemoteEmbeddingService({ baseUrl: 'http://x/v1', apiKey: '', model: 'm', dimensions: 3, inputType: 'query' });
    const info = svc.getProviderInfo();
    expect(info).toEqual({ provider: 'remote', model: 'm', dimensions: 3 });
    expect('inputType' in info).toBe(false);
  });
});
