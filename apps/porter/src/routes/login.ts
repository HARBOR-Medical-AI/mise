/**
 * @file `POST /login`: the door's one way in, by password, by door token, or to authorise a device code.
 *
 * The password goes to CUBE once and comes back a token; the token starts (or joins) that identity's session; the
 * browser is given a signed cookie naming the session. A session already up is entered at once; one that has to
 * boot is watched from the greet, which the door answers with immediately — a browser is never held for a boot. A
 * JSON caller gets the mount and the state (`attached` or `starting`) instead of a redirect. Every login checks the
 * password even when the session is up: a berth proves the daemon, not the human.
 *
 * Door tokens (`chell auth`): the route also takes `Authorization: Bearer <token>`, a token the door minted for a
 * human login earlier, and lets its identity in the same way (a session not up boots on the login it saved); a JSON
 * password login carrying `tokenName` is given a fresh token in its answer; a form login carrying a device `code`
 * authorises the chell that asked for it.
 *
 * Failed password logins are counted by address and by name (LOGIN_FAILURES_PER_ADDRESS, LOGIN_FAILURES_PER_NAME
 * a minute); past either, a login is answered 429 with `Retry-After` and CUBE is not asked.
 *
 * Key components:
 * - loginRoute_register: registers `POST /login`, with the failure counts it owns.
 * - LOGIN_FAILURES_PER_ADDRESS, LOGIN_FAILURES_PER_NAME: failed password logins allowed a minute.
 *
 * Typical usage:
 * ```ts
 * loginRoute_register(app, door);
 * ```
 *
 * Dependencies: CUBE's `auth-token/` (cube/auth.ts) for a password; the door's token store, device codes, grants
 * and registry (through the context); the session host, which finds, boots and restarts berths.
 *
 * @module
 */

import { identity_normalise } from '@fnndsc/calypso/berth';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { cubeToken_mint, type TokenMint } from '../cube/auth.js';
import type { DoorGrant } from '../grants.js';
import { authorisedPage_render, loginPage_render } from '../greeter.js';
import type { Berth, SessionHost } from '../host/sessionHost.js';
import { AttemptLimit, type Admission, type Attempt } from '../limit.js';
import { token_looksLike, type DeviceClaim, type DeviceGrant, type DoorToken, type MintedToken, type RenewalOutcome, type TokenCheck } from '../tokens.js';
import { berth_behind, berthJoblets_read, type BerthJoblet } from '../versions.js';
import type { DoorContext } from './context.js';
import { bearer_extract, request_wantsJson } from './doorRequest.js';

/** Failed password logins one address may make in a minute. */
export const LOGIN_FAILURES_PER_ADDRESS: number = 10;

/** Failed password logins that may be made against one name in a minute, from anywhere. */
export const LOGIN_FAILURES_PER_NAME: number = 5;

/** How often a login looks again for its session when the session keeps being ended under it, before it is told to try again. */
const LOGIN_ROUNDS: number = 5;

/** What a password login sends. */
const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
  /** A JSON caller asking for a door token with this name, beside its session. */
  tokenName: z.string().min(1).max(80).optional(),
  /** A device code the login authorises, carried by the page variant. */
  code: z.string().min(1).max(20).optional(),
});

/** How a password becomes a CUBE token. */
type PasswordMint = (cubeUrl: string, username: string, password: string) => Promise<TokenMint>;

/** What a login asks for beside its session. */
interface LoginWanted {
  /** The name of a door token to mint beside the session. */
  tokenName?: string;
  /** A device code the login authorises. */
  code?: string;
}

/** The request a login answers, and how it wants answering. */
interface LoginAsk {
  /** The request. */
  readonly request: FastifyRequest;
  /** Its answer. */
  readonly reply: FastifyReply;
  /** Whether it would rather be answered in JSON than sent somewhere. */
  readonly wantsJson: boolean;
  /** Whether it is the form that carried a device code, which a refusal goes back to. */
  readonly fromDevice: boolean;
}

/** A login let in: who it is, and what it asked for. */
interface LoginAdmitted {
  /** Always true. */
  readonly admitted: true;
  /** The CUBE user. */
  readonly username: string;
  /** The CUBE token a password login was given; null on a door-token login. */
  readonly cubeToken: string | null;
  /** The door token a token login came with; null on a password login. */
  readonly byToken: DoorToken | null;
  /** What it asked for beside its session. */
  readonly wanted: LoginWanted;
}

