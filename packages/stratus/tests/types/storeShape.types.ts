/**
 * @file Type checks the package's tests hold, compiled by `tsc` before the
 * suites run (`npm test`): jest compiles each file alone and checks no
 * types, so a contract only the compiler sees is held here.
 *
 * A cluster store is taken by its shape: an object holding the store's
 * public members alone is a store, for the backend's option as for any
 * caller. A member the public type does not show (a protected or private
 * one) would make the class nominal and refuse such an object.
 */
import type { StratusBackendOptions } from '../../src/backend.js';
import type { ClusterStore } from '../../src/cluster/state.js';

/** A store held to the cluster store's public members and nothing else. */
declare const structural: Pick<ClusterStore, keyof ClusterStore>;

/** The backend's option takes it. */
export const storeOption: StratusBackendOptions['store'] = structural;

/** So does a store's own type. */
export const store: ClusterStore = structural;
