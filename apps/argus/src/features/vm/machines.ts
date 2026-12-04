/**
 * @file The door of the VM controller (docs/stratus.adoc, D17 revised): MACHINES, every VM the tenancy runs as an ARGUS listing (its mount kept across draws, so its caps, widths and order are), with + NEW MACHINE; and MACHINE, the facts of a machine this session can only see. Built and held by the controller; reached through its face.
 *
 * Key components:
 * `VmMachines`: MACHINES as a listing, MACHINE's facts.
 *
 * Typical usage:
 * ```ts
 * const nodes: HTMLElement[] = this.machines.machines_make();
 * ```
 *
 * Dependencies: the controller's face (`VmFace`).
 *
 * @module
 */
import type { VmCostRate, VmStatusRow } from '@fnndsc/menu';

import type { VmFace } from './face.js';
import { NEW_KEY, vmCondition_derive } from './model.js';
import { indexTrack_fold } from './parts.js';
import { HOURS_PER_MONTH, money_text } from '../controller/model.js';
import { Listing } from '../roster/listing.js';
import type { ListingTrait } from '../roster/row.js';
import { el } from '../takeover/el.js';
import { pairs_make, section_make } from '../takeover/sections.js';

/**
 * The VM controller's door: MACHINES, every machine the tenancy runs as a listing, and MACHINE, what one this session can only see is.
 *
 * @example
 * ```ts
 * private readonly machines: VmMachines = new VmMachines(this.vmFace);
 * ```
 */
