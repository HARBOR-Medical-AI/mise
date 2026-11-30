/**
 * @file CUBE's listings served as real SDK pages, for tests that run salsa's own paging.
 *
 * Each listing of a folder is a real chrisapi `ListResource` per page (a
 * `next` link and, where a case needs it, a count) behind cumin's own
 * resource walk; only CUBE's answers are stand-ins. A page's `getItem`
 * throws: nothing may look a row up in the last page it loaded.
 *
 * Key components:
 * - Rows, Paged: a listing's rows, and its pages with the count each reports.
 * - href_of: the address CUBE gives a row of a kind.
 * - CubePages: what a case's CUBE holds, served to the memo's context lookup,
 *   to a proof's fresh look at a folder, and to a folder opened by its id.
 *
 * @module
 */

import { ListResource } from '@fnndsc/chrisapi';
import { ChRISResource, type FilteredResourceData, type FolderAsset, type FolderOpening, type FreshFolder } from '@fnndsc/cumin';

/** A listing's rows. */
export type Rows = Array<Record<string, unknown>>;

/** One listing served in pages, the count each page reports (none, when absent), and a page that fails. */
export interface Paged { pages: Rows[]; total?: number; failAt?: number }

/** The address CUBE gives a row of a kind. */
export function href_of(kind: string, id: unknown): string {
  return `https://cube/api/v1/${kind}/${String(id)}/`;
}

/** One page as the SDK holds it: a real `ListResource`, whose getters read its items, its `next` link and its count. */
function page_make(kind: string, rows: Rows, more: boolean, total?: number): ListResource {
  const list: ListResource = Object.create(ListResource.prototype) as ListResource;
  Object.defineProperties(list, {
    collection: {
      value: {
        links: more ? [{ rel: 'next', href: 'https://cube/api/v1/next/' }] : [],
        items: rows.map((row: Record<string, unknown>) => ({
          // A row may name its own address (`@href`); it is no field of the row.
          data: Object.entries(row).filter(([name]: [string, unknown]) => name !== '@href').map(([name, value]: [string, unknown]) => ({ name, value })),
          href: typeof row['@href'] === 'string' ? row['@href'] : href_of(kind, row.id),
          links: [],
        })),
        ...(total === undefined ? {} : { total }),
      },
    },
    getItems: { value: (): unknown[] => rows.map(() => ({})) },
    getItem: { value: (): never => { throw new Error('a row was looked up in a loaded page'); } },
  });
  return list;
}

/** cumin's own resource over a listing served in pages. */
export function resource_make(kind: string, paged: Paged): ChRISResource {
  const resource: ChRISResource = new ChRISResource();
  resource.resourceName = kind;
  resource.binding_applyGet({}, (async (params: { offset?: number }) => {
    let passed: number = 0;
    for (let index: number = 0; index < paged.pages.length; index++) {
      const rows: Rows = paged.pages[index] ?? [];
      if (passed === (params.offset ?? 0)) {
        if (paged.failAt === index) throw new Error('500 Internal Server Error');
        return page_make(kind, rows, index < paged.pages.length - 1, paged.total);
      }
      passed += rows.length;
    }
    return page_make(kind, [], false, paged.total);
  }) as never);
  return resource;
}

/** The folders above every case's: /home, and /home/ada in it. */
export const ABOVE: Record<string, Paged> = { 'dirs /': { pages: [[{ id: 1, path: 'home' }]] }, 'dirs /home': { pages: [[{ id: 2, path: 'home/ada' }]] } };

/** The contexts cumin builds for a folder's three listings, by the listing each is. */
const CONTEXTS: Record<string, string> = { ChRISDirsContext: 'dirs', ChRISFilesContext: 'files', ChRISLinksContext: 'links' };

/**
 * What a case's CUBE holds: each listing keyed `<dirs|files|links> <folder>`
 * over {@link ABOVE}, and the folders it has none for. A listing not named
 * holds nothing and answers in full. The memo's lookup and a fresh one find
 * the same. A folder opened by its id reads `<asset> #<id>` where a case
 * names one (the folder at a path since replaced), else the listing at the
 * path a `dirs` row gives that id.
 */
export class CubePages {
  /** Each listing, keyed `<asset> <folder>`. */
  answers: Record<string, Paged> = ABOVE;

  /** The folders CUBE has no context for. */
  missing: string[] = [];

  /** Serves a case's listings, over {@link ABOVE}. */
  serve(named: Record<string, Paged>, missing: string[] = []): void {
    this.answers = { ...ABOVE, ...named };
    this.missing = missing;
  }

  /** The memo's context for one folder's listing, as `objContext_create` builds it; null for a folder CUBE has none for. */
  context_create = async (context: string, where: string): Promise<{ asset: ChRISResource } | null> => {
    const folder: string = where.replace(/^folder:/, '');
    if (this.missing.includes(folder)) return null;
    const kind: string = CONTEXTS[context] ?? 'files';
    return { asset: resource_make(kind, this.answers[`${kind} ${folder}`] ?? { pages: [[]] }) };
  };

  /** The path a `dirs` row gives a folder's id, or null when none does. */
  private folderPath_find(id: number): string | null {
    for (const [key, paged] of Object.entries(this.answers)) {
      if (!key.startsWith('dirs ')) continue;
      const row: Record<string, unknown> | undefined = paged.pages.flat().find((one: Record<string, unknown>): boolean => one.id === id);
      if (row !== undefined) return `/${String(row.path)}`;
    }
    return null;
  }

  /** A folder opened by its id, as a copy's walk opens one a whole listing named: its listings walked whole by cumin's own walk. */
  byId_open = (id: number): FreshFolder => ({
    id,
    listing_readWhole: async (asset: FolderAsset): Promise<FilteredResourceData> => {
      const paged: Paged = this.answers[`${asset} #${String(id)}`] ?? this.answers[`${asset} ${String(this.folderPath_find(id))}`] ?? { pages: [[]] };
      return resource_make(asset, paged).resources_getWhole(undefined, { hrefs: true });
    },
  });

  /** The folder at a path found fresh, as a proof bound to an act finds it: its listings walked whole by cumin's own walk. */
  fresh_open = async (folderPath: string): Promise<FolderOpening> => {
    if (this.missing.includes(folderPath)) return { kind: 'missing' };
    return {
      kind: 'found',
      folder: {
        id: 900,
        listing_readWhole: async (asset: FolderAsset): Promise<FilteredResourceData> => resource_make(asset, this.answers[`${asset} ${folderPath}`] ?? { pages: [[]] }).resources_getWhole(undefined, { hrefs: true }),
      },
    };
  };
}
