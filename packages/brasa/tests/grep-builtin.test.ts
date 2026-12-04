/**
 * @file grep (#1100): grep's flags with grep's meanings; over a numbered
 * listing it keeps rows with their parents, matched groups whole, and the
 * handles they wore; text is the system grep's, and another flag is refused
 * by the parser.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { ansi_strip } from '@fnndsc/menu';
import { words_run } from './support/words.js';

jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => '/home/chris' },
}));
jest.unstable_mockModule('../src/builtins/res/gather.store.js', () => ({
  cohort_read: async (): Promise<unknown> => ({ version: 1, name: null, feed: null, series: [] }),
}));

const { answer_note, answer_get, answerHandles_get, answer_forget } = await import('../src/session/answer.js');
const { answerAdapters_register } = await import('../src/session/answerAdapters.js');
const { chrisReferences, chrisAnswerKinds, chrisVerbTakes } = await import('../src/chris/references.js');
(await import('../src/core/backend.js')).backend_install({ id: 'chris', session: {} as never, references: chrisReferences, answerKinds: chrisAnswerKinds, verbTakes: chrisVerbTakes });
const { grepCommand, grepMatcher_build } = await import('../src/builtins/sys/grep.js');
const grep_words = words_run(grepCommand);
const { commandLine_parse } = await import('../src/core/commandParse.js');
const { listingIn_set } = await import('../src/core/listing.js');
answerAdapters_register();

const series = (study: string, n: number, description: string) => ({ seriesUID: `u${n}`, description, modality: 'MR', fileCount: n * 10, vfsPath: `/q/${study}/se${n}` });
const answer = {
  queryId: 1, vfsPath: '/q', pacsName: 'P', expression: 'PatientID:1',
  studies: [
    { description: 'MR Brain', patientName: 'X', patientId: '1', date: '20240101', modalities: 'MR', accession: '', vfsPath: '/q/st1',
      series: [series('st1', 1, 'T1 SAG'), series('st1', 2, 'T2 FLAIR'), series('st1', 3, 'T1 GADAVIST')] },
    { description: 'CT Head', patientName: 'X', patientId: '1', date: '20240202', modalities: 'CT', accession: '', vfsPath: '/q/st2',
      series: [series('st2', 4, 'AXIAL')] },
  ],
};

beforeEach(() => { answer_forget(); listingIn_set(null); process.exitCode = 0; });

/** The words as a literal line. */
const words = (args: string[]) => args.map((value: string) => ({ value, globPattern: value, pathnameExpansion: false, pathnameExpanded: false }));
/** What a line asks, as the declaration hands it on. */
const ask = (patterns: string[], flags: Partial<{ insensitive: boolean; invert: boolean; word: boolean; extended: boolean; fixed: boolean; count: boolean }> = {}) => ({
  insensitive: false, invert: false, word: false, extended: false, fixed: false, count: false, patterns, ...flags,
});

