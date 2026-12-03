/**
 * @file How loginFailure_classify walks a cause chain: depth limit, non-object links, first-found wins.
 */
import { loginFailure_classify } from '../src/connect/loginFailure';

describe('loginFailure_classify cause chain', () => {
  it('stops at a link that is neither an object nor a string, keeping the error\'s own message', () => {
    const error: Error = Object.assign(new Error('No server response!'), { cause: 42 });
    expect(loginFailure_classify(error)).toEqual({ kind: 'other', message: 'No server response!' });
  });

  it('takes a string link as the message and stops there', () => {
    const error: Error = Object.assign(new Error('fetch failed'), { cause: 'socket hang up' });
    expect(loginFailure_classify(error)).toEqual({ kind: 'other', message: 'socket hang up' });
  });

  it('does not let a string link replace a message already found', () => {
    const error: Error = Object.assign(new Error('told first'), { cause: 'told later' });
    expect(loginFailure_classify(error)).toEqual({ kind: 'other', message: 'told first' });
  });

  it('reads six links and no more', () => {
    let chain: Record<string, unknown> = { code: 'ECONNREFUSED' };
    for (let index: number = 0; index < 6; index++) chain = { cause: chain };
    expect(loginFailure_classify(chain).kind).toBe('other');
    expect(loginFailure_classify(chain.cause).kind).toBe('network');
  });

  it('keeps the first status, code and message found, and ignores unknown codes', () => {
    const error: Record<string, unknown> = {
      code: 'EWHATEVER',
      status: 'not a number',
      message: 'fetch failed',
      cause: { status: 502, code: 'ETIMEDOUT', message: 'first', cause: { status: 401, code: 'CERT_REVOKED', message: 'second' } },
    };
    expect(loginFailure_classify(error)).toEqual({ kind: 'network', code: 'ETIMEDOUT', message: 'first' });
  });

  it('a credentials status wins over a code; a non-credentials status rides along on other', () => {
    expect(loginFailure_classify({ status: 401, code: 'ETIMEDOUT', message: 'no' })).toEqual({ kind: 'credentials', status: 401, message: 'no' });
    expect(loginFailure_classify({ response: { status: 500 }, message: 'boom' })).toEqual({ kind: 'other', status: 500, message: 'boom' });
    expect(loginFailure_classify(null)).toEqual({ kind: 'other', message: 'null' });
  });
});
