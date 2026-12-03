/**
 * @jest-environment jsdom
 */
/**
 * @file The switch between a person's sessions through the porter: the
 * `stratus` and `chris` verbs, the question at the cloud door, and what the
 * page asks the porter.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { argusLine_run, argusLineRun_make, RELAYED_MANAGE_REFUSAL, relayedAnswer_make, type ArgusHost, type ArgusLineRun } from '../../src/console/argusLang.js';
import { session_switch } from '../../src/app/sessionSwitch.js';

/** A host that records each switch it is asked for. */
function host_make(asked: Array<{ to: string; spend: boolean }>): ArgusHost {
  return { session_switch: async (to: 'stratus' | 'chris', spend: boolean): Promise<string> => { asked.push({ to, spend }); return `to ${to}`; }, manage_is: (): boolean | null => null } as unknown as ArgusHost;
}

/** The sheet standing, if one is. */
const sheet = (): HTMLElement | null => document.querySelector('.cloud-ask');

/** Presses the sheet's pill by label. */
function pill_press(label: string): void {
  const button: HTMLButtonElement | undefined = [...document.querySelectorAll<HTMLButtonElement>('.cloud-ask button')].find((one: HTMLButtonElement): boolean => one.textContent === label);
  if (button === undefined) throw new Error(`no ${label} pill`);
  button.click();
}

