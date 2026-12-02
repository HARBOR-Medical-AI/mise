/**
 * @file The files pane's face: what the owners it holds (a file opened in
 * place of the listing, the cards and their previews, the columns) read of
 * it, live, and do on it. Each read is a getter over the panel's own field
 * at the moment it is read, never a copy; each act is the panel's own
 * method. Two fields are written through it, each by name: `contentShown`
 * and `contentRelease` (a file opened stands in place of the listing).
 *
 * Key components:
 * - `FilesFace`: what an owner may read and do.
 *
 * Typical usage:
 * ```ts
 * const cards: FileCards = new FileCards(face);
 * ```
 *
 * Dependencies: the panel builds its face (`FilesPanel`), the owners take it.
 *
 * @module
 */
import type { FilesView, PreviewProvider, FileAction } from './entries.js';

/**
 * What the files pane's owners read of it and do on it.
 *
 * @example
 * ```ts
 * private readonly face: FilesFace = FilesPanel.face_make(this);
 * ```
 */
export interface FilesFace {
  /** The screen's action_send. */
  readonly action_send: (action: FileAction) => void;
  /** The screen's container. */
  readonly container: HTMLElement;
  /** Releases whatever the current content view mounted (a diagram scene). */
  contentRelease: (() => void) | null;
  /** Runs the shown view's release, with the screen as its receiver. */
  contentRelease_run(): void;
  /** The screen's own content_show, which a screen may override. */
  content_show(path: string, content: string, raw?: boolean, rendered?: boolean): void;
  /** True while one file's content stands in place of the listing. */
  contentShown: boolean;
  /** The screen's denied. */
  readonly denied: Set<string>;
  /** The screen's diagram_declare. */
  readonly diagram_declare: (on: boolean) => void;
  /** Returns from a content view to the most recent listing. */
  readonly listing_restore: () => void;
  /** What previews fetch through, when the surface offers it. */
  readonly preview: PreviewProvider | null;
  /** How the listing is projected: rows on the grid, cards, or previews. */
  readonly viewMode: FilesView;
}
