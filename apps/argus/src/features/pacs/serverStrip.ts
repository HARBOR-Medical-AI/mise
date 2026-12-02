/**
 * @file The PACS pane's server strip: CUBE's list of PACS servers asked for and taken, the strip that opens under the form to choose among them, and the cell that names the server a question goes to. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `PacsServers`: the server list, the strip, and the server cell.
 *
 * Typical usage:
 * ```ts
 * this.strip.serverStrip_toggle();
 * ```
 *
 * Dependencies: the pane's face (`face.ts`).
 *
 * @module
 */
import { type PacsServer, word_write } from '@fnndsc/menu';

import { element_note } from './answer.js';
import type { PacsFace } from './face.js';

/**
 * The PACS pane's server strip: CUBE's servers, the one asked, and the cell that names it.
 *
 * @example
 * ```ts
 * private readonly strip: PacsServers = new PacsServers(this.face);
 * ```
 */
export class PacsServers {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: PacsFace) {}

  /**
   * Unfolds or retracts the strip of servers.
   *
   * The FILTER gesture, not a dropdown: LCARS has no popup layer and should
   * not grow one, since a floating menu is exactly the window chrome the
   * grammar rejects. The strip is a band of the pane's own width, which
   * also means it carries thirteen servers where a grid track could not
   * carry three.
   *
   * @param open - Force a state; omitted, it toggles.
   *
   * @example
   * ```ts
   * this.serverStrip_toggle(false);
   * ```
   */
  public serverStrip_toggle(open?: boolean): void {
    const nowOpen: boolean = open ?? this.face.serverStrip.hidden;
    this.face.serverStrip.hidden = !nowOpen;
    this.face.serverCell.classList.toggle('pacs-server-open', nowOpen);
    if (nowOpen && this.face.servers.length === 0) this.servers_ask();
    if (nowOpen) this.serverStrip_paint();
  }

  public serverStrip_isOpen(): boolean {
    return !this.face.serverStrip.hidden;
  }

  /**
   * Retracts the strip — the field's touch, and Esc, both land here.
   *
   * @example
   * ```ts
   * this.strip.serverStrip_close();
   * ```
   */
  public serverStrip_close(): void {
    this.serverStrip_toggle(false);
  }

  /**
   * Asks the session what PACS servers exist.
   *
   * Through the session's own `pacs list`, never CUBE directly: the session
   * owns the connection, and a surface that reached around it would be
   * reading a different CUBE from the one its commands run against.
   */
  private servers_ask(): void {
    this.face.handlers.command_run('pacs list');
  }

  /**
   * Takes the registered servers from an envelope and repaints.
   *
   * @example
   * ```ts
   * if (listed.success) this.strip.servers_take(listed.data.servers);
   * ```
   */
  public servers_take(servers: ReadonlyArray<PacsServer>): void {
    this.face.servers = servers;
    // Painted whether or not the strip is showing: the answer can arrive
    // after a retraction, and an unfolded-again strip must not have to ask
    // twice for what it already has.
    this.serverStrip_paint();
    this.serverCell_sync();
  }

  /**
   * Paints one segment per registered server, lit when chosen.
   *
   * There is no ALL. Thirteen registrations of unknown liveness would mean
   * thousands of queries mostly into the void, and no control should imply
   * that a sweep is a thing to press: a fan-out is always something the
   * operator named.
   */
  private serverStrip_paint(): void {
    this.face.serverStrip.replaceChildren();
    if (this.face.servers.length === 0) {
      this.face.serverStrip.appendChild(element_note('ASKING THE SESSION FOR REGISTERED SERVERS'));
      return;
    }
    for (const server of this.face.servers) {
      const segment: HTMLButtonElement = document.createElement('button');
      segment.className = this.face.chosen.has(server.identifier)
        ? 'pacs-server-segment pacs-server-chosen'
        : 'pacs-server-segment';
      segment.dataset['server'] = server.identifier;
      segment.textContent = server.identifier;
      if (server.active) segment.title = 'the session is connected to this server';
      segment.addEventListener('click', (): void => this.server_choose(server.identifier));
      this.face.serverStrip.appendChild(segment);
    }
  }

  /**
   * Includes or excludes one server.
   *
   * One chosen is a CONTEXT: it lowers to `pacs connect`, the session moves,
   * and the linked terminal's prompt follows. Several is a QUERY: nothing
   * moves and the line carries the fan-out. The prompt changing, or not, is
   * the honest tell for which of the two just happened.
   *
   * @param identifier - The server's canonical identifier.
   */
  private server_choose(identifier: string): void {
    if (this.face.chosen.has(identifier)) this.face.chosen.delete(identifier);
    else this.face.chosen.add(identifier);
    if (this.face.chosen.size === 1) {
      const only: string = [...this.face.chosen][0] as string;
      // Visible, not silent: moving the session is the operator's own act
      // and belongs in the console where they can read it.
      this.face.handlers.command_show(`pacs connect ${word_write(only)}`);
    }
    this.serverStrip_paint();
    this.serverCell_sync();
    this.face.command_regenerate();
  }

  /**
   * The cell reads its own state, as every mode block does.
   *
   * `PACSDCM` for one, `PACSDCM +2` for several, and the session's own
   * server when nothing has been chosen — a control that says nothing about
   * what it will do is a control an operator has to guess at.
   *
   * @example
   * ```ts
   * this.serverCell_sync();
   * ```
   */
  public serverCell_sync(): void {
    const chosen: string[] = [...this.face.chosen];
    if (chosen.length === 0) {
      const active: PacsServer | undefined = this.face.servers.find(
        (server: PacsServer): boolean => server.active);
      this.face.serverCell.textContent = active?.identifier ?? '—';
      this.face.serverCell.classList.remove('pacs-server-many');
      return;
    }
    this.face.serverCell.textContent = chosen.length === 1
      ? (chosen[0] as string)
      : `${chosen[0] as string} +${chosen.length - 1}`;
    this.face.serverCell.classList.toggle('pacs-server-many', chosen.length > 1);
  }
}
