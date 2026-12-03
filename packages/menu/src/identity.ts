/**
 * @file Who the session is on CUBE, as `id` answers beneath its text: the
 * user and the Unix-style projection of a primary group, and, apart from
 * it, the CUBE groups the user truly belongs to. A surface that offers
 * groups to share with reads `memberships`, never the projection.
 *
 * Key components:
 * - posixIdentityModelSchema: what `id` answers, memberships apart.
 * - posixGroupSchema: one group, by number and name.
 *
 * Typical usage:
 * ```ts
 * const read = posixIdentityModelSchema.safeParse(envelope.model.data);
 * const groups: string[] = read.success ? read.data.memberships.map((one) => one.group) : [];
 * ```
 *
 * Dependencies: zod.
 *
 * @module
 */
import { z } from 'zod';

/** The model kind `id` carries. */
export const POSIX_IDENTITY_MODEL_KIND = 'session.posixIdentity' as const;

/** A group, as `id` names it: its number and its name. */
export const posixGroupSchema = z.object({
  gid: z.number(),
  group: z.string(),
});

/** A group, as `id` names it. */
export type PosixGroup = z.infer<typeof posixGroupSchema>;

/**
 * What `id` answers: the user, the primary group projected from the user
 * (CUBE has none: its number and name are the user's), every group of the
 * `groups=` list (the projection first), and the CUBE memberships alone.
 */
export const posixIdentityModelSchema = z.object({
  uid: z.number(),
  user: z.string(),
  /** The projected primary group's number: the user's. */
  gid: z.number(),
  /** The projected primary group's name: the user's. */
  group: z.string(),
  /** The `groups=` list as printed: the projection, then each membership not the same as it. */
  groups: z.array(posixGroupSchema),
  /** Every group CUBE says the user belongs to, and nothing else: the projected primary group is not one unless CUBE has it. */
  memberships: z.array(posixGroupSchema),
});

/** What `id` answers. */
export type PosixIdentityModel = z.infer<typeof posixIdentityModelSchema>;