describe('the stratus and chris verbs', () => {
  it('enters the cloud session as READ unless manage is said; chris goes back', async () => {
    const asked: Array<{ to: string; spend: boolean }> = [];
    expect(await argusLine_run(host_make(asked), 'stratus oci')).toBe('to stratus');
    expect(await argusLine_run(host_make(asked), 'stratus oci read')).toBe('to stratus');
    expect(await argusLine_run(host_make(asked), 'stratus oci manage')).toBe('to stratus');
    expect(await argusLine_run(host_make(asked), 'chris')).toBe('to chris');
    expect(asked).toEqual([{ to: 'stratus', spend: false }, { to: 'stratus', spend: false }, { to: 'stratus', spend: true }, { to: 'chris', spend: false }]);
    expect(sheet()).toBeNull();
  });

  it('in the cloud session, says the mode; manage asks the password once and raises it', async () => {
    const raised: string[] = [];
    let granted: boolean = false;
    const host = (mode: boolean | null): ArgusHost => ({ ...host_make([]), manage_is: (): boolean | null => mode, elevate_ask: async (line: string): Promise<boolean> => { raised.push(line); return granted; } } as unknown as ArgusHost);
    expect(await argusLine_run(host(false), 'stratus oci')).toBe('stratus oci: this is your cloud session, MODE READ (stratus oci manage asks your password once)');
    expect(await argusLine_run(host(false), 'stratus oci manage')).toBe('stratus oci manage: not raised; MODE READ');
    granted = true;
    expect(await argusLine_run(host(false), 'stratus oci manage')).toBe('stratus oci: MODE MANAGE');
    expect(raised).toEqual(['stratus oci manage', 'stratus oci manage']);
    expect(await argusLine_run(host(true), 'stratus oci manage')).toBe('stratus oci: MODE MANAGE already');
    expect(await argusLine_run(host(true), 'stratus oci')).toBe('stratus oci: this is your cloud session, MODE MANAGE');
  });

  it('a manage relayed from a shell elsewhere never opens the door on this page: refused with a note, nothing asked, nothing switched', async () => {
    const raised: string[] = [];
    const asked: Array<{ to: string; spend: boolean }> = [];
    const host = (mode: boolean | null): ArgusHost => ({ ...host_make(asked), manage_is: (): boolean | null => mode, elevate_ask: async (line: string): Promise<boolean> => { raised.push(line); return true; } } as unknown as ArgusHost);
    expect(await argusLine_run(host(false), 'stratus oci manage', undefined, argusLineRun_make('relayed'))).toBe(RELAYED_MANAGE_REFUSAL);
    expect(await argusLine_run(host(null), 'stratus oci manage', undefined, argusLineRun_make('relayed'))).toBe(RELAYED_MANAGE_REFUSAL);
    expect(raised).toEqual([]);
    expect(asked).toEqual([]);
    // What only reads, or a session already MANAGE, answers as before; typed here, the door opens.
    expect(await argusLine_run(host(false), 'stratus oci', undefined, argusLineRun_make('relayed'))).toContain('MODE READ');
    expect(await argusLine_run(host(true), 'stratus oci manage', undefined, argusLineRun_make('relayed'))).toBe('stratus oci: MODE MANAGE already');
    expect(await argusLine_run(host(false), 'stratus oci manage')).toBe('stratus oci: MODE MANAGE');
    expect(raised).toEqual(['stratus oci manage']);
  });

  it('a relayed MANAGE refusal goes back to the shell that typed it as a failure; any other answer as an answer', async () => {
    const host = { ...host_make([]), manage_is: (): boolean | null => false, elevate_ask: async (): Promise<boolean> => true, viewModes_hold: (): void => undefined } as unknown as ArgusHost;
    const refused: ArgusLineRun = argusLineRun_make('relayed');
    const said: string = (await argusLine_run(host, 'stratus oci manage', undefined, refused)) ?? '';
    expect(relayedAnswer_make(said, refused)).toEqual({ rendered: RELAYED_MANAGE_REFUSAL, status: 'error' });
    // The status is the operation's, never the words: text equal to the refusal sentence, said by an operation that did not fail, stays an answer.
    expect(relayedAnswer_make(RELAYED_MANAGE_REFUSAL, argusLineRun_make('relayed'))).toEqual({ rendered: RELAYED_MANAGE_REFUSAL, status: 'ok' });
  });

  it('a desktop loaded by a relayed line replays relayed: its manage never opens the door here; loaded here, it does', async () => {
    const raised: string[] = [];
    const host = { ...host_make([]), manage_is: (): boolean | null => false, elevate_ask: async (line: string): Promise<boolean> => { raised.push(line); return true; }, viewModes_hold: (): void => undefined } as unknown as ArgusHost;
    window.localStorage.setItem('argus.desktop.raiser', 'stratus oci manage\n');
    try {
      // The refused line stops the replay there, and the load fails by its run's status.
      window.localStorage.setItem('argus.desktop.raiser', 'stratus oci manage\nstratus oci read\n');
      const load: ArgusLineRun = argusLineRun_make('relayed');
      const said: string = (await argusLine_run(host, 'desktop load raiser', undefined, load)) ?? '';
      expect(said).toContain(RELAYED_MANAGE_REFUSAL);
      expect(said).toContain(`stopped here: ${RELAYED_MANAGE_REFUSAL}`);
      expect(said).not.toContain('stratus oci read  →');
      expect(relayedAnswer_make(said, load).status).toBe('error');
      expect(raised).toEqual([]);
      // A desktop shown whose saved text is the refusal sentence is an answer, not a failure.
      window.localStorage.setItem('argus.desktop.sentence', `${RELAYED_MANAGE_REFUSAL}\n`);
      const shown: ArgusLineRun = argusLineRun_make('relayed');
      const text: string = (await argusLine_run(host, 'desktop show sentence', undefined, shown)) ?? '';
      expect(text).toContain(RELAYED_MANAGE_REFUSAL);
      expect(relayedAnswer_make(text, shown).status).toBe('ok');
      window.localStorage.removeItem('argus.desktop.sentence');
      window.localStorage.setItem('argus.desktop.raiser', 'stratus oci manage\n');
      expect(await argusLine_run(host, 'desktop load raiser')).toContain('stratus oci: MODE MANAGE');
      expect(raised).toEqual(['stratus oci manage']);
    } finally {
      window.localStorage.removeItem('argus.desktop.raiser');
    }
  });

  it('a colleague\'s view refused inside a relayed desktop fails the replay: the next line never runs, the wire answer is an error', async () => {
    const entered: string[] = [];
    const host = {
      ...host_make([]),
      manage_is: (): boolean | null => false,
      viewModes_hold: (): void => undefined,
      identity_get: (): string => 'alice@cube',
      session_run: async (): Promise<{ ok: boolean; text: string }> => ({ ok: true, text: 'stratus oci manage\n' }),
      launcher_enter: (): void => { entered.push('launcher'); },
    } as unknown as ArgusHost;
    window.localStorage.setItem('argus.desktop.visit', 'desktop load /home/bob/v.desk\nlauncher\n');
    try {
      const load: ArgusLineRun = argusLineRun_make('relayed');
      const answered: Promise<string | null> = argusLine_run(host, 'desktop load visit', undefined, load);
      for (let i: number = 0; i < 10; i++) await Promise.resolve();
      ([...document.querySelectorAll<HTMLButtonElement>('.view-ask button')].find((one: HTMLButtonElement): boolean => one.textContent === 'NOT NOW') as HTMLButtonElement).click();
      const said: string = (await answered) ?? '';
      expect(said).toContain('was refused');
      expect(entered).toEqual([]);
      expect(relayedAnswer_make(said, load).status).toBe('error');
    } finally {
      window.localStorage.removeItem('argus.desktop.visit');
    }
  });

  it('a MANAGE door cancelled in a desktop replayed here stops the replay before its next line', async () => {
    const entered: string[] = [];
    const host = {
      ...host_make([]),
      manage_is: (): boolean | null => false,
      elevate_ask: async (): Promise<boolean> => false,
      viewModes_hold: (): void => undefined,
      launcher_enter: (): void => { entered.push('launcher'); },
    } as unknown as ArgusHost;
    window.localStorage.setItem('argus.desktop.door', 'stratus oci manage\nlauncher\n');
    try {
      const load: ArgusLineRun = argusLineRun_make('here');
      const said: string = (await argusLine_run(host, 'desktop load door', undefined, load)) ?? '';
      expect(said).toContain('stopped here: stratus oci manage: not raised');
      expect(entered).toEqual([]);
      expect(load.failed).toBe(true);
    } finally {
      window.localStorage.removeItem('argus.desktop.door');
    }
  });

  it('refuses another cloud, an unknown word, two words, and words after chris, by name', async () => {
    const asked: Array<{ to: string; spend: boolean }> = [];
    expect(await argusLine_run(host_make(asked), 'stratus aws')).toBe('stratus: aws: the only cloud is oci');
    expect(await argusLine_run(host_make(asked), 'stratus oci --spend')).toContain('--spend: unknown word');
    expect(await argusLine_run(host_make(asked), 'stratus oci read manage')).toContain('one word');
    expect(await argusLine_run(host_make(asked), 'chris now')).toContain('takes no words');
    expect(asked).toEqual([]);
    expect(sheet()).toBeNull();
  });
});

describe('session_switch', () => {
  beforeEach(() => { window.history.replaceState({}, '', '/s/abcdef0123456789/?door'); });

  it('refuses a page that did not come through a porter', async () => {
    window.history.replaceState({}, '', '/');
    expect(await session_switch('stratus', false)).toContain('did not come through a porter');
  });

  it('says what the porter refused, and asks it for the person\'s cloud session', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    globalThis.fetch = jest.fn(async (url: unknown, init?: RequestInit): Promise<Response> => {
      calls.push({ url: String(url), body: String(init?.body) });
      return { json: async () => ({ error: 'no OCI credentials are filed for rudolph' }) } as Response;
    }) as unknown as typeof fetch;
    expect(await session_switch('stratus', true)).toBe('stratus: no OCI credentials are filed for rudolph');
    expect(calls).toEqual([{ url: '/switch', body: JSON.stringify({ to: 'stratus', cloud: 'oci', spend: true }) }]);
  });
});
