/**
 * @file What stratus shares with its surfaces about acting: the verbs that
 * act outside this host, what each question's yes does, and `id`'s model.
 */
import { describe, it, expect } from '@jest/globals';
import { posixIdentityModelSchema } from '../src/identity.js';
import { clustersModelSchema } from '../src/substrate.js';
import { STRATUS_ACTING_VERBS, STRATUS_PROMPT_PURPOSES, STRATUS_PROMPTS, stratusActingVerb_find, stratusLine_acts, promptEffect_get } from '../src/script.js';

describe('the forms that only read, and the words as the engine splits them', () => {
  it('a plan of a deploy and the standing of a script do not act; the same verbs otherwise do', () => {
    expect(stratusLine_acts('chris deploy store --plan')).toBe(false);
    expect(stratusLine_acts('chris deploy store --profile minimal --plan')).toBe(false);
    expect(stratusLine_acts('play ~/store.mise --status')).toBe(false);
    expect(stratusLine_acts("play ~/store.mise --status --text='vm new x'")).toBe(false);
    expect(stratusLine_acts('chris deploy store --profile minimal')).toBe(true);
    expect(stratusLine_acts('play ~/store.mise --dry-run')).toBe(false);
    expect(stratusLine_acts('play ~/store.mise')).toBe(true);
    // A plan of a plugin sync is refused in READ by the engine: it still acts here.
    expect(stratusLine_acts('chris plugin sync --on store --plan')).toBe(true);
  });

  it('reads quoted and spaced spellings as the engine does, and a line that does not split as nothing', () => {
    expect(stratusActingVerb_find('"vm" build store')).toBe('vm build');
    expect(stratusLine_acts("'vm'  build   store")).toBe(true);
    expect(stratusLine_acts('chris "user" add bob --email b@x.org')).toBe(true);
    expect(stratusLine_acts('"vm build" store')).toBe(false);
    expect(stratusLine_acts('vm build "store')).toBe(false);
    expect(stratusLine_acts('chris deploy store "--plan"')).toBe(false);
  });

  it('reads option values, `--` and compound lines as the engine binds them', () => {
    // A value option takes the next word, whatever it spells.
    expect(stratusLine_acts("chris deploy store --profile minimal --compute '--plan'")).toBe(true);
    expect(stratusLine_acts('chris deploy store --profile minimal --compute --plan')).toBe(true);
    expect(stratusLine_acts('chris deploy store --compute=--plan')).toBe(true);
    expect(stratusLine_acts('chris deploy store --compute=x --plan')).toBe(false);
    // `--` ends the options: what follows is an operand.
    expect(stratusLine_acts('play -- --status')).toBe(true);
    expect(stratusLine_acts('chris deploy store -- --plan')).toBe(true);
    // A compound line acts when any of its commands acts.
    expect(stratusLine_acts('play /scripts/store.mise --status && vm build store')).toBe(true);
    expect(stratusLine_acts('echo ok && vm build store')).toBe(true);
    expect(stratusLine_acts('vm status; vm teardown store --all')).toBe(true);
    expect(stratusLine_acts('vm status || vm teardown store')).toBe(true);
    expect(stratusLine_acts('vm status | vm build store')).toBe(true);
    expect(stratusLine_acts('vm status; chris deploy store --plan')).toBe(false);
    expect(stratusActingVerb_find('vm build store; vm status')).toBe('vm build');
  });
});

describe('the acting verbs', () => {
  it('match a line whose leading words are a listed verb, whole; never a reading verb or a longer word', () => {
    for (const verb of STRATUS_ACTING_VERBS) expect([verb, stratusLine_acts(`  ${verb} store --on x `)]).toEqual([verb, true]);
    expect(stratusLine_acts('play ~/tenant.mise')).toBe(true);
    for (const line of ['vm status', 'vm builder', 'vm', 'net', 'chris user', 'chris plugin info x', 'cluster plan quay', 'player', '']) expect([line, stratusLine_acts(line)]).toEqual([line, false]);
  });
});

describe('what a question\'s yes does', () => {
  it('is named for every purpose, and for nothing else', () => {
    expect(Object.keys(STRATUS_PROMPTS).sort()).toEqual(Object.values(STRATUS_PROMPT_PURPOSES).sort());
    expect(promptEffect_get('stratus.vm.build')).toEqual({ effect: 'bills' });
    expect(promptEffect_get('stratus.vm.teardown')).toEqual({ effect: 'destroys', typed: 'vm' });
    expect(promptEffect_get('fs.rm')).toEqual({ effect: 'destroys' });
    expect(promptEffect_get('stratus.vm.build.host')).toEqual({ effect: 'acts' });
    expect(promptEffect_get('constructor')).toBeNull();
    expect(promptEffect_get('stratus.nothing')).toBeNull();
    expect(promptEffect_get(null)).toBeNull();
  });
});

describe('id\'s model', () => {
  it('reads the memberships apart from the projected group, and refuses a model without them', () => {
    const model = { uid: 42, user: 'me', gid: 42, group: 'me', groups: [{ gid: 42, group: 'me' }, { gid: 3, group: 'lab' }], memberships: [{ gid: 3, group: 'lab' }] };
    expect(posixIdentityModelSchema.parse(model).memberships).toEqual([{ gid: 3, group: 'lab' }]);
    expect(posixIdentityModelSchema.safeParse({ ...model, memberships: undefined }).success).toBe(false);
  });
});

describe('cluster status from an older daemon', () => {
  it('keeps a cluster whose origin this surface does not know, its origin read as absent', () => {
    const cluster = (name: string, origin: string): Record<string, unknown> => ({ name, path: `/net/oci/t/clusters/${name}`, cluster: null, lastDone: null, steps: [], resources: null, origin });
    const parsed = clustersModelSchema.safeParse({ clusters: [cluster('old', 'checkout'), cluster('new', 'built')] });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.clusters.map((entry) => [entry.name, entry.origin])).toEqual([['old', undefined], ['new', 'built']]);
  });
});
