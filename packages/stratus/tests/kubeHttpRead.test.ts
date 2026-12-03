/**
 * @file The Kubernetes wire parses each JSON answer by name: an answer that
 * is no JSON is refused as the call that asked for it, never quoted (a
 * secret's answer holds it). Over a stand-in `node:https`; synthetic values.
 */
import { EventEmitter } from 'node:events';
import { describe, it, expect, jest } from '@jest/globals';

/** What the stand-in server answers next. */
const world: { body: string } = { body: '' };

/** A stand-in for `https.request`: answers 200 with the body set, once the request ends. */
function request(_url: URL, _options: unknown, respond: (res: EventEmitter & { statusCode: number }) => void): EventEmitter {
  const req = Object.assign(new EventEmitter(), {
    write: (): void => undefined,
    destroy: (): void => undefined,
    end: (): void => {
      const res = Object.assign(new EventEmitter(), { statusCode: 200 });
      respond(res);
      res.emit('data', Buffer.from(world.body, 'utf-8'));
      res.emit('end');
    },
  });
  return req;
}

jest.unstable_mockModule('node:https', () => ({ request }));

const { kubeApi_make } = await import('../src/kube/kubeHttp.js');

const ACCESS = { server: 'https://api.example.test:6443', ca: null, cert: null, key: null, token: null };

describe('the Kubernetes wire', () => {
  it('reads a JSON answer', async () => {
    world.body = '{"kind":"Secret"}';
    await expect(kubeApi_make(ACCESS).json_get('/x')).resolves.toStrictEqual({ kind: 'Secret' });
  });

  it('refuses an answer that is no JSON by the call, never quoting it', async () => {
    world.body = '{"data":{"token":"MARKER-SECRET-7f3a"';
    const api = kubeApi_make(ACCESS);
    for (const asked of [api.json_get('/api/v1/secrets/s'), api.json_post('/api/v1/x', {})]) {
      const error: unknown = await asked.catch((caught: unknown): unknown => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/^(GET \/api\/v1\/secrets\/s|POST \/api\/v1\/x): /);
      expect((error as Error).message).not.toContain('MARKER-SECRET');
    }
  });
});
