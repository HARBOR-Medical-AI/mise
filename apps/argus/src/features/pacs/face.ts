/**
 * @file The PACS pane's face: what the owners it holds (its listing levels,
 * its pulls and badges, its server strip, its verbs over what is shown, its
 * receipts) read of it, live, and do on it. Each read is a getter over the
 * panel's own field at the moment it is read, never a copy; each act is the
 * panel's own method. A field written through it is written by name.
 *
 * Key components:
 * - `PacsFace`: what an owner may read and do.
 *
 * Typical usage:
 * ```ts
 * const strip: PacsServers = new PacsServers(face);
 * ```
 *
 * Dependencies: the panel builds its face (`PacsPanel`), the owners take it.
 *
 * @module
 */
import type { PacsQueryModel, PacsServer } from '@fnndsc/menu';

import type { OwnedAnswer, Submission } from './answer.js';
import type { PacsBadges } from './badges.js';
import type { PacsPanelHandlers } from './panel.js';
import type { PaneQuery } from './paneQuery.js';
import type { FolderLight, LevelTrack, PatientRow } from './series.js';
import type { PacsShownActs } from './shownActs.js';
import type { PacsColumns } from './traits.js';
import type { Listing } from '../roster/listing.js';

/**
 * What the PACS pane's owners read of it and do on it.
 *
 * @example
 * ```ts
 * private readonly face: PacsFace = PacsPanel.face_make(this);
 * ```
 */
export interface PacsFace {
  /** Whether the answer on stage came from a stored query. */
  readonly anon: boolean;
  /** The screen's answerOwner_set. */
  readonly answerOwner_set: (owned: OwnedAnswer | null) => void;
  /** The screen's answerQuery_pin. */
  readonly answerQuery_pin: () => PaneQuery | null;
  /** The question that answered what is on stage, as this pane sent it; null when it came from elsewhere. */
  readonly answered: PaneQuery | null;
  /** The submission whose answer is on stage; null when it came from elsewhere. */
  readonly answeredId: number | null;
  /** The screen's PacsBadges. */
  readonly badges: PacsBadges;
  /** The identifiers currently chosen. Empty means the session's own. */
  readonly chosen: Set<string>;
  /** The screen's PacsColumns. */
  readonly columns: PacsColumns;
  /** The screen's commandOption_set. */
  readonly commandOption_set: (name: string, value: true | undefined) => void;
  /** Regenerates the editable command line from the form's filled terms. */
  readonly command_regenerate: () => void;
  /** The export whose end the pane will say; null when none is out. */
  exportId: number | null;
  /** The screen's handlers. */
  readonly handlers: PacsPanelHandlers;
  /** The three levels, declared once into the listing façade. */
  readonly listing: Listing<PatientRow>;
  /** The screen's litFolders. */
  readonly litFolders: Map<string, FolderLight>;
  /** The screen's model. */
  model: PacsQueryModel | null;
  /** Each patient's progress mount and the series it sums over. */
  readonly patientTracks: Map<string, LevelTrack>;
  /** The screen's provenance. */
  readonly provenance: HTMLElement;
  /** The screen's query_submit. */
  readonly query_submit: (kind: Submission['kind'], query: PaneQuery, source: number | null) => void;
  /** The screen's replayed. */
  replayed: boolean;
  /** The screen's results_repaint. */
  readonly results_repaint: () => void;
  /** The screen's root. */
  readonly root: HTMLElement;
  /** QUERY, or RE-QUERY while a replayed answer is on stage. */
  readonly run: HTMLElement;
  /** The screen's selected_refresh. */
  readonly selected_refresh: () => void;
  /** The cell that reads which servers are chosen, and unfolds the strip. */
  readonly serverCell: HTMLElement;
  /** The strip of server segments, one per registered PACS. */
  readonly serverStrip: HTMLElement;
  /** Every registered server, once the session has been asked. */
  servers: ReadonlyArray<PacsServer>;
  /** The screen's PacsShownActs. */
  readonly shownActs: PacsShownActs;
  /** Each study's progress mount and the series it sums over. */
  readonly studyTracks: Map<string, LevelTrack>;
  /** The screen's uidsShown. */
  readonly uidsShown: Map<string, string>;
}