export class VmMachines {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: VmFace) {}

  /** The machines as an ARGUS listing; its mount stays across redraws, so its caps, widths and order do. */
  public machineListing: Listing<VmStatusRow> | null = null;

  private machineListingMount: HTMLElement | null = null;

  /**
   * MACHINES: every VM the tenancy runs as an ARGUS listing, a row a machine
   * (its name, condition, address, size, data, ChRIS, cost and read time),
   * a press on the row opening it; + NEW MACHINE under it.
   *
   * @example
   * ```ts
   * [MACHINES_KEY]: (): HTMLElement[] => this.machines.machines_make(),
   * ```
   */
  public machines_make(): HTMLElement[] {
    const list: HTMLElement = el('section', 'ss-col-wide vm-machines');
    if (this.machineListingMount === null) {
      this.machineListingMount = el('section', 'vm-listing vm-machines-listing');
      this.machineListingMount.setAttribute('aria-label', 'The machines the tenancy runs');
      this.machineListing = new Listing<VmStatusRow>({
        mount: this.machineListingMount,
        traits: this.machineTraits_declare(),
        key: (row: VmStatusRow): string => row.name,
        caps: 'root',
        activate: (row: VmStatusRow): void => { if (this.face.busy === null) { this.face.hooks.voice.pill(row.name.toUpperCase()); void this.face.vm_open(row.name); } },
        row: { className: (row: VmStatusRow): string => `vm-row vm-row-${row.state.replace(/\s+/g, '-')}`, decorate: (element: HTMLElement, row: VmStatusRow): void => { element.title = `opens ${row.name}`; } },
        empty: (): HTMLElement => el('p', 'tdc-prose tdc-quiet', 'The tenancy runs no machine outside a cluster.'),
      });
    }
    list.append(this.machineListingMount);
    this.machineRows_set();
    const commands: HTMLElement = el('div', 'tdc-commands');
    const add: HTMLButtonElement = el('button', 'tdc-pill tdc-pill-plain vm-new-open', '+ NEW MACHINE');
    add.type = 'button';
    add.disabled = this.face.busy !== null;
    add.addEventListener('click', (): void => { this.face.view_press(NEW_KEY); });
    commands.append(add);
    list.append(commands);
    return [list];
  }

  /**
   * The machines into the listing, its index track folded (indexTrack_fold).
   *
   * @example
   * ```ts
   * if (this.view === MACHINES_KEY) this.machines.machineRows_set();
   * ```
   */
  public machineRows_set(): void {
    const mount: HTMLElement | null = this.machineListingMount;
    this.machineListing?.rows_set([{ key: 'machines', rows: this.face.vms }], { field: 'machines' });
    if (mount !== null) indexTrack_fold(mount);
  }

  /** The listing's columns: what each machine is, read from the tenancy. */
  private machineTraits_declare(): ReadonlyArray<ListingTrait<VmStatusRow>> {
    const size = (row: VmStatusRow): string => {
      const stands = row.stands ?? null;
      if (stands !== null) return stands.vcpu === null ? 'no machine' : `${stands.vcpu} vCPU · ${stands.memory ?? '?'} GiB · disk ${stands.disk ?? '?'} GB`;
      if (row.state === 'gone') return '—';
      if (row.spec !== null) return `${row.spec.vcpu} vCPU · ${row.spec.memory} GiB (declared)`;
      return row.found?.vcpus != null ? `${row.found.vcpus} vCPU${row.found.memoryGib != null ? ` · ${row.found.memoryGib} GiB` : ''}` : '—';
    };
    const chris = (row: VmStatusRow): string => row.chris?.host ?? (row.chris != null ? row.chris.url.replace(/^https?:\/\//, '').replace(/\/api\/v1\/?$/, '') : row.found?.chris != null ? row.found.chris.url.replace(/^https?:\/\//, '').replace(/\/api\/v1\/?$/, '') : '—');
    // What it bills as it runs, read from the tenancy; nothing read, nothing said.
    const cost = (row: VmStatusRow): string => { const rate: VmCostRate | null | undefined = this.face.pricing.costRows.get(row.name)?.runs?.rate; return rate == null ? '—' : `${money_text((rate.machineHour + rate.dataHour) * HOURS_PER_MONTH, rate.currency)}/MO`; };
    return [
      { key: 'name', label: 'NAME', className: 'vm-cell-name', width: 'minmax(6em, 1fr)', cell: (row: VmStatusRow): string => row.name },
      { key: 'state', label: 'STATE', className: 'vm-cell-state', width: 'minmax(6em, 9em)', cell: (row: VmStatusRow): string => (row.running != null ? `${row.running.what} · since ${row.running.since.slice(11, 16)}` : vmCondition_derive(row, false)) },
      { key: 'address', label: 'ADDRESS', className: 'vm-cell-address', width: 'minmax(8em, 10em)', shed: 3, cell: (row: VmStatusRow): string => row.address ?? '—' },
      { key: 'size', label: 'SIZE', className: 'vm-cell-size', width: 'minmax(12em, 16em)', shed: 2, cell: size },
      { key: 'data', label: 'DATA', className: 'vm-cell-data', width: 'minmax(5em, 6em)', shed: 4, cell: (row: VmStatusRow): string => (row.stands != null ? (row.stands.data === null ? 'none' : `${row.stands.data} GB`) : row.spec !== null ? `${row.spec.data} GB` : '—'), compare: (row: VmStatusRow): number => row.stands?.data ?? row.spec?.data ?? 0 },
      { key: 'chris', label: 'CHRIS', className: 'vm-cell-chris', width: 'minmax(10em, 14em)', shed: 1, cell: chris },
      { key: 'cost', label: 'COST', className: 'vm-cell-cost', width: 'minmax(6em, 7em)', shed: 5, cell: cost },
      { key: 'read', label: 'READ', className: 'vm-cell-read', width: 'minmax(4em, 5em)', shed: 6, cell: (row: VmStatusRow): string => row.stands?.at.slice(11, 16) ?? '—' },
    ];
  }

  /**
   * MACHINE, for a machine this session can only see: what the tenancy says it is, and why nothing but its teardown is offered.
   *
   * @example
   * ```ts
   * [FACTS_KEY]: (): HTMLElement[] => this.machines.facts_make(),
   * ```
   */
  public facts_make(): HTMLElement[] {
    const row: VmStatusRow | null = this.face.vmRow_get();
    const facts: HTMLElement = section_make('THE MACHINE', 'ss-col-wide', row === null ? 'NOT KEPT HERE' : row.region.toUpperCase());
    if (row === null) {
      facts.append(el('p', 'tdc-prose', `The tenancy runs no machine called ${this.face.vm}.`));
      return [facts];
    }
    facts.append(this.machinePairs_make(row), el('p', 'tdc-prose', this.machineWhy_text(row)));
    return [facts];
  }

  /**
   * Formats the SIZE line for an unheld machine from what was found or declared.
   *
   * @param row - The machine row.
   * @returns The formatted size text.
   */
  private machineSize_text(row: VmStatusRow): string {
    if (row.found != null) {
      return `${row.found.shape ?? '?'}${row.found.vcpus != null ? ` · ${row.found.vcpus} vCPU` : ''}${row.found.memoryGib != null ? ` · ${row.found.memoryGib} GiB` : ''}`;
    }
    if (row.spec !== null) {
      return `${row.spec.vcpu} vCPU · ${row.spec.memory} GiB · disk ${row.spec.disk} GB · data ${row.spec.data} GB`;
    }
    return '—';
  }

  /**
   * Builds the key-value pairs table for an unheld machine on MACHINE.
   *
   * @param row - The machine row.
   * @returns The pairs element.
   */
  private machinePairs_make(row: VmStatusRow): HTMLElement {
    const chris: string = row.found?.chris != null
      ? `${row.found.chris.url} (as its instance's tag says)`
      : row.chris != null ? row.chris.url : 'not said on the machine';
    return pairs_make([
      ['DOING', row.state === 'found' ? (row.found?.state ?? '?') : row.state],
      ['SIZE', this.machineSize_text(row)],
      ['ADDRESS', `${row.address ?? '—'}${row.inside != null ? ` · inside ${row.inside}` : ''}`],
      ['INSTANCE', row.found?.instanceId ?? row.instance ?? '—'],
      ['CHRIS', chris],
    ]);
  }

  /**
   * Explains why only TEARDOWN is offered for a found or keyless machine.
   *
   * @param row - The machine row.
   * @returns The explanation text.
   */
  private machineWhy_text(row: VmStatusRow): string {
    if (row.state === 'found') {
      return row.found?.tagged === true
        ? 'found: built by stratus, and its stacks did not read into this host. TEARDOWN removes it.'
        : 'Made outside stratus: seen here, changed in the cloud\'s own console. TEARDOWN removes it.';
    }
    return 'Read from the tenancy, which keeps no SSH key for it (built before stratus kept keys there): vm build, on the host that holds the key, keeps it. Its size, build and ChRIS need that key; TEARDOWN removes it.';
  }
}
