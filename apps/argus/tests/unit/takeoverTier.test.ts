/**
 * @file Which controls a READ session holds or asks for: exactly the engine's
 * acting verbs (`STRATUS_ACTING_VERBS`), so a verb the engine refuses in READ
 * is never drawn as standing, and a reading verb is never held.
 */
import { describe, it, expect } from '@jest/globals';
import { STRATUS_ACTING_VERBS } from '@fnndsc/menu';
import { readHold_derive } from '../../src/features/takeover/tier.js';

describe('a control that would act, in a READ session', () => {
  it('asks first for every acting verb, and is held where the session cannot be raised', () => {
    for (const verb of STRATUS_ACTING_VERBS) {
      expect([verb, readHold_derive(`${verb} store`, false, true)]).toEqual([verb, 'asks']);
      expect([verb, readHold_derive(`${verb} store`, false, false)]).toEqual([verb, 'held']);
    }
  });

  it('holds the verbs the engine refuses in READ that the old list missed: vm keep, chris plugin sync', () => {
    expect(readHold_derive('vm keep store', false, true)).toBe('asks');
    expect(readHold_derive('chris plugin sync --on store', false, true)).toBe('asks');
  });

  it('stands for the lines that only read, a verb that merely begins like one, and in MANAGE or with no door', () => {
    for (const line of ['vm status', 'vm cost store', 'net', 'net status scratch', 'vm builder', 'cluster plan trial', 'chris status store', 'chris deploy store --plan', 'play ~/store.mise --status']) {
      expect([line, readHold_derive(line, false, true)]).toEqual([line, null]);
    }
    expect(readHold_derive('vm build store', true, true)).toBeNull();
    expect(readHold_derive('vm build store', null, true)).toBeNull();
  });
});
