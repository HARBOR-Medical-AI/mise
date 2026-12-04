/**
 * @file fond: the neutral base under mise's engine and session host.
 *
 * The pieces every layer needs, whatever the backend, so a layer that is not
 * about CUBE can use them without loading CUBE's client. fond depends on
 * nothing in `@fnndsc` (docs/backend-neutral.adoc, held by
 * `npm run lint:fond`).
 *
 * @module
 */
export * from './result.js';
export * from './errorStack.js';
export * from './hostPlace.js';
export { home_expand, xdgDir_resolve, type XdgKind } from './homePath.js';
export { recordFile_write, recordFile_writeAsync, type RecordWrite, type RecordWriteOptions } from './recordFile.js';
// The capabilities seam (placedCapabilities_set) is a test's, imported from the module itself, never the index.
export { PUBLICATION_UNCONFIRMED, UnconfirmedPublication, publication_isUnconfirmed } from './publication.js';
export { aclListing_inheritableAllow, localPath_kind, operatorFile_place, operatorFolder_place, PART_PREFIX, placed_child, placed_isOwn, placed_parent, placedFile_write, placedFolder_make, type LocalKind, type PlacedCapabilities, type PlacedOk, type PlacedPath, type PlacedRefusal, type PlacedWrite, type Placing } from './placedPath.js';
export * from './vfs/provider.js';
export * from './vfs/sort.js';
export * from './vfs/dispatcher.js';
export * from './vfs/render.js';
export * from './vfs/fsViews.js';
export * from './vfs/outcome.js';
export * from './vfs/naming.js';
export * from './vfs/memory.js';
export * from './vfs/contract.js';
