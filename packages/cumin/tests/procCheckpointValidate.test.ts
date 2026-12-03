/**
 * @file Every check a restored checkpoint passes: each field of a persisted
 * instance, a shard's graph, the roster and shard headers, and a legacy
 * snapshot's feeds, instances and graph. Each case writes its files into a
 * fresh temporary directory and restores from it.
 */
import { mkdtemp, writeFile, mkdir, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { procCache_get, ProcFeed } from '../src/cache/procCache';
import { procCheckpointDir_get, procCheckpointPath_get, procCheckpoint_restore, type ProcCheckpointRestoreResult } from '../src/cache/procCheckpoint';
import { errorStack } from '../src/error/errorStack';

const identity: string = 'user@https://cube.example.org/api/v1/';
const writtenAt: string = '2026-07-16T12:00:00.000Z';
let roots: string[] = [];

function feed_create(id: number): ProcFeed {
  return {
    id, title: `feed ${id}`, ownerUsername: 'rudolph', public: false,
    creationDate: '2026-07-16T00:00:00Z', finishedJobs: 1, erroredJobs: 0,
    startedJobs: 0, scheduledJobs: 0, cancelledJobs: 0, createdJobs: 0,
  };
}

/** A well-formed instance of a feed, with fields replaced as given. */
function instance_make(id: number, feedID: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, feedID, parentID: null, pluginName: 'pl-a', params: null, status: 'finishedSuccessfully', ...extra };
}

/** A fresh checkpoint root. */
async function root_make(): Promise<string> {
  const root: string = await mkdtemp(join(tmpdir(), 'cumin-proc-validate-'));
  roots.push(root);
  return root;
}

/** Writes a sharded checkpoint: a roster of the feeds, one shard per entry. */
async function sharded_restore(feeds: unknown[], shards: Record<number, Record<string, unknown>>, rosterExtra: Record<string, unknown> = {}): Promise<ProcCheckpointRestoreResult> {
  const root: string = await root_make();
  const dir: string = procCheckpointDir_get(identity, root);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'roster.json'), JSON.stringify({ schemaVersion: 3, identity, writtenAt, feeds, ...rosterExtra }));
  for (const [feedID, shard] of Object.entries(shards)) {
    await writeFile(join(dir, `feed-${feedID}.json`), JSON.stringify({ schemaVersion: 3, identity, writtenAt, feedID: Number(feedID), loaded: true, ...shard }));
  }
  return procCheckpoint_restore(identity, root);
}

/** Writes a legacy single-file checkpoint holding the snapshot and restores it. */
async function legacy_restore(snapshot: unknown): Promise<ProcCheckpointRestoreResult> {
  const root: string = await root_make();
  await writeFile(procCheckpointPath_get(identity, root), JSON.stringify({ schemaVersion: 2, identity, writtenAt, snapshot }));
  return procCheckpoint_restore(identity, root);
}

beforeEach(() => {
  procCache_get().cache_clear();
  errorStack.stack_clear();
});
afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots = [];
});

describe('a persisted instance', () => {
  const VALID: Array<[string, Record<string, unknown>]> = [
    ['every optional field given', { pluginType: 'fs', joinParentIDs: [], startedAt: 's', finishedAt: 'f', outputBytes: 5, pipelineName: 'p', workflowID: 3 }],
    ['nulls where nulls are allowed', { status: null, pipelineName: null, workflowID: null }],
  ];
  const INVALID: Array<[string, unknown]> = [
    ['null', null],
    ['text', 'instance'],
    ['a parent that is no integer', { parentID: 'x' }],
    ['a plugin type that is not text', { pluginType: 5 }],
    ['a status that is not terminal', { status: 'started' }],
    ['a status that is not text', { status: 7 }],
    ['join parents that are not a list', { joinParentIDs: 'x' }],
    ['a join parent that is no integer', { joinParentIDs: [1.5] }],
    ['a start that is not text', { startedAt: 5 }],
    ['an end that is not text', { finishedAt: 5 }],
    ['an output size that is not a number', { outputBytes: 'x' }],
    ['a pipeline name that is not text', { pipelineName: 5 }],
    ['a workflow that is not a number', { workflowID: 'x' }],
    ['an id that is no integer', { id: 1.5 }],
    ['a feed that is no integer', { feedID: 'x' }],
    ['a plugin name that is not text', { pluginName: 5 }],
    ['params already read', { params: {} }],
  ];

  it.each(VALID)('with %s is restored', async (_what: string, extra: Record<string, unknown>) => {
    expect(await sharded_restore([feed_create(1)], { 1: { instances: [instance_make(10, 1, extra)] } })).toEqual({ restored: true, count: 1, writtenAt });
  });

  it.each(INVALID)('that is %s tears its shard', async (_what: string, change: unknown) => {
    const instance: unknown = change === null || typeof change !== 'object' ? change : instance_make(10, 1, change as Record<string, unknown>);
    expect(await sharded_restore([feed_create(1), feed_create(2)], {
      1: { instances: [instance] },
      2: { instances: [instance_make(20, 2)] },
    })).toEqual({ restored: true, count: 1, writtenAt, torn: ['feed 1: an instance is malformed'] });
  });
});

