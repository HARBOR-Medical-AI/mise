/**
 * @file The stratus grammar: the words a VM, a cluster, an SSH user and key,
 * a CUBE account, a host and a berth are spelled with, as stratus enforces
 * them and ARGUS checks them before it asks. ARGUS once kept its own copies;
 * the drifts they had are pinned here — a VM name ending in a hyphen, and the
 * users seat's own login and e-mail rules.
 *
 * @module
 */

import { describe, it, expect } from '@jest/globals';
import {
  BERTH_CPUS, BERTH_MEMORY, CLUSTER_NAME, EMAIL, GROUP_NAME, HOST_NAME, SSH_KEY_LINE, SSH_USER_RESERVED,
  SSH_USER_WORD, USER_NAME, VM_NAME, sshUser_isAdmissible,
} from '../src/stratusGrammar';

describe('VM_NAME', () => {
  it('accepts a DNS label of at most 32: a letter first, no hyphen last', () => {
    for (const name of ['store', 'blt-2', 'a1', 'a', `a${'b'.repeat(31)}`]) expect(VM_NAME.test(name)).toBe(true);
  });

  it("refuses a trailing hyphen (ARGUS's copy took `web-`), capitals, a digit or hyphen first, 33 characters, empty", () => {
    for (const name of ['web-', 'Store', '1a', '-a', `a${'b'.repeat(32)}`, '', 'a_b']) expect(VM_NAME.test(name)).toBe(false);
  });
});

describe('CLUSTER_NAME', () => {
  it('accepts a DNS label of at most 54 and refuses past it or a hyphen last', () => {
    expect(CLUSTER_NAME.test('chris-lab')).toBe(true);
    expect(CLUSTER_NAME.test(`a${'b'.repeat(53)}`)).toBe(true);
    expect(CLUSTER_NAME.test(`a${'b'.repeat(54)}`)).toBe(false);
    expect(CLUSTER_NAME.test('lab-')).toBe(false);
    expect(CLUSTER_NAME.test('Lab')).toBe(false);
  });
});

describe('SSH user and key', () => {
  it('admits a POSIX login that is not reserved', () => {
    expect(SSH_USER_WORD.test('ops')).toBe(true);
    expect(SSH_USER_WORD.test('_svc-1')).toBe(true);
    expect(SSH_USER_WORD.test('Ops')).toBe(false);
    expect(SSH_USER_WORD.test('1ops')).toBe(false);
    expect([...SSH_USER_RESERVED]).toEqual(['root', 'ubuntu']);
    expect(sshUser_isAdmissible('ops')).toBe(true);
    expect(sshUser_isAdmissible('root')).toBe(false);
    expect(sshUser_isAdmissible('ubuntu')).toBe(false);
    expect(sshUser_isAdmissible('Ops')).toBe(false);
  });

  it('accepts one public key line and refuses a private key or a bare type', () => {
    expect(SSH_KEY_LINE.test('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB me@host')).toBe(true);
    expect(SSH_KEY_LINE.test('ecdsa-sha2-nistp384 AAAAE2VjZHNhLXNoYTItbmlzdHA')).toBe(true);
    expect(SSH_KEY_LINE.test('ssh-ed25519')).toBe(false);
    expect(SSH_KEY_LINE.test('ssh-dss AAAAB3NzaC1kc3MAAACBAP')).toBe(false);
    expect(SSH_KEY_LINE.test('-----BEGIN OPENSSH PRIVATE KEY-----')).toBe(false);
  });
});

describe('CUBE account words', () => {
  it("takes CUBE's username rule — the users seat once refused capitals and dots and took two letters", () => {
    expect(USER_NAME.test('Alice.x')).toBe(true);
    expect(USER_NAME.test('a@b+c')).toBe(true);
    expect(USER_NAME.test('ab')).toBe(false);
    expect(USER_NAME.test('a'.repeat(33))).toBe(false);
    expect(USER_NAME.test('al ice')).toBe(false);
    // A name is an operand on `chris user add`: a leading dash would read as an option.
    expect(USER_NAME.test('--on')).toBe(false);
    expect(USER_NAME.test('-abcd')).toBe(false);
    expect(USER_NAME.test('@abcd')).toBe(false);
    expect(USER_NAME.test('a-bc')).toBe(true);
    expect(USER_NAME.test('_abc')).toBe(true);
    expect(USER_NAME.test('a'.repeat(32))).toBe(true);
  });

  it('refuses a comma in an e-mail — the users seat once took one', () => {
    expect(EMAIL.test('alice@lab.org')).toBe(true);
    expect(EMAIL.test('a,b@lab.org')).toBe(false);
    expect(EMAIL.test('alice@lab')).toBe(false);
    expect(EMAIL.test('al ice@lab.org')).toBe(false);
  });

  it('takes a group name of 1 to 150', () => {
    expect(GROUP_NAME.test('lab')).toBe(true);
    expect(GROUP_NAME.test('g'.repeat(150))).toBe(true);
    expect(GROUP_NAME.test('g'.repeat(151))).toBe(false);
    expect(GROUP_NAME.test('')).toBe(false);
  });
});

describe('host and berth', () => {
  it('takes a dotted lower-case host name', () => {
    expect(HOST_NAME.test('chris.example.org')).toBe(true);
    expect(HOST_NAME.test('localhost')).toBe(false);
    expect(HOST_NAME.test('Chris.example.org')).toBe(false);
    expect(HOST_NAME.test('-a.example.org')).toBe(false);
  });

  it('takes CPUs to two decimals and memory to one', () => {
    expect(BERTH_CPUS.test('2')).toBe(true);
    expect(BERTH_CPUS.test('2.25')).toBe(true);
    expect(BERTH_CPUS.test('2.255')).toBe(false);
    expect(BERTH_CPUS.test('-1')).toBe(false);
    expect(BERTH_MEMORY.test('4')).toBe(true);
    expect(BERTH_MEMORY.test('1.5')).toBe(true);
    expect(BERTH_MEMORY.test('1.55')).toBe(false);
    expect(BERTH_MEMORY.test('1G')).toBe(false);
  });
});
