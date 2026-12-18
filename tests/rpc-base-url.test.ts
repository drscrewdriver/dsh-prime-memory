import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeRpc } from '../client/src/rpc.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubBrowser(baseURI: string): string[] {
  const seen: string[] = [];
  vi.stubGlobal('document', { baseURI });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ ok: true, value: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return seen;
}

const rpc = makeRpc({} as never);

describe('client RPC endpoint URL resolution', () => {
  it('keeps the root deployment URL unchanged', async () => {
    const seen = stubBrowser('http://host:13080/');
    const result = await rpc('dsh-memory/list-records', {});
    expect(result).toEqual({ ok: true, value: {} });
    expect(seen).toEqual(['http://host:13080/dsh-memory/rpc/list-records']);
  });

  it('resolves under a trailing-slash sub-path', async () => {
    const seen = stubBrowser('http://host:5666/app/Harness/dsh/');
    await rpc('dsh-memory/list-records', {});
    expect(seen).toEqual(['http://host:5666/app/Harness/dsh/dsh-memory/rpc/list-records']);
  });

  it('resolves against the directory of index.html', async () => {
    const seen = stubBrowser('http://host:5666/app/Harness/dsh/index.html');
    await rpc('dsh-memory/list-records', {});
    expect(seen).toEqual(['http://host:5666/app/Harness/dsh/dsh-memory/rpc/list-records']);
  });

  it('treats a dot-less last segment as a directory without trailing slash', async () => {
    const seen = stubBrowser('http://host:5666/app/Harness/dsh');
    await rpc('dsh-memory/list-records', {});
    expect(seen).toEqual(['http://host:5666/app/Harness/dsh/dsh-memory/rpc/list-records']);
  });

  it('falls back to the site root without document', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ ok: true, value: {} }), { status: 200 });
    }));
    await rpc('dsh-memory/list-records', {});
    expect(seen).toEqual(['/dsh-memory/rpc/list-records']);
  });

  it('still rejects non-2xx responses with the transport error', async () => {
    vi.stubGlobal('document', { baseURI: 'http://host:5666/app/Harness/dsh/' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    await expect(rpc('dsh-memory/list-records', {})).rejects.toThrow(
      'transport failure for dsh-memory/list-records: HTTP 404',
    );
  });
});