describe('a shard\'s graph', () => {
  it('stands with a chain of parents and a join to a parent it holds', async () => {
    const outcome: ProcCheckpointRestoreResult = await sharded_restore([feed_create(1)], { 1: { instances: [
      instance_make(10, 1),
      instance_make(11, 1, { parentID: 10 }),
      instance_make(12, 1, { parentID: 11, joinParentIDs: [10, 11] }),
    ] } });
    expect(outcome).toEqual({ restored: true, count: 3, writtenAt });
  });

  it('falls on a join parent that is the instance itself', async () => {
    const outcome: ProcCheckpointRestoreResult = await sharded_restore([feed_create(1)], { 1: { instances: [
      instance_make(10, 1),
      instance_make(11, 1, { parentID: 10, joinParentIDs: [11] }),
    ] } });
    expect(outcome.torn).toEqual(['feed 1: instance 11 names join parent 11, which the shard does not hold']);
  });
});

describe('the roster and the shards\' headers', () => {
  it('refuses a roster holding a malformed feed', async () => {
    expect(await sharded_restore([feed_create(1), { id: 'two' }], {})).toEqual({ restored: false, count: 0, reason: 'incompatible checkpoint' });
  });

  it('skips a shard of another identity or naming another feed, and keeps only whole ids of the unseen', async () => {
    const outcome: ProcCheckpointRestoreResult = await sharded_restore([feed_create(1), feed_create(2), feed_create(3)], {
      1: { identity: 'other' },
      2: { feedID: 3, instances: [instance_make(20, 3)] },
      3: { instances: [instance_make(30, 3)] },
    }, { unseen: [7, 'x', 2.5] });
    expect(outcome).toEqual({ restored: true, count: 1, writtenAt });
    expect(errorStack.stack_search('2 feed shard(s) skipped').length).toBe(1);
  });
});

describe('a legacy snapshot', () => {
  const feeds: ProcFeed[] = [feed_create(1), feed_create(2)];
  const root1: Record<string, unknown> = instance_make(10, 1);
  const INCOMPATIBLE: Array<[string, unknown]> = [
    ['no snapshot', null],
    ['feeds that are not a list', { feeds: 'x', instances: [], topologyLoaded: [] }],
    ['instances that are not a list', { feeds, instances: 'x', topologyLoaded: [] }],
    ['loaded marks that are not a list', { feeds, instances: [], topologyLoaded: 'x' }],
    ['a malformed feed', { feeds: [{ id: 1 }], instances: [], topologyLoaded: [] }],
    ['a malformed instance', { feeds, instances: [{ id: 'x' }], topologyLoaded: [] }],
    ['a loaded mark that is no integer', { feeds, instances: [], topologyLoaded: [1.5] }],
    ['a feed twice', { feeds: [feed_create(1), feed_create(1)], instances: [], topologyLoaded: [] }],
    ['an instance twice', { feeds, instances: [root1, root1], topologyLoaded: [] }],
    ['a loaded mark twice', { feeds, instances: [], topologyLoaded: [1, 1] }],
    ['a loaded mark of no feed', { feeds, instances: [], topologyLoaded: [9] }],
    ['an instance of no feed', { feeds, instances: [instance_make(10, 9)], topologyLoaded: [] }],
    ['a parent it does not hold', { feeds, instances: [instance_make(10, 1, { parentID: 99 })], topologyLoaded: [] }],
    ['a parent in another feed', { feeds, instances: [instance_make(20, 2), instance_make(10, 1, { parentID: 20 })], topologyLoaded: [] }],
    ['a join parent it does not hold', { feeds, instances: [root1, instance_make(11, 1, { joinParentIDs: [99] })], topologyLoaded: [] }],
    ['a join parent in another feed', { feeds, instances: [root1, instance_make(20, 2), instance_make(11, 1, { joinParentIDs: [20] })], topologyLoaded: [] }],
    ['a join parent that is itself', { feeds, instances: [root1, instance_make(11, 1, { joinParentIDs: [11] })], topologyLoaded: [] }],
    ['a cycle', { feeds, instances: [instance_make(10, 1, { parentID: 11 }), instance_make(11, 1, { parentID: 10 })], topologyLoaded: [] }],
  ];

  it.each(INCOMPATIBLE)('with %s is refused', async (_what: string, snapshot: unknown) => {
    expect(await legacy_restore(snapshot)).toEqual({ restored: false, count: 0, reason: 'incompatible checkpoint' });
    expect(procCache_get().instances_count()).toBe(0);
  });

  it('with a chain of parents and a join in one feed is restored and migrated', async () => {
    const outcome: ProcCheckpointRestoreResult = await legacy_restore({
      feeds,
      instances: [root1, instance_make(11, 1, { parentID: 10 }), instance_make(12, 1, { parentID: 11, joinParentIDs: [10] }), instance_make(20, 2)],
      topologyLoaded: [1, 2],
    });
    expect(outcome).toEqual({ restored: true, count: 4, writtenAt, migrated: true });
  });
});
