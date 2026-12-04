/**
 * @file A stand-in for fetch that behaves as fetch does about redirects: a
 * request that does not ask for `redirect: 'manual'` is sent on to the
 * `Location`, its headers and body with it (as a 307 or 308 would). Every
 * request it is handed is written down, so a test can say which origins
 * ever saw a credential. No network: each address answers as the test says.
 */

/** One request the transport was handed: where it went, how, and what it carried. */
export interface Seen {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: string | null;
}

/** What one address answers with. */
export interface Answer {
  readonly status: number;
  readonly location?: string;
  /** The body: text, or a stream (made fresh for each request by a function). */
  readonly body?: string | (() => ReadableStream<Uint8Array>);
}

/** A transport and what it saw. */
export interface CubeTransport {
  /** The stand-in, to install as `global.fetch`. */
  readonly fetch: typeof fetch;
  /** Every request, in order. */
  readonly seen: Seen[];
  /** The origins that ever saw a credential, each once: `Token <token>`, or a body holding it. */
  readonly origins: (credential: string) => string[];
}

/**
 * A transport answering each address as given.
 *
 * @param answers - What each address answers with; anything else answers 404.
 * @returns The transport.
 */
export function cubeTransport_make(answers: Readonly<Record<string, Answer>>): CubeTransport {
  const seen: Seen[] = [];
  const send = async (url: string, init: RequestInit = {}, hops: number = 0): Promise<Response> => {
    const headers: Headers = new Headers(init.headers);
    seen.push({ url, method: init.method ?? 'GET', authorization: headers.get('Authorization'), body: typeof init.body === 'string' ? init.body : null });
    const answer: Answer = answers[url] ?? { status: 404, body: '{"detail":"Not found."}' };
    if (answer.location !== undefined && init.redirect !== 'manual' && hops < 5) {
      return send(new URL(answer.location, url).href, init, hops + 1);
    }
    const body: string | ReadableStream<Uint8Array> | null = typeof answer.body === 'function' ? answer.body() : answer.body ?? null;
    return new Response(body, { status: answer.status, headers: answer.location === undefined ? {} : { Location: answer.location } });
  };
  return {
    fetch: (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => send(String(input), init)) as typeof fetch,
    seen,
    origins: (credential: string): string[] => [...new Set(seen
      .filter((one: Seen): boolean => one.authorization === `Token ${credential}` || (one.body?.includes(credential) ?? false))
      .map((one: Seen): string => new URL(one.url).origin))],
  };
}
