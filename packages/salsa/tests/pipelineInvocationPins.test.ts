/**
 * @file Branch pins for the hosted parameter type check: every type word a
 * registered definition may carry, in any case, against every kind of
 * value a binding may give; a type word the check does not know (an
 * object's own property names among them) accepts nothing but an absent
 * value.
 *
 * @module
 */
import { pipelineInvocation_prepare } from '../src/pipelines/invocation';

/** Whether a command-line binding of `value` to a parameter of `type` is taken. */
function binding_isTaken(type: string, value: unknown): boolean {
  return pipelineInvocation_prepare({
    manifest: {
      pipelineID: 27,
      name: 'typed',
      rootIDs: [10],
      nodes: [{
        pipingID: 10, title: 'root', pluginName: 'pl-root', pluginVersion: '1',
        parentID: null, computeResourceName: 'host', parameterDefaults: [],
        parameterDefinitions: [{ name: 'p', type, optional: true }],
      }],
    },
    cliBindings: [{ node: 'root', field: 'p', value }],
  }).ok;
}

const VALUES: readonly unknown[] = [3, 1.5, Number.POSITIVE_INFINITY, true, 'x', null, undefined];

describe('parameter type check pins', () => {
  it.each([
    ['integer', [true, false, false, false, false, true, true]],
    ['int', [true, false, false, false, false, true, true]],
    ['INTEGER', [true, false, false, false, false, true, true]],
    ['float', [true, true, false, false, false, true, true]],
    ['Number', [true, true, false, false, false, true, true]],
    ['boolean', [false, false, false, true, false, true, true]],
    ['bool', [false, false, false, true, false, true, true]],
    ['str', [false, false, false, false, true, true, true]],
    ['string', [false, false, false, false, true, true, true]],
    ['path', [false, false, false, false, true, true, true]],
    ['unextpath', [false, false, false, false, true, true, true]],
    ['constructor', [false, false, false, false, false, true, true]],
    ['__proto__', [false, false, false, false, false, true, true]],
    ['toString', [false, false, false, false, false, true, true]],
    ['hasOwnProperty', [false, false, false, false, false, true, true]],
    ['list', [false, false, false, false, false, true, true]],
  ])('type %s takes %j of 3, 1.5, Infinity, true, x, null, undefined', (type: string, taken: boolean[]) => {
    expect(VALUES.map((value: unknown): boolean => binding_isTaken(type, value))).toEqual(taken);
  });

  it('takes any value for a parameter with no definitions, when its default names it', () => {
    const result = pipelineInvocation_prepare({
      manifest: {
        pipelineID: 27,
        name: 'untyped',
        rootIDs: [10],
        nodes: [{
          pipingID: 10, title: 'root', pluginName: 'pl-root', pluginVersion: '1',
          parentID: null, computeResourceName: 'host', parameterDefaults: [{ name: 'p', value: 1 }],
        }],
      },
      cliBindings: [{ node: 'root', field: 'p', value: 'anything' }],
    });
    expect(result.ok).toBe(true);
  });
});
