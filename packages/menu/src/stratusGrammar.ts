/**
 * @file The words stratus takes on a line: a VM's and a cluster's name, a
 * door's SSH user and key, a CUBE account's name, email and groups, a host
 * name, and a berth's limits.
 *
 * stratus refuses a line that breaks one of these; a surface that writes
 * stratus lines checks the same rule before writing, so what it offers is
 * never a line the engine would refuse. Both read them here. Each command
 * keeps its own wording for a refusal.
 *
 * Key components:
 * - VM_NAME, CLUSTER_NAME, HOST_NAME: names (a hostname label, a DNS label, a host).
 * - SSH_USER_WORD, SSH_USER_RESERVED, sshUser_isAdmissible: who a door admits.
 * - SSH_KEY_LINE: one OpenSSH public key line.
 * - USER_NAME, EMAIL, GROUP_NAME: a CUBE account's words.
 * - BERTH_CPUS, BERTH_MEMORY: a berth's limits as typed.
 *
 * Typical usage:
 * ```ts
 * if (!VM_NAME.test(name)) return refusal(`${name}: not a VM's name`);
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** A VM's name: a hostname label of at most 32, starting with a letter and never ending with a hyphen. */
export const VM_NAME: RegExp = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;

/** A cluster name is a DNS label: lower-case letters, digits and hyphens, at most 54. */
export const CLUSTER_NAME: RegExp = /^[a-z]([a-z0-9-]{0,52}[a-z0-9])?$/;

/** A Linux user's name, at most 32: lower case, digits, `_` and `-`, not starting with a digit or hyphen. */
export const SSH_USER_WORD: RegExp = /^[a-z_][a-z0-9_-]{0,31}$/;

/** The users a door never admits: root, and the image's own user (the stratus key's). */
export const SSH_USER_RESERVED: ReadonlyArray<string> = ['root', 'ubuntu'];

/** One OpenSSH public key line. */
export const SSH_KEY_LINE: RegExp = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,}( [^\n]*)?$/;

/**
 * A user name CUBE takes: four to thirty-two of Django's letters, never a comma or a slash,
 * and never beginning with `-` or `@`: a name is an operand on `chris user add`, and a
 * leading dash would read as an option there.
 */
export const USER_NAME: RegExp = /^[A-Za-z0-9_.+][A-Za-z0-9_.@+-]{3,31}$/;

/** An email address, as far as a command line can tell; never a comma (a `--groups`-style list would split it). */
export const EMAIL: RegExp = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

/** A CUBE group's name, as a command line carries it. */
export const GROUP_NAME: RegExp = /^[A-Za-z0-9_.@+-]{1,150}$/;

/** A host name: labels of letters, digits and hyphens, ending in a top-level label. */
export const HOST_NAME: RegExp = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A berth's CPUs as typed: a number, at most two decimals (a caller also refuses zero). */
export const BERTH_CPUS: RegExp = /^\d+(\.\d{1,2})?$/;

/** A berth's memory in GiB as typed: a number, at most one decimal (a caller also refuses zero). */
export const BERTH_MEMORY: RegExp = /^\d+(\.\d)?$/;

/**
 * Whether a door may admit a Linux user: a user's name, and not one of
 * {@link SSH_USER_RESERVED}.
 *
 * @param user - The user named.
 * @returns True when stratus would admit it.
 *
 * @example
 * ```ts
 * sshUser_isAdmissible('ops');    // true
 * sshUser_isAdmissible('ubuntu'); // false
 * ```
 */
export function sshUser_isAdmissible(user: string): boolean {
  return SSH_USER_WORD.test(user) && !SSH_USER_RESERVED.includes(user);
}