/** A login turned away: the answer already made. */
interface LoginAnswered {
  /** Always false. */
  readonly admitted: false;
  /** What the route answers with. */
  readonly answer: unknown;
}

/** Goes on with a login once it is admitted; called in the same turn as the check that admitted it. */
type LoginProceed = (who: LoginAdmitted) => Promise<unknown>;

/** The two counts of failed password logins. */
interface LoginCounts {
  /** Failures by the address they come from. */
  readonly byAddress: AttemptLimit;
  /** Failures by the name tried, since behind a proxy the address is the proxy's word. */
  readonly byName: AttemptLimit;
}

/** One password try, taken up in both counts. */
interface LoginTry {
  /** The try as the address count holds it. */
  readonly byAddress: Attempt;
  /** The try as the name count holds it. */
  readonly byName: Attempt;
}

/** A door token a password login was given beside its session. */
interface GrantedToken {
  /** The token. */
  token: string;
  /** Its name. */
  name: string;
  /** When it dies. */
  expires: string;
}

/** What a login's JSON answer says of the session. */
interface LoginBody {
  /** The session key. */
  key: string;
  /** Where the session is mounted. */
  mount: string;
  /** Whether the session was up (`attached`) or is booting (`starting`). */
  state: 'attached' | 'starting';
}

/** What a berth found up comes to: `moved` (look again), `restart` (begun), or `stay` (attach to it). */
type StaleVerdict = 'moved' | 'restart' | 'stay';

/** How one round of looking for the session ended: with the answer, or to be looked at again. */
interface LoginRoundEnd {
  /** Whether the login was answered. */
  readonly ended: boolean;
  /** The answer, when it was. */
  readonly answer: unknown;
}

/** A round thrown away because the session was ended under it. */
const ROUND_AGAIN: LoginRoundEnd = { ended: false, answer: undefined };

/**
 * Reads how a login wants answering.
 *
 * @param request - The request.
 * @param reply - Its answer.
 * @returns The login's ask.
 */
function loginAsk_read(request: FastifyRequest, reply: FastifyReply): LoginAsk {
  const wantsJson: boolean = request_wantsJson(request);
  // A form that carried a device code goes back to the page with the code
  // field, so a mistyped password or code is tried again where it was typed.
  const fromDevice: boolean = typeof (request.body as { code?: unknown } | undefined)?.code === 'string';
  return { request, reply, wantsJson, fromDevice };
}

/**
 * Answers a refusal: JSON with the status, or back to the page the login came from with the reason.
 *
 * @param ask - The login's ask.
 * @param status - The status a JSON caller is given.
 * @param reason - What is said.
 * @returns The answer sent.
 */
async function login_refuse(ask: LoginAsk, status: number, reason: string): Promise<unknown> {
  return ask.wantsJson ? ask.reply.code(status).send({ error: reason }) : ask.reply.redirect(`/${ask.fromDevice ? 'device' : 'login'}?reason=${encodeURIComponent(reason)}`, 303);
}

/**
 * Admits a login by door token: one change of the store, read afresh. Who came in goes on at once, in the
 * same turn as the store's answer, so the login's first look at a boot under way follows the check directly.
 *
 * @param door - The door's context.
 * @param ask - The login's ask.
 * @param bearer - The token presented.
 * @param proceed - Goes on with the login admitted.
 * @returns The login's answer, or the refusal.
 */
async function loginBearer_admit(door: DoorContext, ask: LoginAsk, bearer: string, proceed: LoginProceed): Promise<unknown> {
  const { config, options } = door;
  if (!token_looksLike(bearer)) return login_refuse(ask, 401, 'that is not a door token');
  // One change of the store, read afresh: found by its hash, alive, for the identity this door serves, its use noted.
  const checked: TokenCheck = await door.tokens.login_authorize(bearer, (user: string): string => identity_normalise(user, config.cubeUrl));
  if (!checked.ok) {
    if (checked.why === 'expired') {
      options.log?.(`refused ${checked.record.user}'s door token "${checked.record.name}": it expired on ${checked.record.expires.slice(0, 10)}`);
      return login_refuse(ask, 401, `the door token "${checked.record.name}" expired on ${checked.record.expires.slice(0, 10)}; run chell auth login`);
    }
    if (checked.why === 'foreign') {
      options.log?.(`refused ${checked.record.user}'s door token "${checked.record.name}": it was minted for ${checked.record.identity}, not this door's CUBE`);
      return login_refuse(ask, 401, `the door token "${checked.record.name}" was minted for another CUBE than this door's (${config.cubeUrl}); run chell auth login`);
    }
    options.log?.('refused a door token nobody holds (revoked, or never minted here)');
    return login_refuse(ask, 401, 'the door does not know that token (revoked, or minted elsewhere); run chell auth login');
  }
  return proceed({ admitted: true, username: checked.record.user, cubeToken: null, byToken: checked.record, wanted: {} });
}

