/**
 * @jest-environment jsdom
 *
 * @file A feed's access in ARGUS: holders read from getfacl's model, the
 * groups a user belongs to from `id`'s model, the entry an answer to SHARE
 * names, the line each holder's × runs, and the marks themselves.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { access_wire, holderLine_format, holders_extract, memberships_extract, shareEntry_derive } from '../../src/app/access.js';
import type { ExecuteOutcome } from '../../src/calypso/client.js';

const outcome = (model: unknown): ExecuteOutcome => ({ envelopes: [{ status: 'ok', rendered: '', model } as never], liveChannels: new Set() });

describe('reading access', () => {
  it('reads users, groups and the public flag from getfacl, and nothing from another model', () => {
    expect(holders_extract(outcome({ kind: 'fs.acl', data: [{ path: 'feed_12', usernames: ['ann'], groups: ['lab'], public: true }] }))).toEqual({ users: ['ann'], groups: ['lab'], public: true });
    expect(holders_extract(outcome({ kind: 'fs.cwd', data: {} }))).toBeNull();
  });

  it('reads the groups to share with from id\'s memberships: never the projected group, never printed text, nothing from a malformed model', () => {
    const identity = (memberships: unknown): ExecuteOutcome => ({ envelopes: [{ status: 'ok', rendered: 'uid=42(me) gid=42(me) groups=42(me),3(lab)\n', model: { kind: 'session.posixIdentity', data: { uid: 42, user: 'me', gid: 42, group: 'me', groups: [{ gid: 42, group: 'me' }, { gid: 3, group: 'lab' }], memberships } } } as never], liveChannels: new Set() });
    expect(memberships_extract(identity([{ gid: 3, group: 'lab' }, { gid: 62, group: 'sysadmin' }]))).toEqual(['lab', 'sysadmin']);
    // None: only EVERYONE is offered, though the projection names a group.
    expect(memberships_extract(identity([]))).toEqual([]);
    // A real CUBE group named like the user is a membership and is offered.
    expect(memberships_extract(identity([{ gid: 5, group: 'me' }]))).toEqual(['me']);
    // Rendered text alone, or a model that fails the schema (an older daemon's, without memberships): none.
    expect(memberships_extract({ envelopes: [{ status: 'ok', rendered: 'uid=42(me) gid=42(me) groups=42(me),3(lab)\n' } as never], liveChannels: new Set() })).toEqual([]);
    expect(memberships_extract(identity(undefined))).toEqual([]);
    expect(memberships_extract(identity([{ gid: '3', group: 'lab' }]))).toEqual([]);
  });

  it('SHARE offers EVERYONE and the memberships `id` names, asking `id` and never /etc/group', async () => {
    const lines: string[] = [];
    const client = { line_execute: jest.fn(async (line: string): Promise<ExecuteOutcome> => {
      lines.push(line);
      if (line === 'id') return { envelopes: [{ status: 'ok', rendered: '', model: { kind: 'session.posixIdentity', data: { uid: 42, user: 'me', gid: 42, group: 'me', groups: [{ gid: 42, group: 'me' }], memberships: [] } } } as never], liveChannels: new Set() };
      return outcome({ kind: 'fs.acl', data: [{ path: 'feed_12', usernames: [], groups: [], public: false }] });
    }) };
    const asked: Array<{ choices?: Array<{ label: string }> }> = [];
    const verbs = access_wire({ terminal: {} as never, client: client as never }, { askOnPane_await: jest.fn(async (_id: string, request: { choices?: Array<{ label: string }> }) => { asked.push(request); return null; }), changed: jest.fn() });
    await verbs.share_choose('dag', 12);
    expect(lines).toContain('id');
    expect(lines).not.toContain('cat /etc/group');
    expect(asked[0]?.choices?.map((choice) => choice.label)).toEqual(['EVERYONE']);
  });
});

describe('the lines access changes run', () => {
  it('takes a pill entry as it is and a typed name as a user', () => {
    expect(shareEntry_derive('g:lab:r')).toBe('g:lab:r');
    expect(shareEntry_derive('o::r')).toBe('o::r');
    expect(shareEntry_derive('ann')).toBe('u:ann:r');
  });

  it('withdraws a user or a group by setfacl -x, and PUBLIC by making the feed private', () => {
    expect(holderLine_format(12, { kind: 'user', name: 'ann' })).toBe("setfacl -x u:'ann' feed_12");
    expect(holderLine_format(12, { kind: 'group', name: 'lab' })).toBe("setfacl -x g:'lab' feed_12");
    expect(holderLine_format(12, { kind: 'public' })).toBe('setfacl -m o::- feed_12');
  });
});

describe('the holder marks', () => {
  const verbs = access_wire({ terminal: {} as never, client: {} as never }, { askOnPane_await: jest.fn(async () => null), changed: jest.fn() });

  it('says nobody when nobody holds it', () => {
    expect(verbs.holders_build('dag', 12, { users: [], groups: [], public: false }).textContent).toBe('SHARED WITH NOBODY');
  });

  it('marks each user, each group and PUBLIC, each with its ×', () => {
    const marks = verbs.holders_build('dag', 12, { users: ['ann'], groups: ['lab'], public: true });
    expect([...marks.querySelectorAll('.holder-mark')].map((m) => m.className)).toEqual(['holder-mark holder-user', 'holder-mark holder-group', 'holder-mark holder-public']);
    expect(marks.querySelectorAll('.holder-mark-x').length).toBe(3);
    expect(marks.textContent).toBe('SHARED WITH ann×group lab×PUBLIC×');
  });
});
