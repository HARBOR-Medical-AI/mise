/**
 * @file The names one mise program hands another, spelled once.
 *
 * Each name is set by one package and read by another (calypso and chell,
 * porter and brasa); a value changed here would leave a reader that falls
 * back to its default without a word, so the spellings are pinned.
 */
import { describe, it, expect } from '@jest/globals';
import {
  ATTACH_TOKEN_ENV,
  TERMINAL_ID_ENV,
  CONSOLE_ENV,
  HOST_CONTROL_ENV,
  DOOR_HOST_ENV,
  BERTH_ANCHORS_ENV,
  BERTH_OUTGOING_ENV,
  BERTH_IMAGE_ENV,
} from '../src/env';

describe('handed environment names', () => {
  it('spells the names calypso hands the chell it starts', () => {
    expect(ATTACH_TOKEN_ENV).toBe('CHELL_ATTACH_TOKEN');
    expect(TERMINAL_ID_ENV).toBe('CHELL_TERMINAL');
    expect(CONSOLE_ENV).toBe('CHELL_CONSOLE');
    expect(HOST_CONTROL_ENV).toBe('CALYPSO_HOST_CONTROL');
  });

  it('spells the names porter hands a session and its berth', () => {
    expect(DOOR_HOST_ENV).toBe('CHELL_DOOR');
    expect(BERTH_ANCHORS_ENV).toBe('MISE_BERTH_ANCHORS');
    expect(BERTH_OUTGOING_ENV).toBe('MISE_BERTH_OUTGOING');
    expect(BERTH_IMAGE_ENV).toBe('MISE_BERTH_IMAGE');
  });

  it('names each thing once', () => {
    const names: string[] = [ATTACH_TOKEN_ENV, TERMINAL_ID_ENV, CONSOLE_ENV, HOST_CONTROL_ENV, DOOR_HOST_ENV, BERTH_ANCHORS_ENV, BERTH_OUTGOING_ENV, BERTH_IMAGE_ENV];
    expect(new Set(names).size).toBe(names.length);
  });
});