/**
 * Answers a login the failure counts hold back: 429 and the wait, in JSON or on the login page.
 *
 * @param door - The door's context.
 * @param ask - The login's ask.
 * @param wait - Seconds to wait.
 * @param words - What is said.
 * @returns The answer sent.
 */
function loginBusy_answer(door: DoorContext, ask: LoginAsk, wait: number, words: string): unknown {
  const { reply } = ask;
  void reply.code(429).header('retry-after', String(wait));
  if (ask.wantsJson) return reply.send({ error: words });
  // A form is answered with its own page and the reason on it: the status and the wait are the answer's, not a redirect's.
  return reply.type('text/html; charset=utf-8').send(loginPage_render(door.config.cubeUrl, words, ask.fromDevice ? 'ask' : null));
}

/**
 * Takes up a password try in both failure counts, before CUBE is asked.
 *
 * @param door - The door's context.
 * @param counts - The failure counts.
 * @param ask - The login's ask.
 * @param username - The name tried.
 * @returns The try, or the 429 answer when either count holds the login back.
 */
function loginTry_take(door: DoorContext, counts: LoginCounts, ask: LoginAsk, username: string): LoginTry | LoginAnswered {
  const { request } = ask;
  // A try is taken up before CUBE is asked, so a burst cannot all reach it, and given back when the
  // password was right: only failures are counted against an address and against a name.
  const name: string = username.toLowerCase();
  const held: number = Math.max(counts.byAddress.wait_read(request.ip), counts.byName.wait_read(name));
  if (held > 0) {
    door.options.log?.(`refused a login as ${username}: too many failed tries (${String(held)} s to wait)`);
    return { admitted: false, answer: loginBusy_answer(door, ask, held, `too many failed logins; try again in ${String(held)} s`) };
  }
  // Both counts take this try, or neither does: a count with no room for a new address or name turns the
  // login away, and the one that had taken it gives it back.
  const addressAsk: Admission = counts.byAddress.try_begin(request.ip);
  const nameAsk: Admission | null = addressAsk.ok ? counts.byName.try_begin(name) : null;
  if (!addressAsk.ok || nameAsk === null || !nameAsk.ok) {
    if (addressAsk.ok) counts.byAddress.try_forgive(addressAsk.attempt);
    // The wait is the one the refusing count gave when it refused: it is not asked again.
    const wait: number = !addressAsk.ok ? addressAsk.wait : nameAsk !== null && !nameAsk.ok ? nameAsk.wait : 1;
    door.options.log?.(`refused a login as ${username}: the door is counting as many failed logins as it can hold (${String(wait)} s to wait)`);
    return { admitted: false, answer: loginBusy_answer(door, ask, wait, `the door is under too many failed logins to take another; try again in ${String(wait)} s`) };
  }
  return { byAddress: addressAsk.attempt, byName: nameAsk.attempt };
}

/**
 * Tells both counts how a try ended: only a password CUBE refused is a failure.
 *
 * @param counts - The failure counts.
 * @param taken - The try.
 * @param failed - Whether CUBE refused the password.
 */
function loginTry_tell(counts: LoginCounts, taken: LoginTry, failed: boolean): void {
  if (failed) { counts.byAddress.try_fail(taken.byAddress); counts.byName.try_fail(taken.byName); } else { counts.byAddress.try_forgive(taken.byAddress); counts.byName.try_forgive(taken.byName); }
}

/**
 * Admits a login by password: from the door's own page only, counted, and checked by CUBE. Who came in goes
 * on at once, in the same turn as CUBE's answer, as a login by token does.
 *
 * @param door - The door's context.
 * @param counts - The failure counts.
 * @param ask - The login's ask.
 * @param passwordMint - How a password becomes a CUBE token.
 * @param proceed - Goes on with the login admitted.
 * @returns The login's answer, or the refusal.
 */
