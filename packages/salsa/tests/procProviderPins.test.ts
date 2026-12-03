/**
 * Branch pins for the /proc provider: the cached subtree (a cache not in
 * service, a file's path, a job without output space, a job's pipeline run
 * known or not, a feed or job the cache lacks, a path naming neither), each
 * virtual file's read (a data path that resolves nowhere, a feed or job
 * file of the other's kind, a job the cache lacks, parameters cached or
 * not fetched, a log that cannot be read), the path grammar's dead ends,
 * and a feed visit that has nothing to do.
 * Seams: cumin chrisConnection.client_get (stub) and salsa jobs/index (stub).
 */
const mockClientGet = jest.fn();
const mockJobs = {
  job_cancel: jest.fn(),
  job_delete: jest.fn(),
  job_statusFetch: jest.fn(),
  job_logFetch: jest.fn(),
  jobs_statusBatch: jest.fn(),
};
jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  chrisConnection: { client_get: mockClientGet, user_get: async (): Promise<string | null> => null },
}));
jest.mock('../src/jobs/index', () => mockJobs);
jest.mock('../src/dag/feedData', () => ({
  ...jest.requireActual('../src/dag/feedData'),
  procDataFacts_feed: jest.fn(async (): Promise<boolean> => false),
  procDataFacts_sweep: jest.fn(async (): Promise<number> => 0),
}));

import { procCache_get, Ok, Err, type ProcFeed, type ProcInstance } from '@fnndsc/cumin';
import { ProcVfsProvider } from '../src/vfs/providers/proc';
import { procPath_parse } from '../src/vfs/providers/proc/path';
import { feedVisit_sync } from '../src/vfs/providers/proc/roster';
import { procVisitState_reset } from '../src/vfs/providers/proc/sweep';
import { FEED_RECHECK_MS, FEED_VISIT_COALESCE_MS } from '../src/vfs/providers/proc/book';

const cache = procCache_get();
const provider = new ProcVfsProvider();

function feed(over: Partial<ProcFeed> = {}): ProcFeed {
  return {
    id: 1, title: 'f', creationDate: '2026-01-01', finishedJobs: 1, erroredJobs: 0,
    startedJobs: 0, scheduledJobs: 0, cancelledJobs: 0, createdJobs: 0, ownerUsername: '', public: false, ...over,
  };
}

beforeEach(() => {
  cache.cache_clear();
  procVisitState_reset();
  jest.clearAllMocks();
  mockClientGet.mockResolvedValue({
    getFeeds: jest.fn().mockResolvedValue({ data: [], totalCount: 0 }),
    getPluginInstances: jest.fn().mockResolvedValue({ data: [], totalCount: 0 }),
    getPluginInstance: jest.fn(),
  });
});

