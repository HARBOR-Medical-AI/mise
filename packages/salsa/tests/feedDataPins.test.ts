/**
 * Branch pins for a feed's data facts: the folder walk that runs out of
 * depth, a feed with no root job, a root with no status, and a header whose
 * modality and description are blank. Real ProcCache; the reads are a fake IO.
 */
import { procCache_get, type ProcCache, type ProcFeed, type ProcInstance } from '@fnndsc/cumin';
import { feedDataFacts_read, type DataFactsIO } from '../src/dag/feedData';
import type { VFSItem } from '../src/vfs/provider';
import type { DicomTagSet } from '../src/dicom/tags';

const cache: ProcCache = procCache_get();

function feed(id: number): ProcFeed {
  return {
    id, title: `feed ${id}`, ownerUsername: 'chris', public: false, creationDate: '2026-01-01T00:00:00Z',
    finishedJobs: 1, erroredJobs: 0, startedJobs: 0, scheduledJobs: 0, cancelledJobs: 0, createdJobs: 0,
  };
}

/** A feed with one root job of the given status, its topology loaded. */
function feed_add(id: number, rootStatus: string | null = 'finishedSuccessfully'): void {
  cache.feed_add(feed(id));
  const root: ProcInstance = { id: id * 10, feedID: id, parentID: null, pluginName: 'pl-dircopy', params: null, status: rootStatus };
  cache.instance_add(root);
  cache.topologyLoaded_mark(id);
}

const item = (name: string, type: VFSItem['type'] = 'file'): VFSItem => ({ name, type, size: 1, owner: 'chris', date: '' } as VFSItem);
const tags = (pairs: Record<string, string>): DicomTagSet => ({
  tags: Object.entries(pairs).map(([name, value]) => ({ tag: '(0000,0000)', name, vr: 'CS', value, group: 'other', phi: false })) as DicomTagSet['tags'],
});

/** A fake IO over a folder tree, recording every list and header read. */
function io_of(tree: Record<string, VFSItem[] | 'refused'>, headers: Record<string, DicomTagSet | null> = {}): DataFactsIO & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    outputPath: async (instanceID: number): Promise<string | null> => `/out/${instanceID}`,
    list: async (path: string): Promise<VFSItem[] | null | 'refused'> => { reads.push(`list ${path}`); return tree[path] ?? null; },
    header: async (path: string): Promise<DicomTagSet | null> => { reads.push(`header ${path}`); return headers[path] ?? null; },
  };
}

beforeEach(() => cache.cache_clear());

describe('feedDataFacts_read pins', () => {
  it('gives up when folders nest deeper than it looks, listing each level once', async () => {
    feed_add(1);
    const io = io_of({
      '/out/10': [item('a', 'dir')],
      '/out/10/a': [item('b', 'dir'), item('.hid', 'dir')],
      '/out/10/a/b': [item('c', 'dir')],
      '/out/10/a/b/c': [item('d', 'dir')],
    });
    // The output path carries a trailing slash here, which the walk drops.
    io.outputPath = async (): Promise<string | null> => '/out/10/';
    expect(await feedDataFacts_read(1, io)).toEqual({ format: 'unknown', reason: 'no data file within 3 folders of its first job\'s output' });
    expect(io.reads).toEqual(['list /out/10', 'list /out/10/a', 'list /out/10/a/b', 'list /out/10/a/b/c']);
  });

  it('records a feed whose topology holds no root job as having no jobs', async () => {
    cache.feed_add(feed(1));
    cache.topologyLoaded_mark(1);
    expect(await feedDataFacts_read(1, io_of({}))).toEqual({ format: 'unknown', reason: 'the feed has no jobs' });
  });

  it('leaves a root whose status is not yet observed for later', async () => {
    feed_add(7, null);
    const io = io_of({});
    expect(await feedDataFacts_read(7, io)).toBeNull();
    expect(io.reads).toEqual([]);
  });

  it('records DICOM without a modality or description when the header holds them blank', async () => {
    feed_add(1);
    const io = io_of({ '/out/10': [item('IM1')] }, { '/out/10/IM1': tags({ Modality: '  ', SeriesDescription: '' }) });
    expect(await feedDataFacts_read(1, io)).toEqual({ format: 'dicom' });
  });

  it('records a modality alone when the description is absent', async () => {
    feed_add(1);
    const io = io_of({ '/out/10': [item('x.dcm')] }, { '/out/10/x.dcm': tags({ Modality: 'MR' }) });
    expect(await feedDataFacts_read(1, io)).toEqual({ format: 'dicom', modality: 'MR' });
  });

  it('names a non-DICOM format found through a link, and takes the first of several plain files in numeric order', async () => {
    feed_add(1);
    feed_add(2);
    const link = { ...item('vol.mgz', 'link'), target: '/home/u/vol.mgz' } as VFSItem;
    const io = io_of(
      { '/out/10': [link], '/out/20': [item('f10'), item('f9'), item('f2'), item('f1')] },
      { '/out/20/f2': tags({ Modality: 'CT' }) },
    );
    expect(await feedDataFacts_read(1, io)).toEqual({ format: 'mgz' });
    expect(await feedDataFacts_read(2, io)).toEqual({ format: 'dicom', modality: 'CT' });
    expect(io.reads.filter((read: string): boolean => read.startsWith('header'))).toEqual(['header /out/20/f1', 'header /out/20/f2']);
  });

  it('reads the lowest-numbered of several roots, and knows nothing when it has no output', async () => {
    cache.feed_add(feed(3));
    cache.instance_add({ id: 32, feedID: 3, parentID: null, pluginName: 'pl-b', params: null, status: 'finishedWithError' });
    cache.instance_add({ id: 31, feedID: 3, parentID: null, pluginName: 'pl-a', params: null, status: 'finishedSuccessfully' });
    cache.topologyLoaded_mark(3);
    const io = io_of({});
    const outputs: number[] = [];
    io.outputPath = async (instanceID: number): Promise<string | null> => { outputs.push(instanceID); return null; };
    expect(await feedDataFacts_read(3, io)).toBeNull();
    expect(outputs).toEqual([31]);
    expect(io.reads).toEqual([]);
  });

  it('reads a series record when the IO has one, and the header when the record is null', async () => {
    feed_add(1);
    const io = io_of({ '/out/10': [item('a.dcm')] }, { '/out/10/a.dcm': tags({ Modality: 'PT' }) });
    const asked: string[] = [];
    io.series = async (path: string) => { asked.push(path); return null; };
    expect(await feedDataFacts_read(1, io)).toEqual({ format: 'dicom', modality: 'PT' });
    expect(asked).toEqual(['/out/10/a.dcm']);
  });
});
