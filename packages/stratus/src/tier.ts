/**
 * @file The session's answer at the door, in the operator's words
 * (docs/stratus.adoc, D14). A stratus session is entered as READ or MANAGE:
 * the tier the daemon calls `tasks` is what MANAGE grants, and it is chosen
 * once, before the first line, never inside a session. So a verb that would
 * act outside this host says, when it cannot, what the operator chose and
 * where the other answer is given, rather than naming the tier.
 *
 * @module
 */
import { surface_get } from '@fnndsc/brasa/core';
import { envelope_error, type CommandEnvelope, type StratusActingVerb } from '@fnndsc/menu';

/** What READ means, said once: the half every refusal starts with. */
export const READ_WORDS: string = 'entered as READ, so nothing outside this host changes';

/** How MANAGE is had: the person's password, asked once, by `stratus oci manage` or the held control pressed again. */
export const MANAGE_WORDS: string = 'MANAGE asks your password once (stratus oci manage, or the control pressed again), then this session acts';

/** The whole refusal a verb that would act gives in a READ session. */
export const TIER_REFUSAL: string = `${READ_WORDS}; ${MANAGE_WORDS}`;

/** The short form a readout carries beside a held verb. */
export const TIER_HELD: string = 'entered as READ; MANAGE asks your password once';

/**
 * Whether the session may start jobs: the `tasks` tier, what MANAGE grants.
 *
 * @returns True when granted.
 *
 * @example
 * ```ts
 * if (tasks_granted()) await declaration_keep(context, name);
 * ```
 */
export function tasks_granted(): boolean {
  return surface_get().capabilities.tasks === true;
}

/**
 * The refusal an acting verb gives in a READ session, or null when the
 * session may act. Every verb that refuses in READ asks here, by its name in
 * the one list of acting verbs a surface holds its controls by
 * (`STRATUS_ACTING_VERBS`): a verb missing from that list does not compile.
 *
 * @param verb - The verb asking.
 * @param name - What it acts on, for a refusal that names it (`cluster teardown: trial: Operation not permitted: …`).
 * @returns The error envelope to return, or null.
 *
 * @example
 * ```ts
 * const refused: CommandEnvelope | null = tierRefusal_get('vm build');
 * if (refused !== null) return refused;
 * ```
 */
export function tierRefusal_get(verb: StratusActingVerb, name?: string): CommandEnvelope | null {
  if (tasks_granted()) return null;
  return envelope_error('', undefined, name === undefined ? `${verb}: ${TIER_REFUSAL}\n` : `${verb}: ${name}: Operation not permitted: ${TIER_REFUSAL}\n`);
}