describe('subtree pins', () => {
  it('answers nothing while the cache is not in service', async () => {
    expect(await provider.subtree('/proc/jobs')).toBeNull();
  });

  it('answers an empty subtree beneath a file', async () => {
    cache.built_set();
    expect(await provider.subtree('/proc/jobs/feed_5/status')).toEqual({ entries: [], unanswered: [] });
  });

  it('gives a job its run, pipeline and workflow as known, and no data link without output space', async () => {
    cache.built_set();
    cache.feed_add(feed({ id: 5, title: 'brain' }));
    cache.instance_add({ id: 10, feedID: 5, parentID: null, pluginName: 'pl-a', params: null, status: null, outputPath: null, pipelineName: null, workflowID: null } as ProcInstance);
    cache.instance_add({ id: 11, feedID: 5, parentID: 10, pluginName: 'pl-b', params: null, status: 'started', pipelineName: 'FS', workflowID: 9 } as ProcInstance);
    cache.topologyLoaded_mark(5);
    const tree = await provider.subtree('/proc/jobs/feed_5/');
    expect(tree).toEqual({
      unanswered: [],
      entries: [
        { rel: 'status', depth: 1, item: { name: 'status', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'title', depth: 1, item: { name: 'title', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'note', depth: 1, item: { name: 'note', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'pl-a_10', depth: 1, item: { name: 'pl-a_10', type: 'job', size: 0, owner: '', date: '', status: 'unknown' }, attrs: { status: 'unknown', plugin: 'pl-a', pipeline: '', workflow: '' } },
        { rel: 'pl-a_10/status', depth: 2, item: { name: 'status', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'pl-a_10/params', depth: 2, item: { name: 'params', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'pl-a_10/log', depth: 2, item: { name: 'log', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'pl-a_10/pl-b_11', depth: 2, item: { name: 'pl-b_11', type: 'job', size: 0, owner: '', date: '', status: 'started' }, attrs: { status: 'started', plugin: 'pl-b', pipeline: 'FS', workflow: '9' } },
        { rel: 'pl-a_10/pl-b_11/status', depth: 3, item: { name: 'status', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'pl-a_10/pl-b_11/params', depth: 3, item: { name: 'params', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'pl-a_10/pl-b_11/log', depth: 3, item: { name: 'log', type: 'file', size: 0, owner: '', date: '' } },
        { rel: 'pl-a_10/pl-b_11/data', depth: 3, item: { name: 'data', type: 'link', size: 0, owner: '', date: '' } },
      ],
    });
  });

  it('lists every feed at the mount, each with its row and status', async () => {
    cache.built_set();
    cache.feed_add(feed({ id: 3, title: 'three', erroredJobs: 1 }));
    cache.topologyLoaded_mark(3);
    const tree = await provider.subtree('/proc/jobs');
    expect(tree?.entries.slice(0, 2)).toEqual([
      { rel: 'feed_3', depth: 1, item: { name: 'feed_3', type: 'job', size: 0, owner: '', date: '2026-01-01', title: 'three', status: 'finishedWithError' }, attrs: { status: 'finishedWithError' } },
      { rel: 'feed_3/status', depth: 2, item: { name: 'status', type: 'file', size: 0, owner: '', date: '' } },
    ]);
  });

  it('answers nothing for a feed or a job the cache lacks, or a path naming neither', async () => {
    cache.built_set();
    cache.feed_add(feed({ id: 5 }));
    cache.topologyLoaded_mark(5);
    expect(await provider.subtree('/proc/jobs/feed_8')).toBeNull();
    expect(await provider.subtree('/proc/jobs/feed_5/pl-x_99')).toBeNull();
    expect(await provider.subtree('/proc/jobs/other')).toBeNull();
    expect(await provider.subtree('/proc')).toBeNull();
  });
});

describe('read pins', () => {
  beforeEach(() => {
    cache.built_set();
    cache.feed_add(feed({ id: 5, title: 'brain' }));
    cache.instance_add({ id: 10, feedID: 5, parentID: null, pluginName: 'pl-x', params: null, status: 'started', outputPath: null } as ProcInstance);
    cache.topologyLoaded_mark(5);
  });

  it('refuses a file beneath the data link of a job with no output space', async () => {
    expect(await provider.read('/proc/jobs/feed_5/pl-x_10/data/x.txt')).toMatchObject({ ok: false });
  });

  it('refuses a job\'s file at a feed, a feed\'s file at a job, and the data link as a file', async () => {
    for (const where of ['/proc/jobs/feed_5/log', '/proc/jobs/feed_5/params', '/proc/jobs/feed_5/pl-x_10/title', '/proc/jobs/feed_5/pl-x_10/note', '/proc/jobs/feed_5/pl-x_10/data']) {
      expect(await provider.read(where)).toMatchObject({ ok: false });
    }
  });

  it('reads a job the cache lacks as empty, whatever the file', async () => {
    expect(await provider.read('/proc/jobs/feed_5/pl-x_99/status')).toEqual({ ok: true, value: '' });
    expect(await provider.read('/proc/jobs/feed_5/pl-x_99/title')).toEqual({ ok: true, value: '' });
    expect(mockJobs.job_statusFetch).not.toHaveBeenCalled();
  });

  it('renders cached parameters without asking, and none when there is no client or no job', async () => {
    cache.params_update(10, { threshold: '0.5' });
    const cached = await provider.read('/proc/jobs/feed_5/pl-x_10/params');
    expect(cached.ok && cached.value).toContain('threshold=0.5');
    expect(mockClientGet).not.toHaveBeenCalled();

    cache.instance_add({ id: 12, feedID: 5, parentID: null, pluginName: 'pl-y', params: null, status: 'started' });
    mockClientGet.mockResolvedValueOnce(null);
    const unconnected = await provider.read('/proc/jobs/feed_5/pl-y_12/params');
    const getPluginInstance = jest.fn().mockResolvedValue(null);
    mockClientGet.mockResolvedValueOnce({ getPluginInstance });
    const unknown = await provider.read('/proc/jobs/feed_5/pl-y_12/params');
    expect(getPluginInstance).toHaveBeenCalledWith(12);
    expect(unconnected).toEqual(unknown);
    expect(cache.instance_get(12)?.params).toBeNull();
  });

  it('says a log it cannot read is unavailable', async () => {
    mockJobs.job_logFetch.mockResolvedValue(Err());
    expect(await provider.read('/proc/jobs/feed_5/pl-x_10/log')).toEqual({ ok: true, value: '(log unavailable)' });
  });

  it('reads a feed\'s status from its counts', async () => {
    expect(await provider.read('/proc/jobs/feed_5/status')).toEqual({ ok: true, value: 'finishedSuccessfully' });
    mockJobs.job_statusFetch.mockResolvedValue(Ok('started'));
    expect(await provider.read('/proc/jobs/feed_5/pl-x_10/status')).toEqual({ ok: true, value: 'started' });
  });
});

describe('procPath_parse pins', () => {
  it('passes over a data segment after no job, and a file under a folder that is no job', () => {
    expect(procPath_parse('/proc/jobs/feed_5/x/data')).toEqual({ feedID: 5, instanceID: null, virtualFile: 'data', dataRemainder: null });
    expect(procPath_parse('/proc/jobs/feed_5/x/status')).toEqual({ feedID: 5, instanceID: null, virtualFile: 'status', dataRemainder: null });
  });

  it('reads a path outside the mount as it stands, and object property names as no file', () => {
    expect(procPath_parse('/elsewhere/feed_2/pl-a_3')).toEqual({ feedID: null, instanceID: 3, virtualFile: null, dataRemainder: null });
    expect(procPath_parse('/proc/jobs/feed_5/constructor')).toEqual({ feedID: 5, instanceID: null, virtualFile: null, dataRemainder: null });
    expect(procPath_parse('/proc/jobs/feed_5/pl-a_3/__proto__')).toEqual({ feedID: 5, instanceID: null, virtualFile: null, dataRemainder: null });
    expect(procPath_parse('/proc/jobs')).toEqual({ feedID: null, instanceID: null, virtualFile: null, dataRemainder: null });
    expect(procPath_parse('/proc/jobs/feed_x/pl-a_3/data/a/b')).toEqual({ feedID: null, instanceID: 3, virtualFile: 'data', dataRemainder: 'a/b' });
  });
});

describe('feedVisit_sync pins', () => {
  it('has nothing to do for a feed it does not know, or whose topology is not loaded, and asks nothing', async () => {
    cache.feed_add(feed({ id: 7 }));
    expect(await feedVisit_sync(6)).toBe(true);
    expect(await feedVisit_sync(7)).toBe(true);
    expect(mockClientGet).not.toHaveBeenCalled();
  });

  it('has nothing to do without a client', async () => {
    cache.feed_add(feed({ id: 7, startedJobs: 1 }));
    cache.topologyLoaded_mark(7);
    mockClientGet.mockResolvedValue(null);
    expect(await feedVisit_sync(7)).toBe(true);
    expect(mockClientGet).toHaveBeenCalledTimes(1);
  });

  it('leaves a settled feed alone past the coalescing second but within its re-check window, and visits it after', async () => {
    cache.feed_add(feed({ id: 7, finishedJobs: 1 }));
    cache.instance_add({ id: 70, feedID: 7, parentID: null, pluginName: 'pl-a', params: null, status: 'finishedSuccessfully', startedAt: '2026-09-02T10:00:00Z', finishedAt: '2026-09-02T10:01:00Z' });
    cache.topologyLoaded_mark(7);
    const getFeeds = jest.fn().mockResolvedValue({ data: [], totalCount: 0 });
    mockClientGet.mockResolvedValue({ getFeeds, getPluginInstances: jest.fn().mockResolvedValue({ data: [], totalCount: 0 }), getPluginInstance: jest.fn() });
    const now: number = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      expect(await feedVisit_sync(7)).toBe(true);
      nowSpy.mockReturnValue(now + FEED_VISIT_COALESCE_MS + 1);
      expect(await feedVisit_sync(7)).toBe(true);
      expect(getFeeds).toHaveBeenCalledTimes(1);
      nowSpy.mockReturnValue(now + FEED_RECHECK_MS + 1);
      expect(await feedVisit_sync(7)).toBe(true);
      expect(getFeeds).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('coalesces a second visit to a feed straight after the first, unless forced', async () => {
    cache.feed_add(feed({ id: 7, startedJobs: 1 }));
    cache.topologyLoaded_mark(7);
    const getFeeds = jest.fn().mockResolvedValue({ data: [], totalCount: 0 });
    mockClientGet.mockResolvedValue({ getFeeds, getPluginInstances: jest.fn().mockResolvedValue({ data: [], totalCount: 0 }), getPluginInstance: jest.fn() });
    const now: number = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      expect(await feedVisit_sync(7)).toBe(true);
      expect(await feedVisit_sync(7)).toBe(true);
      expect(getFeeds).toHaveBeenCalledTimes(1);
      expect(await feedVisit_sync(7, true)).toBe(true);
      expect(getFeeds).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
