/**
 * @file The one thing the door does with a password: trade it for a token.
 *
 * CUBE is the identity provider. The porter posts the operator's password to
 * `auth-token/` once, keeps the token it gets back for the session it
 * starts, and holds no password anywhere — not in memory past this call,
 * not on disk, not on a child's argv.
 *
 * @module
 */
import { loginFailure_classify, loginFailure_lines, type LoginFailure } from '@fnndsc/cumin/login-failure';

/** What CUBE said to a login. */
export type TokenMint =
  | {
    /** The token CUBE issued. */
    token: string;
  }
  | {
    token: null;
    /**
     * What kind of no this is. `rejected`: CUBE heard the name and the
     * password and refused them. `unavailable`: no verdict on the password
     * was given at all (CUBE unreachable, a certificate it could not be
     * trusted by, a failure of its own, an answer with no token in it).
     * Only the first says anything about the password.
     */
    why: 'rejected' | 'unavailable';
    /** The words for the person: CUBE's status, or the network's word. */
    reason: string;
  };

/** The shape of `fetch` this module needs, so a test can stand one in. */
export type FetchLike = (url: string, init: MintInit) => Promise<MintAnswer>;

/**
 * What a login sends.
 *
 * @example
 * const init: MintInit = { method: 'POST', headers: {}, body: '{}', redirect: 'manual', signal: AbortSignal.timeout(MINT_TIMEOUT_MS) };
 */
export interface MintInit {
  /** The HTTP method. */
  method: string;
  /** The request's headers. */
  headers: Record<string, string>;
  /** The name and password, as JSON. */
  body: string;
  /** Never followed: a redirect is refused. */
  redirect: 'manual';
  /** Ends a login CUBE does not answer in time. */
  signal: AbortSignal;
}

/**
 * How long a login waits for CUBE, as the admin check does.
 *
 * @example
 * const signal: AbortSignal = AbortSignal.timeout(MINT_TIMEOUT_MS);
 */
export const MINT_TIMEOUT_MS: number = 15_000;

/** An answer to a login: the admin check's answer, with whether it was a success. */
export type MintAnswer = AdminAnswer & {
  /** Whether the status was a success (2xx). */
  ok: boolean;
};

/**
 * Classifies a thrown fetch error from CUBE's token endpoint into a `TokenMint` refusal.
 *
 * @param error - Thrown error.
 * @param cubeUrl - CUBE API URL.
 * @returns The classified `TokenMint` refusal.
 */
function mintFetchError_classify(error: unknown, cubeUrl: string): TokenMint {
  // fetch nests the network's word under `cause`: an untrusted certificate
  // or an unreachable host says so, as chell's login does (#965).
  const failure: LoginFailure = loginFailure_classify(error);
  if (failure.kind === 'tls' || failure.kind === 'network') {
    return { token: null, why: 'unavailable', reason: loginFailure_lines(failure, cubeUrl).join(' ') };
  }
  return { token: null, why: 'unavailable', reason: `CUBE unreachable: ${error instanceof Error ? error.message : String(error)}` };
}

/**
 * Classifies a non-2xx HTTP status from CUBE's token endpoint into a `TokenMint` refusal.
 *
 * @param status - HTTP status code.
 * @returns The classified `TokenMint` refusal.
 */
function mintErrorStatus_classify(status: number): TokenMint {
  // CUBE says 400 to a name and password it does not know, and 401 or 403 to one it will not let in: those
  // are verdicts on the credentials. Anything else is CUBE's own trouble, and says nothing of the password.
  const rejected: boolean = status === 400 || status === 401 || status === 403;
  const reason: string = status === 400 || status === 401 ? 'CUBE refused the login' : `CUBE answered ${String(status)}`;
  return { token: null, why: rejected ? 'rejected' : 'unavailable', reason };
}

/**
 * Trades a password for a CUBE token. A redirect is not followed, so the
 * password goes to the one CUBE and nowhere it points (a 307 or 308 would
 * send the body again); it counts as CUBE not answering, and its body is let
 * go of.
 *
 * @param cubeUrl - The CUBE API base, trailing slash included.
 * @param username - The operator's CUBE username.
 * @param password - The operator's password; used here and nowhere else.
 * @param fetchLike - The HTTP client; the global `fetch` by default.
 * @returns The token, or the reason there is none.
 *
 * @example
 * const minted = await cubeToken_mint('https://cube.example.org/api/v1/', 'chris', password);
 * if (minted.token === null) console.error(minted.reason);
 */