describe('grep arguments', () => {
  it('takes grep\'s own flags, clustered or long, and -e patterns', async () => {
    const vi = await commandLine_parse(grepCommand, words(['-vi', 't1']));
    expect(vi.ok && vi.args).toMatchObject({ options: { invert: true, insensitive: true }, operands: { pattern: 't1' } });
    const e = await commandLine_parse(grepCommand, words(['--ignore-case', '-e', 'a', '-eb', '--regexp=c']));
    expect(e.ok && e.args).toMatchObject({ options: { insensitive: true, regexp: ['a', 'b', 'c'] } });
    const cluster = await commandLine_parse(grepCommand, words(['-wEFc', 'x']));
    expect(cluster.ok && cluster.args).toMatchObject({ options: { word: true, extended: true, fixed: true, count: true } });
  });

  it('refuses another flag in the parser\'s words, before it runs', async () => {
    const short = await grep_words(['-Q', 'x']);
    expect(short.status).toBe('error');
    expect(ansi_strip(short.renderedErr ?? '')).toContain("grep: invalid option -- 'Q'; usage: grep");
    expect(process.exitCode).toBe(1);
    expect(ansi_strip((await grep_words(['--nosuch', 'x'])).renderedErr ?? '')).toContain("grep: unrecognized option '--nosuch'; usage: grep");
  });

  it('reads -- as the end of the options: a pattern may start with a dash', async () => {
    const dashed = await commandLine_parse(grepCommand, words(['--', '-v']));
    expect(dashed.ok && dashed.args).toMatchObject({ options: { invert: false }, operands: { pattern: '-v', files: [] } });
  });

  it('reads a basic regex as grep does: \\| alternates, a bare | is literal', () => {
    const basic = grepMatcher_build(ask(['t1\\|t2']));
    expect(typeof basic === 'function' && basic('a t2 b')).toBe(true);
    const literal = grepMatcher_build(ask(['a|b']));
    expect(typeof literal === 'function' && literal('a|b') && !literal('a')).toBe(true);
    const word = grepMatcher_build(ask(['T1'], { word: true }));
    expect(typeof word === 'function' && word('T1 SAG') && !word('T1C')).toBe(true);
    expect(grepMatcher_build(ask(['('], { extended: true }))).toHaveProperty('refused');
  });
});

describe('grep over a numbered listing', () => {
  it('keeps matching series with their study and patient, and their original handles', async () => {
    listingIn_set({ kind: 'pacs.query', data: answer });
    const envelope = await grep_words(['-i', 't1']);
    const text: string = ansi_strip(envelope.rendered);
    expect(text).toMatch(/@SER1 +T1 SAG/);
    expect(text).toMatch(/@SER3 +T1 GADAVIST/);
    expect(text).not.toMatch(/T2 FLAIR|AXIAL|CT Head/);
    expect(text).toContain('2 of 4 series kept');
    expect(text).toContain('numbered: @PAT1, @STD1, @SER1,3');
    answer_note(envelope.model?.kind as string, envelope.model?.data, 'query | grep -i t1');
    expect(answerHandles_get().filter((one) => one.kind === 'SER').map((one) => one.ordinal)).toEqual([1, 3]);
  });

  it('keeps a matched group whole, and -v drops a matched group with all its rows', async () => {
    listingIn_set({ kind: 'pacs.query', data: answer });
    expect(ansi_strip((await grep_words(['-i', 'brain'])).rendered)).toContain('3 of 4 series kept');
    listingIn_set({ kind: 'pacs.query', data: answer });
    const dropped: string = ansi_strip((await grep_words(['-vi', 'brain'])).rendered);
    expect(dropped).toContain('1 of 4 series kept');
    expect(dropped).toMatch(/@SER4 +AXIAL/);

    // Direct listingRows_grep pin for a row without text (falls back to label) and a childless root group under -v
    const { listingRows_grep } = await import('../src/builtins/sys/grep.js');
    const customRows = [
      { kind: 'PAT', values: ['/p1'], label: 'LabelOnly' },
      { kind: 'PAT', values: ['/p2'], label: 'OtherGroup', text: 'OtherText' },
    ];
    expect(listingRows_grep(customRows, (t: string) => t.includes('LabelOnly'), true)).toEqual([customRows[1]]);
  });

  it('filters the held listing when nothing is piped, and -c counts without changing it', async () => {
    answer_note('pacs.query', answer, 'query PatientID:1');
    expect((await grep_words(['-c', '-i', 't1'])).rendered).toBe('2\n');
    expect(answer_get()?.source).toBe('query PatientID:1');
    const kept = await grep_words(['-i', 'flair']);
    expect(ansi_strip(kept.rendered)).toContain('PACS answer: query PatientID:1');
    expect(kept.model?.kind).toBe('pacs.query');
  });

  it('says so when nothing matched, as grep does (exit 1)', async () => {
    listingIn_set({ kind: 'pacs.query', data: answer });
    expect(ansi_strip((await grep_words(['zzz'])).rendered)).toContain('0 of 4 series kept');
    expect(process.exitCode).toBe(1);
  });

  it('refuses with nothing to filter, or no pattern', async () => {
    expect((await grep_words(['x'])).status).toBe('error');
    listingIn_set({ kind: 'pacs.query', data: answer });
    expect((await grep_words(['-i'])).status).toBe('error');
  });
});

