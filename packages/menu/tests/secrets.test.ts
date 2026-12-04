/**
 * @file The options whose value is a secret, and the commands on which `-p` is one.
 */
import { describe, it, expect } from '@jest/globals';
import { PASSWORD_VERBS, SECRET_LONG_OPTIONS, secretOptions_list } from '../src/secrets.js';

describe('the secret options', () => {
  it('are the long options on any command, and `-p` too on a password verb', () => {
    expect([...SECRET_LONG_OPTIONS].sort()).toEqual(['--adminPassword', '--auth-token', '--password', '--token']);
    expect(secretOptions_list('ls')).toEqual(SECRET_LONG_OPTIONS);
    for (const verb of ['connect', 'chell', 'calypso']) expect(secretOptions_list(verb)).toEqual([...SECRET_LONG_OPTIONS, '-p']);
  });

  it('count `-p` on `auth`, where chell takes a password', () => {
    expect(PASSWORD_VERBS).toContain('auth');
    expect(secretOptions_list('auth')).toContain('-p');
  });
});
