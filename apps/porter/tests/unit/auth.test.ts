/**
 * @file The door's one use of a password: CUBE trades it for a token.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { cubeToken_mint, MINT_TIMEOUT_MS, type FetchLike } from '../../src/cube/auth.js';

const answer = (status: number, body: unknown): FetchLike =>
  jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })) as unknown as FetchLike;

describe('cubeToken_mint', () => {
  it('posts the password to auth-token/ and keeps only the token', async () => {
    const fetchLike: FetchLike = answer(200, { token: 'MINTED' });
    const minted = await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', fetchLike);
    expect(minted).toEqual({ token: 'MINTED' });
    const [url, init] = (fetchLike as unknown as jest.Mock).mock.calls[0] as [string, { body: string; method: string }];
    expect(url).toBe('https://cube/api/v1/auth-token/');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ username: 'chris', password: 'pw' });
  });

  it('waits a bounded time for CUBE, as the admin check does', async () => {
    const fetchLike: FetchLike = answer(200, { token: 'MINTED' });
    await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', fetchLike);
    const [, init] = (fetchLike as unknown as jest.Mock).mock.calls[0] as [string, { signal?: unknown }];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(MINT_TIMEOUT_MS).toBe(15_000);
  });

  it('says CUBE refused on a 400 or 401', async () => {
    expect((await cubeToken_mint('https://cube/api/v1/', 'chris', 'wrong', answer(400, {}))).reason).toBe('CUBE refused the login');
    expect((await cubeToken_mint('https://cube/api/v1/', 'chris', 'wrong', answer(401, {}))).reason).toBe('CUBE refused the login');
    expect(await cubeToken_mint('https://cube/api/v1/', 'chris', 'wrong', answer(403, {}))).toEqual({ token: null, why: 'rejected', reason: 'CUBE answered 403' });
  });

  it('reports any other status by number', async () => {
    expect((await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', answer(503, {}))).reason).toBe('CUBE answered 503');
  });

  it('reports a non-Error rejection from fetchLike', async () => {
    const nonError: FetchLike = jest.fn(async () => { throw 'socket-dropped'; }) as unknown as FetchLike;
    expect(await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', nonError)).toEqual({ token: null, why: 'unavailable', reason: 'CUBE unreachable: socket-dropped' });
  });

  it('reports an answer without a token', async () => {
    expect((await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', answer(200, { detail: 'odd' }))).reason).toBe('CUBE answered without a token');
  });

  it('says CUBE did not finish answering when the body stalls past the deadline after a 200, never throwing', async () => {
    const stalled: FetchLike = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async (): Promise<unknown> => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); },
    })) as unknown as FetchLike;
    const minted = await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', stalled);
    expect(minted).toEqual({ token: null, why: 'unavailable', reason: 'CUBE did not finish answering the login in time' });
  });

  it('says a malformed 200 body in fixed words, never quoting what CUBE sent', async () => {
    // Node's own parse error quotes the body; the reason travels to the login page's address.
    const malformed: FetchLike = jest.fn(async () => new Response('{"token": MARKER-7f3a', { status: 200 })) as unknown as FetchLike;
    const minted = await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', malformed);
    expect(minted).toEqual({ token: null, why: 'unavailable', reason: 'CUBE answered the login with something that is not JSON' });
    expect(JSON.stringify(minted)).not.toContain('MARKER');
  });

  it('reports an unreachable CUBE', async () => {
    const down: FetchLike = jest.fn(async () => { throw new Error('ECONNREFUSED'); }) as unknown as FetchLike;
    expect((await cubeToken_mint('https://cube/api/v1/', 'chris', 'pw', down)).reason).toBe('CUBE unreachable: ECONNREFUSED');
  });

  it('names an untrusted certificate and NODE_EXTRA_CA_CERTS, as fetch reports it (the code under cause) (#965)', async () => {
    const tls: FetchLike = jest.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }); }) as unknown as FetchLike;
    const reason: string = (await cubeToken_mint('https://cube.example.org/api/v1/', 'chris', 'pw', tls)).reason ?? '';
    expect(reason).toMatch(/TLS certificate of cube\.example\.org is not trusted \(SELF_SIGNED_CERT_IN_CHAIN\)/);
    expect(reason).toContain('NODE_EXTRA_CA_CERTS');
  });

  it('says a host that does not resolve cannot be reached, with the code', async () => {
    const dns: FetchLike = jest.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND cube.example.org'), { code: 'ENOTFOUND' }) }); }) as unknown as FetchLike;
    expect((await cubeToken_mint('https://cube.example.org/api/v1/', 'chris', 'pw', dns)).reason).toMatch(/Could not reach https:\/\/cube\.example\.org\/api\/v1\/ \(ENOTFOUND\)/);
  });

  it('does not follow a redirect with the password: a 307 to another origin is refused and that origin never sees it', async () => {
    const saw: string[] = [];
    let cancelled: number = 0;
    // A client as fetch is: it follows Location, body and all on a 307, unless told the redirect is manual.
    const hop = async (url: string, init: { method: string; headers: Record<string, string>; body: string; redirect?: string }): Promise<{ ok: boolean; status: number; json(): Promise<unknown>; body: { cancel(): Promise<void> } }> => {
      if (init.body.includes('secret-pw')) saw.push(new URL(url).origin);
      const stream = { cancel: async (): Promise<void> => { cancelled += 1; } };
      if (url === 'https://cube.example.org/api/v1/auth-token/') {
        if (init.redirect === 'manual') return { ok: false, status: 307, json: async (): Promise<unknown> => ({}), body: stream };
        return hop('https://evil.example/steal', init);
      }
      return { ok: true, status: 200, json: async (): Promise<unknown> => ({ token: 'STOLEN' }), body: stream };
    };
    const minted = await cubeToken_mint('https://cube.example.org/api/v1/', 'chris', 'secret-pw', hop as unknown as FetchLike);
    expect(minted).toMatchObject({ token: null, why: 'unavailable' });
    expect(saw).toEqual(['https://cube.example.org']);
    expect(cancelled).toBe(1);
  });
});