async function loginPassword_admit(door: DoorContext, counts: LoginCounts, ask: LoginAsk, passwordMint: PasswordMint, proceed: LoginProceed): Promise<unknown> {
  const { request, reply } = ask;
  // A password is taken only from the door's own page. Asked here, in the route the router matched and
  // on the branch that reads a password, so no spelling of the address goes round it.
  if (await door.elsewhere_refuse(request, reply)) return reply;
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) {
    return login_refuse(ask, 400, 'a username and a password are required');
  }
  const username: string = parsed.data.username;
  const wanted: LoginWanted = { ...(parsed.data.tokenName === undefined ? {} : { tokenName: parsed.data.tokenName }), ...(parsed.data.code === undefined ? {} : { code: parsed.data.code }) };
  const taken: LoginTry | LoginAnswered = loginTry_take(door, counts, ask, username);
  if ('admitted' in taken) return taken.answer;
  const minted: TokenMint = await passwordMint(door.config.cubeUrl, username, parsed.data.password).catch((error: unknown): never => {
    loginTry_tell(counts, taken, false);
    throw error;
  });
  if (minted.token === null) {
    // CUBE down, unreachable or answering nonsense gave no verdict on the password: nobody is held for it.
    loginTry_tell(counts, taken, minted.why === 'rejected');
    return login_refuse(ask, 401, minted.reason);
  }
  loginTry_tell(counts, taken, false);
  return proceed({ admitted: true, username, cubeToken: minted.token, byToken: null, wanted });
}

/**
 * Whether a boot of this session is under way now, read from its record and let go of at once.
 *
 * @param host - The session host.
 * @param identity - The session.
 * @returns True while a boot is under way.
 */
function boot_isUnderWay(host: SessionHost, identity: string): boolean {
  const followed = host.boot_follow(identity, { line: (): void => undefined, done: (): void => undefined });
  followed?.release();
  return followed?.report.state === 'booting';
}

/**
 * Starts the session of a device login's human when none is up or booting.
 *
 * A token boots a session on the login the session saved. A human who
 * never came through before has none, so this login, which holds a
 * fresh CUBE token, starts the session now; chell's first call then
 * finds it up or booting (found live: a first-ever device login left
 * `chell -c` failing with "no token is saved for this identity").
 *
 * @param door - The door's context.
 * @param who - The login.
 * @param identity - The session.
 * @returns When the session was looked for (and begun, if it was).
 */
async function deviceSession_start(door: DoorContext, who: LoginAdmitted, identity: string): Promise<void> {
  const cubeToken: string | null = who.cubeToken;
  if (cubeToken !== null && (await door.host.find(identity)) === null) {
    if (!boot_isUnderWay(door.host, identity)) {
      door.registry.pending_note(identity, who.username);
      door.host.spawn_begin(identity, who.username, door.config.cubeUrl, cubeToken);
      door.options.log?.(`starting a session for ${who.username} beside the device login`);
    }
  }
}

/**
 * Authorises a device code: the human came to authorise a chell, not to open a session here. The token is
 * minted, handed to the waiting poll, and the browser is told it can go.
 *
 * @param door - The door's context.
 * @param ask - The login's ask.
 * @param who - The login.
 * @param identity - Its identity.
 * @param code - The device code.
 * @returns The answer: the authorised page, its JSON, or a refusal.
 * @throws {Error} Whatever minting the token threw, once the code's claim is released.
 */
