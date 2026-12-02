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
 * - adminToken_fetch: trades admin credentials for a token.
 *
 * Typical usage:
 * ```ts
 * const adminToken: string | undefined = await adminToken_fetch(chrisPlugin, adminCreds);
 * ```
 *
 * Dependencies: `@fnndsc/cumin` (the plugin group's client, `Client.getAuthToken`, the error stack).
 *
 * @module
 */
import { ChRISPlugin, Client, errorStack } from '@fnndsc/cumin';

import type { AdminCredentials } from './store_import.js';

/**
 * Trades admin credentials for a token at the connected CUBE.
 *
 * @param chrisPlugin - The plugin group whose client names the CUBE.
 * @param adminCreds - The credentials, when given; both a username and a password are needed.
 * @returns The token, or undefined when no credentials were given, nobody is
 *   connected, or CUBE refused them (said as a warning on the error stack).
 *
 * @example
 * ```ts
 * const adminToken: string | undefined = await adminToken_fetch(new ChRISPlugin(), { username: 'chris', password: 'secret' });
 * ```
 */
export async function adminToken_fetch(chrisPlugin: ChRISPlugin, adminCreds: AdminCredentials | undefined): Promise<string | undefined> {
  let adminToken: string | undefined;
  if (adminCreds && adminCreds.username && adminCreds.password) {
    const client: Client | null = await chrisPlugin.client_get();
    if (client) {
      const authUrl: string = client.url + 'auth-token/';
      try {
        const token: string = await Client.getAuthToken(
          authUrl,
          adminCreds.username,
          adminCreds.password
        );
        if (token) {
          adminToken = token;
        }
      } catch (e: unknown) {
        const msg: string = e instanceof Error ? e.message : String(e);
        errorStack.stack_push('warning', `Failed to get admin token: ${msg}`);
      }
    }
  }
  return adminToken;
}
