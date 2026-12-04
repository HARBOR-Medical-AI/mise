/**
 * @file Minimal typings for proxy-from-env (the package ships none): exactly
 * the surface the guarded request uses, the one axios reads its proxy with.
 *
 * Key components:
 * - `getProxyForUrl`: the proxy the environment names for an address.
 *
 * Typical usage:
 * ```ts
 * const proxy: string = getProxyForUrl('https://cube.example/api/v1/');
 * ```
 *
 * Dependencies: the `proxy-from-env` package (axios's own proxy choice).
 *
 * @module
 */
declare module 'proxy-from-env' {
  /**
   * The proxy the environment names for an address (`HTTPS_PROXY` for https,
   * `HTTP_PROXY` for http, none when `NO_PROXY` names the host).
   *
   * @param url - The address asked.
   * @returns The proxy's address; empty for none.
   */
  function proxyUrl_get(url: string): string;
  export { proxyUrl_get as getProxyForUrl };
}