export async function cubeToken_mint(
  cubeUrl: string,
  username: string,
  password: string,
  fetchLike: FetchLike = fetch as unknown as FetchLike,
): Promise<TokenMint> {
  let response: MintAnswer;
  try {
    response = await fetchLike(`${cubeUrl}auth-token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      redirect: 'manual',
      // A CUBE that never answers is reported as not answering, not waited on for ever.
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    return mintFetchError_classify(error, cubeUrl);
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch((): void => undefined);
    return { token: null, why: 'unavailable', reason: `CUBE answered ${String(response.status)}, a redirect the password is not sent on to` };
  }
  if (!response.ok) {
    await response.body?.cancel().catch((): void => undefined);
    return mintErrorStatus_classify(response.status);
  }
  return mintedToken_read(response);
}

/**
 * The token in an accepted login's answer, read within the login's deadline.
 *
 * @param response - CUBE's 2xx answer to the login.
 * @returns The token, or why there is none: a body that stalls past the
 *   deadline, is not JSON, or names no token is CUBE not answering, never a
 *   crash of the caller.
 */
async function mintedToken_read(response: MintAnswer): Promise<TokenMint> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (error: unknown) {
    await response.body?.cancel().catch((): void => undefined);
    // Fixed words only: a JSON parse error quotes the body, and the reason reaches the login page's address.
    const stalled: boolean = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { token: null, why: 'unavailable', reason: stalled ? 'CUBE did not finish answering the login in time' : 'CUBE answered the login with something that is not JSON' };
  }
  const token: unknown = typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined;
  if (typeof token !== 'string' || token.length === 0) {
    return { token: null, why: 'unavailable', reason: 'CUBE answered without a token' };
  }
  return { token };
}

/** What CUBE says of the credentials a caller presents. */
export type AdminVerdict = 'admin' | 'not-admin' | 'refused' | 'unreachable';

/** The shape of an answer the admin check reads: its status, its body to read or let go. */
export interface AdminAnswer {
  status: number;
  json(): Promise<unknown>;
  /** The body stream, when the client has one; let go of when the answer is not read. */
  body?: { cancel(): Promise<void> } | null;
}

/** The shape of `fetch` the admin check needs, so a test can stand one in. */
export type AdminFetch = (url: string, init: { headers: Record<string, string>; redirect: 'manual' }) => Promise<AdminAnswer>;

/**
 * Asks CUBE whether the credentials presented are an administrator's. The
 * API root answers a signed-in caller with its links, and names the `admin`
 * link only to an administrator (`collection_links.admin`; it is the link the
 * plugin upload workflow reads, and fails without when the user is not an
 * admin). The root is a list of feeds, so one item is asked for (`?limit=1`;
 * the links do not change with it). CUBE does the verifying: the header is
 * handed over as it came, a token or Basic credentials, and neither is kept
 * or logged here. A redirect is not followed, so the header goes to the one
 * CUBE and nowhere it points; it counts as CUBE not answering. Every answer
 * not read is let go of.
 *
 * @param cubeUrl - The CUBE API base, trailing slash included.
 * @param authorization - The caller's `Authorization` header.
 * @param fetchLike - The HTTP client; the global `fetch` by default.
 * @returns `admin` when the root names the admin link, `not-admin` when it does not, `refused` when CUBE does not accept the credentials, `unreachable` when CUBE does not answer.
 */
export async function cubeAdmin_check(
  cubeUrl: string,
  authorization: string,
  fetchLike: AdminFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }),
): Promise<AdminVerdict> {
  let response: AdminAnswer;
  try {
    response = await fetchLike(`${cubeUrl}?limit=1`, { headers: { Authorization: authorization, Accept: 'application/json' }, redirect: 'manual' });
  } catch {
    return 'unreachable';
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch((): void => undefined);
    return response.status === 401 || response.status === 403 ? 'refused' : 'unreachable';
  }
  let body: unknown = null;
  try { body = await response.json(); } catch { body = null; }
  const links: unknown = typeof body === 'object' && body !== null ? (body as { collection_links?: unknown }).collection_links : undefined;
  const admin: unknown = typeof links === 'object' && links !== null ? (links as { admin?: unknown }).admin : undefined;
  return typeof admin === 'string' && admin.length > 0 ? 'admin' : 'not-admin';
}