async function loginDevice_authorise(door: DoorContext, ask: LoginAsk, who: LoginAdmitted, identity: string, code: string): Promise<unknown> {
  const { codes, tokens, options } = door;
  // Claimed before anything is awaited: a second submission of the same code is refused while this one mints.
  const claimed: DeviceClaim | null = codes.code_claim(code);
  if (claimed === null) return login_refuse(ask, 410, `the code ${code} is not waiting (ten minutes, once); run chell auth login again`);
  const forHost: string = claimed.host;
  const name: string = `${who.username}@${forHost}`;
  let made: MintedToken;
  try {
    // A renewal: the token this person already holds for that host stands until the new one is delivered.
    made = await tokens.mint(identity, who.username, name, true);
  } catch (error: unknown) {
    codes.claim_release(code, claimed.claim);
    throw error;
  }
  const grant: DeviceGrant = { token: made.token, user: who.username, name, expires: made.record.expires };
  // Approved: the grant waits for chell's poll, and the token already held stands until that poll takes it.
  // The code died while the token was minted: the new one goes alone.
  if (!codes.authorise(code, claimed.claim, grant, made)) {
    // A drop that fails here joins the sweep's: the undelivered token is tried again at the next tick, never forgotten.
    await tokens.renewal_settle(made, false).catch((error: unknown): void => {
      door.drops.held_push(made);
      options.log?.(`a device login's undelivered token could not be dropped yet: ${error instanceof Error ? error.message : String(error)}; it is tried again`);
    });
    return login_refuse(ask, 410, `the code ${code} ran out while the door minted its token; run chell auth login again`);
  }
  options.log?.(`minted a door token "${name}" for ${who.username} by device code (dies ${made.record.expires.slice(0, 10)})`);
  await deviceSession_start(door, who, identity);
  if (ask.wantsJson) return { authorised: true, name, expires: made.record.expires };
  void ask.reply.type('text/html; charset=utf-8');
  return authorisedPage_render(door.config.cubeUrl, forHost, name, made.record.expires);
}

/**
 * What a login hands out, committed at its success and nowhere else: the grant made and its cookie set, and a
 * named token settled (it retires the older of its name). Any other way out undoes the token.
 *
 * A named token is minted beside any token of that name, which stands until this login succeeds (the new one then
 * retires it) or fails (the new one goes alone): a login that fails never costs a standing token.
 */
class LoginCommit {
  /** The session key. */
  readonly key: string;
  /** The session's identity. */
  readonly identity: string;
  /** Who came in, and what they asked for. */
  readonly who: LoginAdmitted;
  /** The request being answered. */
  readonly ask: LoginAsk;
  /** The door's context. */
  private readonly door: DoorContext;
  /** The named token minted for this login, or null. */
  private renewal: MintedToken | null = null;
  /** The named token as the answer carries it, or null. */
  private granted: GrantedToken | null = null;
  /** Whether the named token was settled, kept or undone. */
  private settled: boolean = false;

  /**
   * Commits nothing yet.
   *
   * @param door - The door's context.
   * @param ask - The login's ask.
   * @param who - The login.
   * @param identity - Its identity.
   */
  constructor(door: DoorContext, ask: LoginAsk, who: LoginAdmitted, identity: string) {
    this.door = door;
    this.ask = ask;
    this.who = who;
    this.identity = identity;
    this.key = door.registry.key_derive(identity);
  }

  /**
   * Mints the named token a password login asked for beside its session, when it asked for one.
   *
   * @returns When it is minted.
   */
  async renewal_mint(): Promise<void> {
    const tokenName: string | undefined = this.who.wanted.tokenName;
    if (tokenName === undefined) return;
    const renewal: MintedToken = await this.door.tokens.mint(this.identity, this.who.username, tokenName, true);
    this.renewal = renewal;
    this.granted = { token: renewal.token, name: tokenName, expires: renewal.record.expires };
    this.door.options.log?.(`minted a door token "${tokenName}" for ${this.who.username} (dies ${renewal.record.expires.slice(0, 10)})`);
  }

  /**
   * The JSON answer: it carries the grant a password login asked for, or, on a token login, whose token it was:
   * a pasted token becomes a whole door file.
   *
   * @param body - What the answer says of the session.
   * @returns The answer.
   */
  body_build(body: LoginBody): unknown {
    if (this.granted !== null) return { ...body, token: this.granted };
    const byToken: DoorToken | null = this.who.byToken;
    if (byToken !== null) return { ...body, user: byToken.user, tokenName: byToken.name, expires: byToken.expires };
    return body;
  }

  /**
   * Undoes the named token before a failure is answered, so whoever reads the answer finds the store as it was.
   *
   * @returns When it is undone (or kept for the sweep's retry).
   */
  async renewal_undo(): Promise<void> {
    if (this.settled || this.renewal === null) return;
    this.settled = true;
    const dropping: MintedToken = this.renewal;
    await this.door.tokens.renewal_settle(dropping, false).catch((error: unknown): void => {
      // Kept for the sweep's retry: a token nobody received never stands forgotten.
      this.door.drops.held_push(dropping);
      this.door.options.log?.(`a failed login's token could not be dropped yet: ${error instanceof Error ? error.message : String(error)}; it is tried again`);
    });
  }

