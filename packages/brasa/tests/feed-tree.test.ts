import { describe, it, expect } from '@jest/globals';
import { feedTree_render } from '../src/builtins/res/feed.tree.render.js';
import { diagramTree_walk } from '../src/builtins/res/diagram.tree.js';
import type { FeedGraph } from '@fnndsc/salsa';
import { ansi_strip } from '@fnndsc/menu';


function graph_fixture(): FeedGraph {
  return {
    feedID: 5, title: 'brain', feedStatus: 'finishedSuccessfully',
    total: 4, shown: 4, truncated: false, rootIDs: [10],
    nodes: [
      { id: 10, pluginName: 'pl-root', parentID: null, signature: 'a', joinParentIDs: [], status: 'finishedSuccessfully' },
      { id: 11, pluginName: 'pl-a', parentID: 10, signature: 'b', joinParentIDs: [], status: 'started' },
      { id: 12, pluginName: 'pl-b', parentID: 10, signature: 'c', joinParentIDs: [], status: 'finishedWithError' },
      { id: 13, pluginName: 'pl-ts', parentID: 12, signature: 'd', joinParentIDs: [11], status: 'finishedSuccessfully' },
    ],
  };
}

describe('feedTree_render', () => {
  it('renders the annotated anchor tree with a join overlay', () => {
    const out = ansi_strip(feedTree_render(graph_fixture(), undefined, 0).rendered);
    expect(out).toContain('feed 5');
    expect(out).toContain('"brain"');
    expect(out).toContain('pl-root_10');
    expect(out).toContain('├─ pl-a_11');
    expect(out).toContain('└─ pl-b_12');
    expect(out).toContain('⋈ joins 11'); // ts node's extra parent, annotated
  });

  it('scopes to a subtree with focus', () => {
    const out = ansi_strip(feedTree_render(graph_fixture(), 12, 0).rendered);
    expect(out).toContain('pl-b_12');
    expect(out).toContain('pl-ts_13');
    expect(out).not.toContain('pl-root_10');
  });

  it('truncates at maxNodes and notes it', () => {
    const r = feedTree_render(graph_fixture(), undefined, 2);
    expect(r.shown).toBe(2);
    expect(r.truncated).toBe(true);
    expect(ansi_strip(r.rendered)).toContain('showing 2');
  });

  it('does not truncate when maxNodes is 0 (unlimited)', () => {
    const r = feedTree_render(graph_fixture(), undefined, 0);
    expect(r.shown).toBe(4);
    expect(r.truncated).toBe(false);
  });

  it('returns an error when the focus node is absent', () => {
    const r = feedTree_render(graph_fixture(), 4242, 0);
    expect(r.error).toContain('not in feed');
    expect(r.rendered).toBe('');
  });
});

function fanout_fixture(): FeedGraph {
  const nodes = [{ id: 1, pluginName: 'pl-root', parentID: null, signature: 'r', joinParentIDs: [], status: 'finishedSuccessfully' }];
  for (let i = 0; i < 5; i++) {
    const status = i === 0 ? 'finishedWithError' : i === 1 ? 'started' : 'finishedSuccessfully';
    nodes.push({ id: 100 + i, pluginName: 'pl-dcm2niix', parentID: 1, signature: 'A', joinParentIDs: [], status });
  }
  return { feedID: 7, title: 'fan', feedStatus: 'finishedWithError', total: nodes.length, shown: nodes.length, truncated: false, rootIDs: [1], nodes } as FeedGraph;
}

describe('feedTree_render collapse', () => {
  it('collapses isomorphic siblings into a ×N group with bar, counts, and anomaly ids', () => {
    const out = ansi_strip(feedTree_render(fanout_fixture(), undefined, 0).rendered);
    expect(out).toContain('pl-dcm2niix ×5');
    expect(out).toContain('█');            // status bar
    expect(out).toContain('3✓');           // done count
    expect(out).toContain('1✗');           // error count
    expect(out).toContain('⚠ 100');        // errored member id surfaced (error first)
    expect(out).toMatch(/[╞╘]═/);          // double-line gutter for the group
    expect(out).not.toContain('pl-dcm2niix_101'); // individual members not drawn
  });

  it('flat mode draws every node and labels the header', () => {
    const out = ansi_strip(feedTree_render(fanout_fixture(), undefined, 0, true).rendered);
    expect(out).toContain('[flat]');
    expect(out).toContain('pl-dcm2niix_100');
    expect(out).toContain('pl-dcm2niix_104');
    expect(out).not.toContain('×5');
  });

  it('draws a non-last grouped sibling with ╞═ and a bare hasJoin marker without joinParentIDs', () => {
    const walk = diagramTree_walk([
      {
        memberIDs: [1],
        pluginName: 'pl-root',
        functionName: 'pl-root',
        signalName: 'root',
        label: 'pl-root_1',
        multiplicity: 1,
        hasJoin: false,
        joinParentIDs: [],
        arguments: [],
        children: [
          {
            memberIDs: [2, 3],
            pluginName: 'pl-group',
            functionName: 'pl-group',
            signalName: 'group',
            label: 'pl-group ×2',
            multiplicity: 2,
            hasJoin: true,
            joinParentIDs: [],
            arguments: [],
            children: [],
          },
          {
            memberIDs: [4],
            pluginName: 'pl-tail',
            functionName: 'pl-tail',
            signalName: 'tail',
            label: 'pl-tail_4',
            multiplicity: 1,
            hasJoin: false,
            joinParentIDs: [],
            arguments: [],
            children: [],
          },
        ],
      },
    ], 0);
    expect(ansi_strip(walk.rendered)).toContain('╞═ pl-group ×2  ⋈');
  });
});
