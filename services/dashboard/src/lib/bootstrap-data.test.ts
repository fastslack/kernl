import { describe, it, expect, afterEach } from 'bun:test';
import { safeFetch, startShellReads } from './bootstrap-data.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stub(fn: () => Promise<Response>) {
  globalThis.fetch = fn as unknown as typeof fetch;
}

describe('safeFetch', () => {
  it('returns the parsed body of a 2xx answer', async () => {
    stub(async () => new Response('{"ok":true}', { status: 200 }));
    expect(await safeFetch('/api/x')).toEqual({ ok: true });
  });
  it('is null on a non-2xx answer', async () => {
    stub(async () => new Response('{"error":"no"}', { status: 500 }));
    expect(await safeFetch('/api/x')).toBeNull();
  });
  it('is null on a network error or a body that is not JSON', async () => {
    stub(async () => { throw new Error('down'); });
    expect(await safeFetch('/api/x')).toBeNull();
    stub(async () => new Response('<html>', { status: 200 }));
    expect(await safeFetch('/api/x')).toBeNull();
  });
});

describe('shell startup reads', () => {
  it('shares pending reads with the first connection and refreshes on reconnection', async () => {
    let calls = 0;
    let finish!: (ok: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    const connect = startShellReads([async () => { calls++; return pending; }]);
    const first = connect();
    expect(calls).toBe(1);
    finish(true);
    await first;
    expect(calls).toBe(1);
    await connect();
    expect(calls).toBe(2);
  });

  it('only retries the startup reads that failed', async () => {
    const calls = [0, 0, 0];
    const connect = startShellReads([
      async () => { calls[0]++; return true; },
      async () => { calls[1]++; return false; },
      async () => { calls[2]++; throw new Error('offline'); },
    ]);
    await connect();
    expect(calls).toEqual([1, 2, 2]);
  });
});
