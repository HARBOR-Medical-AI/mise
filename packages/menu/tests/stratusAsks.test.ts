/**
 * @file What stratus shares with its surfaces about acting: the verbs that
 * act outside this host, what each question's yes does, and `id`'s model.
 */
import { describe, it, expect } from '@jest/globals';
import { posixIdentityModelSchema } from '../src/identity.js';
import { STRATUS_ACTING_VERBS, STRATUS_PROMPT_PURPOSES, STRATUS_PROMPTS, stratusLine_acts, stratusPrompt_get } from '../src/script.js';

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
    expect(stratusPrompt_get('stratus.vm.build')).toEqual({ effect: 'bills' });
    expect(stratusPrompt_get('stratus.vm.teardown')).toEqual({ effect: 'destroys', typed: 'vm' });
    expect(stratusPrompt_get('constructor')).toBeNull();
    expect(stratusPrompt_get('stratus.nothing')).toBeNull();
    expect(stratusPrompt_get(null)).toBeNull();
  });
});

describe('id\'s model', () => {
  it('reads the memberships apart from the projected group, and refuses a model without them', () => {
    const model = { uid: 42, user: 'me', gid: 42, group: 'me', groups: [{ gid: 42, group: 'me' }, { gid: 3, group: 'lab' }], memberships: [{ gid: 3, group: 'lab' }] };
    expect(posixIdentityModelSchema.parse(model).memberships).toEqual([{ gid: 3, group: 'lab' }]);
    expect(posixIdentityModelSchema.safeParse({ ...model, memberships: undefined }).success).toBe(false);
  });
});
