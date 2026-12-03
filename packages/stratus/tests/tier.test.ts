/**
 * @file The one tier refusal every acting verb gives in a READ session, and
 * the purposes stratus's questions carry: each in the shared table, so a
 * surface reads what a yes does from the purpose, never the words.
 */
import { afterEach, describe, it, expect } from '@jest/globals';
import { HeadlessSurface, surface_set } from '@fnndsc/brasa/core';
import { STRATUS_PROMPT_PURPOSES, STRATUS_PROMPTS, stratusPrompt_get } from '@fnndsc/menu';
import { TIER_REFUSAL, tasks_granted, tierRefusal_get } from '../src/tier.js';

/**
 * Installs a surface that has, or lacks, the tasks tier.
 *
 * @param tasks - Whether MANAGE was granted.
 */
function surface_install(tasks: boolean): void {
  const surface: HeadlessSurface = new HeadlessSurface();
  (surface.capabilities as { tasks?: boolean }).tasks = tasks;
  surface_set(surface);
}

afterEach(() => { surface_set(new HeadlessSurface()); });

describe('the tier refusal', () => {
  it('refuses in READ, in the operator\'s words, by the verb and, where asked, its subject; MANAGE passes', () => {
    surface_install(false);
    expect(tasks_granted()).toBe(false);
    expect(tierRefusal_get('vm build')).toEqual({ status: 'error', rendered: '', renderedErr: `vm build: ${TIER_REFUSAL}\n` });
    expect(tierRefusal_get('cluster teardown', 'quay')?.renderedErr).toBe(`cluster teardown: quay: Operation not permitted: ${TIER_REFUSAL}\n`);
    surface_install(true);
    expect(tasks_granted()).toBe(true);
    expect(tierRefusal_get('vm build')).toBeNull();
  });
});

describe('what stratus\'s questions are for', () => {
  it('names every purpose in the table, with the subject key a name typed back is read from', () => {
    for (const purpose of Object.values(STRATUS_PROMPT_PURPOSES)) expect([purpose, STRATUS_PROMPTS[purpose] !== undefined]).toEqual([purpose, true]);
    expect(stratusPrompt_get(STRATUS_PROMPT_PURPOSES.vmTeardown)).toEqual({ effect: 'destroys', typed: 'vm' });
    expect(stratusPrompt_get(STRATUS_PROMPT_PURPOSES.netTeardown)).toEqual({ effect: 'destroys', typed: 'network' });
    expect(stratusPrompt_get(STRATUS_PROMPT_PURPOSES.clusterTeardown)).toEqual({ effect: 'destroys', typed: 'cluster' });
    expect(stratusPrompt_get(STRATUS_PROMPT_PURPOSES.clusterBuildPrepare)?.effect).toBe('acts');
    expect(stratusPrompt_get(STRATUS_PROMPT_PURPOSES.clusterBuildResume)?.effect).toBe('bills');
    expect(stratusPrompt_get(STRATUS_PROMPT_PURPOSES.clusterBuildBill)?.effect).toBe('bills');
    expect(stratusPrompt_get(STRATUS_PROMPT_PURPOSES.netBuild)?.effect).toBe('acts');
    expect(stratusPrompt_get('argus.raise')).toBeNull();
    expect(stratusPrompt_get('toString')).toBeNull();
    expect(stratusPrompt_get(null)).toBeNull();
  });
});