describe('grep on text', () => {
  it('filters lines itself where the surface has no system grep, with the same flags', async () => {
    const { stdin_set } = await import('../src/builtins/games/stdin.js');
    stdin_set('alpha\nBeta\ngamma\n');
    expect((await grep_words(['-i', 'b'])).rendered).toBe('Beta\n');
    stdin_set('alpha\nBeta\ngamma\n');
    expect((await grep_words(['-vc', 'a'])).rendered).toBe('0\n');
  });

  it('numbers lines (-n), keeps only the matching parts (-o), names the pipe (-l)', async () => {
    const { stdin_set } = await import('../src/builtins/games/stdin.js');
    stdin_set('a\nb\nc\n');
    expect((await grep_words(['--line-number', 'b'])).rendered).toBe('2:b\n');
    stdin_set('hello all\nnone\n');
    expect((await grep_words(['-o', 'l\\+'])).rendered).toBe('ll\nll\n');
    stdin_set('hello\n');
    expect((await grep_words(['-o', 'l*'])).rendered).toBe('ll\n');
    stdin_set('hello\n');
    expect((await grep_words(['-vo', 'z'])).rendered).toBe('');
    stdin_set('a\nb\n');
    expect((await grep_words(['-l', 'b'])).rendered).toBe('(standard input)\n');
    stdin_set('a\nb\n');
    expect((await grep_words(['-h', 'b'])).rendered).toBe('b\n');
  });

  it('shows context as GNU does: -A, -B, -C, -- between groups apart, - after a context line\'s number', async () => {
    const { stdin_set } = await import('../src/builtins/games/stdin.js');
    const six: string = 'a\nb\nc\nd\ne\nf\n';
    stdin_set(six);
    expect((await grep_words(['-A', '1', '-e', 'b', '-e', 'e'])).rendered).toBe('b\nc\n--\ne\nf\n');
    stdin_set(six);
    expect((await grep_words(['-n', '--before-context=1', '-e', 'b', '-e', 'e'])).rendered).toBe('1-a\n2:b\n--\n4-d\n5:e\n');
    stdin_set(six);
    expect((await grep_words(['-C', '1', '-e', 'b', '-e', 'd'])).rendered).toBe('a\nb\nc\nd\ne\n');
    expect(ansi_strip((await grep_words(['-A', 'x', 'b'])).renderedErr ?? '')).toContain("invalid argument 'x' for '--after-context'");
  });
});

describe('grep over a listing refuses what a listing has no use for', () => {
  it('says each flag by name, in one line, exit 1', async () => {
    for (const [flags, words] of [
      [['-o'], 'grep -o: a listing keeps whole rows'],
      [['-n'], 'grep -n: a listing\'s rows wear their handles'],
      [['-l'], 'grep -l: a listing is not files'],
      [['-h'], 'grep -h: a listing has no file names'],
      [['-r'], 'grep -r: a listing is not a folder to walk'],
      [['-A', '1'], 'grep -A: a listing keeps a row with its group'],
      [['-B', '1'], 'grep -B: '],
      [['-C', '1'], 'grep -C: '],
    ] as Array<[string[], string]>) {
      listingIn_set({ kind: 'pacs.query', data: answer });
      process.exitCode = 0;
      const refused = await grep_words([...flags, 't1']);
      expect(refused.status).toBe('error');
      expect(refused.renderedErr).toContain(words);
      expect(process.exitCode).toBe(1);
    }
  });

  it('refuses them for the held listing too, and still counts with -c', async () => {
    answer_note('pacs.query', answer, 'query PatientID:1');
    expect((await grep_words(['-C', '1', 't1'])).renderedErr).toContain('grep -C: ');
    expect((await grep_words(['-ci', 't1'])).rendered).toBe('2\n');
  });
});