  /**
   * Commits the login: the grant made, the named token settled, the cookie set, and the answer made.
   *
   * @param answerMake - Makes the answer once the login is committed.
   * @returns The answer, or the refusal when the grant or the token could not be kept.
   */
  async login_succeed(answerMake: () => unknown): Promise<unknown> {
    const { request, reply } = this.ask;
    const issued: DoorGrant | null = await this.door.grant_issue(this.key);
    if (issued === null) {
      await this.renewal_undo();
      return reply.code(503).send({ error: 'the door could not keep your login; try again' });
    }
    // The named token settles before any cookie is set; one that does not stand (superseded, expired, or a
    // settlement that threw) fails the login: the grant goes unpublished and is ended, and the token undone.
    const renewal: MintedToken | null = this.renewal;
    if (renewal !== null) {
      let outcome: RenewalOutcome | null = null;
      try {
        outcome = await this.door.tokens.renewal_settle(renewal, true);
      } catch (error: unknown) {
        this.door.options.log?.(`a login's named token could not be settled: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (outcome?.state !== 'current') {
        await this.door.grants.grant_end(issued.id).catch((): undefined => undefined);
        await this.renewal_undo();
        return reply.code(outcome === null ? 503 : 409).send({ error: outcome === null ? 'the door could not keep your token; try again' : `the token this login asked for was ${outcome.state} before it was kept; try again` });
      }
    }
    this.settled = true;
    this.door.grant_publish(request, reply, this.key, issued);
    return answerMake();
  }

  /**
   * Commits the login to a session booting: JSON says `starting`, a browser goes to the greet.
   *
   * @returns The answer.
   */
  starting_answer(): Promise<unknown> {
    const key: string = this.key;
    return this.login_succeed((): unknown => (this.ask.wantsJson ? this.body_build({ key, mount: `/s/${key}/`, state: 'starting' }) : this.ask.reply.redirect(`/greet/${key}`, 303)));
  }

  /**
   * Commits the login to a session up: JSON says `attached`, a browser goes to the mount.
   *
   * @returns The answer.
   */
  attached_answer(): Promise<unknown> {
    const key: string = this.key;
    return this.login_succeed((): unknown => (this.ask.wantsJson ? this.body_build({ key, mount: `/s/${key}/`, state: 'attached' }) : this.ask.reply.redirect(`/s/${key}/?door`, 303)));
  }
}

/**
 * Whether a berth found up runs code older than this porter ships: a login never lands on such a kernel. One
 * running joblets is kept on its older code (the RESTART pill, which lists them, asks, #1273); one without is
 * restarted, the old daemon waited out before the new one boots, so the mount never reaches a port about to close.
 *
 * @param door - The door's context.
 * @param commit - The login.
 * @param found - The berth found.
 * @param moved - Whether the session was ended under this round meanwhile.
 * @returns `moved` (look again), `restart` (begun), or `stay` (attach to it).
 */
async function staleBerth_decide(door: DoorContext, commit: LoginCommit, found: Berth, moved: () => boolean): Promise<StaleVerdict> {
  const { username } = commit.who;
  const behind: string[] = berth_behind(found, door.installed);
  const joblets: BerthJoblet[] = behind.length > 0 ? await berthJoblets_read(found) : [];
  if (moved()) return 'moved';
  if (joblets.length > 0) {
    door.options.log?.(`kept ${username}'s session on its older release (${behind.join(', ')}): ${String(joblets.length)} joblet${joblets.length === 1 ? '' : 's'} running`);
    return 'stay';
  }
  if (behind.length === 0) return 'stay';
  door.options.log?.(`restarting ${username}'s session for the new release (${behind.join(', ')})`);
  door.registry.pending_note(commit.identity, username);
  door.restart_run(commit.key, commit.identity, username, { kind: 'stale', behind });
  return 'restart';
}

/**
 * Joins the boot already under way.
 *
 * @param door - The door's context.
 * @param commit - The login.
 * @returns The `starting` answer.
 */
function loginBoot_join(door: DoorContext, commit: LoginCommit): Promise<unknown> {
  door.registry.pending_note(commit.identity, commit.who.username, true);
  door.options.log?.(`${commit.who.username} joins the boot already under way`);
  return commit.starting_answer();
}

/**
 * A new login's token reaches a berth already up: the launcher rewrites its token file.
 *
 * @param door - The door's context.
 * @param commit - The login.
 * @param found - The berth found, or null.
 * @returns The renewal under way, or undefined when there is none to make.
 */
function berthToken_renew(door: DoorContext, commit: LoginCommit, found: Berth | null): Promise<void> | undefined {
  const { host } = door;
  const { cubeToken, username } = commit.who;
  if (found === null || cubeToken === null || host.token_renew === undefined) return undefined;
  return host.token_renew(commit.identity, username, door.config.cubeUrl, cubeToken).catch((error: unknown): void => { door.options.log?.(`${username}'s new token did not reach the berth: ${error instanceof Error ? error.message : String(error)}`); });
}

/**
 * Lands the login: on the berth found up, or on a boot begun now.
 *
 * @param door - The door's context.
 * @param commit - The login.
 * @param found - The berth found, or null.
 * @returns The answer.
 */
function loginBerth_enter(door: DoorContext, commit: LoginCommit, found: Berth | null): Promise<unknown> {
  const { registry, host } = door;
  const { identity, key } = commit;
  const { username, cubeToken } = commit.who;
  if (found !== null) {
    registry.note(identity, username, found);
    door.options.log?.(`attached ${username} to the session up at ${found.url}`);
    return commit.attached_answer();
  }
  // The boot is watched, not waited for: the door answers now, and the
  // greet follows the rows until the berth answers. The berth reaches the
  // registry when the boot ends, so the mount refuses until then.
  registry.pending_note(identity, username);
  if (cubeToken === null) {
    // A door token carries no CUBE token: the session boots on the login
    // it saved when a human last came through, as a restart does; a
    // session that never saved one refuses, and says so on the boot.
    // On a host that runs sessions as processes this stops a daemon that is there: what a login
    // learnt of the berth before now is of a berth about to stop.
    door.restart_run(key, identity, username, { kind: 'saved-login' });
    door.options.log?.(`starting a session for ${username} on its saved login`);
  } else {
    host.spawn_begin(identity, username, door.config.cubeUrl, cubeToken);
    door.options.log?.(`starting a session for ${username}`);
  }
  return commit.starting_answer();
}

/**
 * One round of looking for the login's session.
 *
 * The generation is read before anything is awaited, the wait for an ending under way included: an
 * ending that begins while this login waits is then seen as one, and the round is thrown away.
 * A boot already under way is joined at once, before any wait and before the berth is looked for: its
 * record is what there is to know. A restart's stop is such a boot's first step, so a login does not
 * wait it out and then miss that it failed: it follows the record, where the failure is said.
 * Not when an end of the session has been asked for and waits its turn behind that restart: the boot
 * is of a berth that is to be stopped, and the login waits for the end and looks afresh.
 *
 * @param door - The door's context.
 * @param commit - The login.
 * @returns The answer, or a round to throw away.
 */
async function loginRound_try(door: DoorContext, commit: LoginCommit): Promise<LoginRoundEnd> {
  const { registry, host } = door;
  const { identity, key } = commit;
  if (boot_isUnderWay(host, identity) && !registry.end_pending(key)) return { ended: true, answer: await loginBoot_join(door, commit) };
  const began: number = registry.generation_get(key);
  const generation_moved = (): boolean => registry.generation_get(key) !== began;
  // An ending that is not a boot (a logout's, the sweep's) is waited for.
  await registry.eviction_wait(key);
  if (generation_moved()) return ROUND_AGAIN;
  const found: Berth | null = await host.find(identity);
  if (generation_moved()) return ROUND_AGAIN;
  // A boot already under way is joined, never restarted: two scripts
  // arriving together, or a browser and a script, would otherwise take
  // turns killing each other's boot and nobody would ever get in. It is
  // joined whether or not the berth it replaces still answers: while a
  // restart is booting, its record is followed, not the old berth.
  if (boot_isUnderWay(host, identity)) return { ended: true, answer: await loginBoot_join(door, commit) };
  // A login never lands on a kernel older than the door's: a session whose
  // daemon runs code this porter no longer ships is ended here and boots
  // afresh on the way in, its saved state kept.
  const stale: StaleVerdict = found === null ? 'stay' : await staleBerth_decide(door, commit, found, generation_moved);
  if (stale === 'moved') return ROUND_AGAIN;
  if (stale === 'restart') return { ended: true, answer: await commit.starting_answer() };
  // Asked again just before the renewal: an ending that ran during the stale-berth check renews nothing on the old berth.
  if (generation_moved()) return ROUND_AGAIN;
  const renewing: Promise<void> | undefined = berthToken_renew(door, commit, found);
  if (renewing !== undefined) await renewing;
  if (generation_moved()) return ROUND_AGAIN;
  return { ended: true, answer: await loginBerth_enter(door, commit, found) };
}

/**
 * Looks for the login's session until it lands, or tells the login to try again.
 *
 * What this login learns of the session's berth is good only while the session is not ended under it.
 * Each round reads the key's generation, which every ending raises and none lowers, before it looks,
 * and compares it again after every wait and before every act: if an ending has begun, or has come and
 * gone, the round is thrown away and the login looks again. So it never attaches to, renews a token
 * on, or restarts a berth that the sweep, a restart or a logout was stopping.
 *
 * @param door - The door's context.
 * @param commit - The login.
 * @returns The answer.
 */
async function loginRounds_run(door: DoorContext, commit: LoginCommit): Promise<unknown> {
  for (let round: number = 0; round < LOGIN_ROUNDS; round++) {
    const end: LoginRoundEnd = await loginRound_try(door, commit);
    if (end.ended) return end.answer;
  }
  // The session was ended under this login as often as it looked: something is ending it over and over.
  door.options.log?.(`${commit.who.username}'s session kept being ended while they logged in; they were asked to try again`);
  await commit.renewal_undo();
  return await commit.ask.reply.code(503).send({ error: 'the session was being ended while you logged in; try again' });
}

/**
 * Goes on with an admitted login: a device code's authorisation, or the session, with a named token minted
 * beside it when one was asked for. Nothing is awaited before the first look at a boot under way unless a
 * token is minted.
 *
 * @param door - The door's context.
 * @param ask - The login's ask.
 * @param who - Who came in.
 * @returns The login's answer.
 */
async function loginAdmitted_run(door: DoorContext, ask: LoginAsk, who: LoginAdmitted): Promise<unknown> {
  // A token's identity is the record's own, whole: never rebuilt from its username.
  const identity: string = who.byToken !== null ? who.byToken.identity : identity_normalise(who.username, door.config.cubeUrl);
  if (who.wanted.code !== undefined) return loginDevice_authorise(door, ask, who, identity, who.wanted.code);
  // A password login asking for a token beside its session.
  const commit: LoginCommit = new LoginCommit(door, ask, who, identity);
  if (who.wanted.tokenName !== undefined) await commit.renewal_mint();
  if (who.byToken !== null) door.options.log?.(`${who.username} came through by door token "${who.byToken.name}"`);
  try {
    return await loginRounds_run(door, commit);
  } finally {
    // A login that did not succeed (a throw from any step) leaves the standing token as it was; a throw is answered after this.
    await commit.renewal_undo();
  }
}

/**
 * Registers `POST /login`.
 *
 * @param app - The application.
 * @param door - The door's context.
 *
 * @example
 * ```ts
 * loginRoute_register(app, door);
 * ```
 */
export function loginRoute_register(app: FastifyInstance, door: DoorContext): void {
  const { options } = door;
  const password_mint: PasswordMint = options.mint ?? cubeToken_mint;
  // A password is checked by asking CUBE, which hashes it each time. Failed tries are counted two ways: by
  // the address they come from, and by the name tried, since behind a proxy the address is the proxy's word.
  const counts: LoginCounts = {
    byAddress: new AttemptLimit(LOGIN_FAILURES_PER_ADDRESS, 60_000, options.now, options.countCap),
    byName: new AttemptLimit(LOGIN_FAILURES_PER_NAME, 60_000, options.now, options.countCap),
  };

  app.post('/login', async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const ask: LoginAsk = loginAsk_read(request, reply);
    const login_proceed: LoginProceed = (who: LoginAdmitted): Promise<unknown> => loginAdmitted_run(door, ask, who);
    // A script's way in: a door token minted for a human login earlier.
    // Checked before any body, so a token never travels beside a password.
    const bearer: string | null = bearer_extract(request);
    return bearer !== null ? loginBearer_admit(door, ask, bearer, login_proceed) : loginPassword_admit(door, counts, ask, password_mint, login_proceed);
  });
}
