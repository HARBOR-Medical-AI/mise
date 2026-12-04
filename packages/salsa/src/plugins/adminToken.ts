/**
 * @file The admin token a plugin registration is made with.
 *
 * Registering a plugin through CUBE's admin endpoint wants an administrator's
 * token. When admin credentials are given, they are traded for one at the
 * connected CUBE's `auth-token/`; a refusal is a warning on the error stack,
 * and the registration goes on without a token (CUBE then says whether the
 * caller's own session may register).
 *
 * Key components:
 * - AdminLogin: admin credentials with both their parts.
 * - adminCreds_complete: whether credentials name both a username and a password.
 * - adminToken_fetch: trades complete admin credentials for a token.
 *
 * Typical usage:
 * ```ts
 * const adminToken: string | undefined = adminCreds_complete(adminCreds) ? await adminToken_fetch(chrisPlugin, adminCreds) : undefined;
 * ```
 *
 * Credentials that are not complete are not traded at all: the caller goes on to register without waiting.
 *
 * Dependencies: `@fnndsc/cumin` (the plugin group's client, `authToken_get`, which follows no redirect with the password, the error stack).
 *
 * @module
 */
import { authToken_get, ChRISPlugin, errorStack, type Client } from '@fnndsc/cumin';

import type { AdminCredentials } from './store_import.js';

/**
 * Admin credentials with both their parts.
 *
 * @example
 * ```ts
 * const login: AdminLogin = { username: 'chris', password: 'secret' };
 * ```
 */
export interface AdminLogin {
  /** The administrator's name. */
  username: string;
  /** Their password. */
  password: string;
}

/**
 * Whether credentials name both a username and a password: only such are traded for a token.
 *
 * @param adminCreds - The credentials, when given.
 * @returns True when both parts are there and not empty.
 *
 * @example
 * ```ts
 * adminCreds_complete({ username: 'chris' }); // false
 * ```
 */
export function adminCreds_complete(adminCreds: AdminCredentials | undefined): adminCreds is AdminLogin {
  return Boolean(adminCreds && adminCreds.username && adminCreds.password);
}

/**
 * Trades admin credentials for a token at the connected CUBE.
 *
 * @param chrisPlugin - The plugin group whose client names the CUBE.
 * @param adminCreds - The credentials, both parts given.
 * @returns The token, or undefined when nobody is connected or CUBE refused
 *   them (said as a warning on the error stack).
 *
 * @example
 * ```ts
 * const adminToken: string | undefined = await adminToken_fetch(new ChRISPlugin(), { username: 'chris', password: 'secret' });
 * ```
 */
export async function adminToken_fetch(chrisPlugin: ChRISPlugin, adminCreds: AdminLogin): Promise<string | undefined> {
  let adminToken: string | undefined;
  const client: Client | null = await chrisPlugin.client_get();
  if (client) {
    try {
      // Resolved below the root, never joined as text: a root given without its slash could otherwise name another host.
      const root: URL = new URL(client.url.endsWith('/') ? client.url : `${client.url}/`);
      const token: string = await authToken_get(
        new URL('auth-token/', root).href,
        adminCreds.username,
        adminCreds.password,
        root,
      );
      if (token) {
        adminToken = token;
      }
    } catch (e: unknown) {
      const msg: string = e instanceof Error ? e.message : String(e);
      errorStack.stack_push('warning', `Failed to get admin token: ${msg}`);
    }
  }
  return adminToken;
}
