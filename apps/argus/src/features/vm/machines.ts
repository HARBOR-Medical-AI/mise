/**
 * @file The door of the controller (docs/stratus.adoc, D17 revised, and the D18 amendment): TRUSTED DOMAINS, every Trusted Domain the tenancy holds as an ARGUS listing (its mount kept across draws, so its caps, widths and order are), each naming the kind it stands on (VM, OPENSHIFT, METAL), with + NEW TRUSTED DOMAIN; and MACHINE, the facts of a machine this session can only see. Built and held by the controller; reached through its face.
 *
 * Key components:
 * `VmMachines`: TRUSTED DOMAINS as a listing, MACHINE's facts.
 * `DomainRow`, `domainRows_make`: one Trusted Domain as the listing reads it.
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
import type { ClusterSummary, VmCostRate, VmStatusRow } from '@fnndsc/menu';

import type { VmFace } from './face.js';
import { NEW_KEY, vmCondition_derive } from './model.js';
import { indexTrack_fold } from './parts.js';
import { HOURS_PER_MONTH, money_text } from '../controller/model.js';
import { Listing } from '../roster/listing.js';
import type { ListingTrait } from '../roster/row.js';
import { el } from '../takeover/el.js';
import { pairs_make, section_make } from '../takeover/sections.js';

/** The kinds of foundation a Trusted Domain stands on, as the listing names them. */
export type DomainKind = 'VM' | 'OPENSHIFT' | 'METAL';

/**
 * One Trusted Domain as the listing reads it: its name, the kind it stands
 * on, and the record that kind keeps (a machine's `vm status` row, a
 * cluster's `cluster status` summary).
 *
 * @example
 * ```ts
 * const row: DomainRow = { kind: 'VM', name: 'store', vm: storeRow, cluster: null };
 * ```
 */
export interface DomainRow {
  /** What it stands on. */
  kind: DomainKind;
  /** Its name. */
  name: string;
  /** The machine's row, for a VM. */
  vm: VmStatusRow | null;
  /** The cluster's summary, for OpenShift. */
  cluster: ClusterSummary | null;
}

/**
 * Every Trusted Domain as listing rows: the machines, then the clusters.
 *
 * @param vms - The machines `vm status` read.
 * @param clusters - The clusters `cluster status` read.
 * @returns The rows.
 *
 * @example
 * ```ts
 * const rows: DomainRow[] = domainRows_make(this.face.vms, this.face.clusters);
 * ```
 */
export function domainRows_make(vms: ReadonlyArray<VmStatusRow>, clusters: ReadonlyArray<ClusterSummary>): DomainRow[] {
  return [
    ...vms.map((vm: VmStatusRow): DomainRow => ({ kind: 'VM', name: vm.name, vm, cluster: null })),
    ...clusters.map((cluster: ClusterSummary): DomainRow => ({ kind: 'OPENSHIFT', name: cluster.name, vm: null, cluster })),
  ];
}

/**
 * The controller's door: TRUSTED DOMAINS, every Trusted Domain the tenancy holds as a listing, and MACHINE, what one machine this session can only see is.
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

  /** The Trusted Domains as an ARGUS listing; its mount stays across redraws, so its caps, widths and order do. */
  public machineListing: Listing<DomainRow> | null = null;

  private machineListingMount: HTMLElement | null = null;

  /**
   * TRUSTED DOMAINS: every Trusted Domain the tenancy holds as an ARGUS
   * listing, a row each (its name, the kind it stands on, its condition,
   * address, size, data, ChRIS, cost and read time), a press on the row
   * opening its controller; + NEW TRUSTED DOMAIN under it.
   *
   * @returns The door's section.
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
      this.machineListingMount.setAttribute('aria-label', 'The Trusted Domains the tenancy holds');
      this.machineListing = new Listing<DomainRow>({
        mount: this.machineListingMount,
        traits: this.machineTraits_declare(),
        key: (row: DomainRow): string => `${row.kind}:${row.name}`,
        caps: 'root',
        activate: (row: DomainRow): void => { this.domain_open(row); },
        row: { className: (row: DomainRow): string => `vm-row vm-row-${(row.vm?.state ?? row.cluster?.condition ?? 'cluster').toLowerCase().replace(/\s+/g, '-')} vm-row-kind-${row.kind.toLowerCase()}`, decorate: (element: HTMLElement, row: DomainRow): void => { element.title = `opens ${row.name}`; } },
        empty: (): HTMLElement => el('p', 'tdc-prose tdc-quiet', 'The tenancy holds no Trusted Domain.'),
      });
    }
    list.append(this.machineListingMount);
    this.machineRows_set();
    const commands: HTMLElement = el('div', 'tdc-commands');
    const add: HTMLButtonElement = el('button', 'tdc-pill tdc-pill-plain vm-new-open', '+ NEW TRUSTED DOMAIN');
    add.type = 'button';
    add.disabled = this.face.busy !== null;
    add.addEventListener('click', (): void => { this.face.view_press(NEW_KEY); });
    commands.append(add);
    list.append(commands);
    return [list];
  }

  /**
   * Opens a row's controller: a machine's here, a cluster's in the cluster controller.
   *
   * @param row - The row pressed.
   */
  private domain_open(row: DomainRow): void {
    if (this.face.busy !== null) return;
    this.face.hooks.voice.pill(row.name.toUpperCase());
    if (row.vm !== null) void this.face.vm_open(row.name);
    else this.face.cluster_open(row.name);
  }

  /**
   * The Trusted Domains into the listing, its index track folded (indexTrack_fold).
   *
   * @example
   * ```ts
   * if (this.view === MACHINES_KEY) this.machines.machineRows_set();
   * ```
   */
  public machineRows_set(): void {
    const mount: HTMLElement | null = this.machineListingMount;
    this.machineListing?.rows_set([{ key: 'machines', rows: domainRows_make(this.face.vms, this.face.clusters) }], { field: 'machines' });
    if (mount !== null) indexTrack_fold(mount);
  }

  /**
   * The listing's columns: what each Trusted Domain is, read from the tenancy.
   *
   * @returns The columns.
   */
  private machineTraits_declare(): ReadonlyArray<ListingTrait<DomainRow>> {
    const size = (row: VmStatusRow): string => {
      const stands = row.stands ?? null;
      if (stands !== null) return stands.vcpu === null ? 'no machine' : `${stands.vcpu} vCPU · ${stands.memory ?? '?'} GiB · disk ${stands.disk ?? '?'} GB`;
      if (row.state === 'gone') return '—';
      if (row.spec !== null) return `${row.spec.vcpu} vCPU · ${row.spec.memory} GiB (declared)`;
      return row.found?.vcpus != null ? `${row.found.vcpus} vCPU${row.found.memoryGib != null ? ` · ${row.found.memoryGib} GiB` : ''}` : '—';
    };
    const urlHost_read = (url: string): string => url.replace(/^https?:\/\//, '').replace(/\/api\/v1\/?$/, '');
    const vmChris_read = (row: VmStatusRow): string => row.chris?.host ?? (row.chris != null ? urlHost_read(row.chris.url) : row.found?.chris != null ? urlHost_read(row.found.chris.url) : '—');
    // A cluster's ChRIS is its build's chris-deploy step, done.
    const clusterChris_read = (cluster: ClusterSummary): string => (cluster.steps.some((step): boolean => (step.name === 'chris-deploy' || /^\d+-chris-deploy$/.test(step.folder)) && step.state === 'done') ? 'DEPLOYED' : '—');
    // What it bills as it runs, read from the tenancy; nothing read, nothing said.
    const vmCost_read = (row: VmStatusRow): string => { const rate: VmCostRate | null | undefined = this.face.pricing.costRows.get(row.name)?.runs?.rate; return rate == null ? '—' : `${money_text((rate.machineHour + rate.dataHour) * HOURS_PER_MONTH, rate.currency)}/MO`; };
    const clusterCost_read = (cluster: ClusterSummary): string => (cluster.cost == null || cluster.billing === false ? '—' : `${money_text(cluster.cost.hourly * HOURS_PER_MONTH, cluster.cost.currency)}/MO`);
    const clusterState_read = (cluster: ClusterSummary): string => cluster.condition ?? cluster.lastDone ?? 'NOTHING DONE';
    const cell_pick = (vm: (row: VmStatusRow) => string, cluster: (row: ClusterSummary) => string) => (row: DomainRow): string => (row.vm !== null ? vm(row.vm) : row.cluster !== null ? cluster(row.cluster) : '—');
    return [
      { key: 'name', label: 'NAME', className: 'vm-cell-name', width: 'minmax(6em, 1fr)', cell: (row: DomainRow): string => row.name },
      { key: 'kind', label: 'KIND', className: 'vm-cell-kind', width: 'minmax(5em, 7em)', cell: (row: DomainRow): string => row.kind },
      { key: 'state', label: 'STATE', className: 'vm-cell-state', width: 'minmax(6em, 9em)', cell: cell_pick((row: VmStatusRow): string => (row.running != null ? `${row.running.what} · since ${row.running.since.slice(11, 16)}` : vmCondition_derive(row, false)), clusterState_read) },
      { key: 'address', label: 'ADDRESS', className: 'vm-cell-address', width: 'minmax(8em, 10em)', shed: 3, cell: cell_pick((row: VmStatusRow): string => row.address ?? '—', (cluster: ClusterSummary): string => cluster.cluster ?? '—') },
      { key: 'size', label: 'SIZE', className: 'vm-cell-size', width: 'minmax(12em, 16em)', shed: 2, cell: cell_pick(size, (): string => '—') },
      { key: 'data', label: 'DATA', className: 'vm-cell-data', width: 'minmax(5em, 6em)', shed: 4, cell: cell_pick((row: VmStatusRow): string => (row.stands != null ? (row.stands.data === null ? 'none' : `${row.stands.data} GB`) : row.spec !== null ? `${row.spec.data} GB` : '—'), (): string => '—'), compare: (row: DomainRow): number => row.vm?.stands?.data ?? row.vm?.spec?.data ?? 0 },
      { key: 'chris', label: 'CHRIS', className: 'vm-cell-chris', width: 'minmax(10em, 14em)', shed: 1, cell: cell_pick(vmChris_read, clusterChris_read) },
      { key: 'cost', label: 'COST', className: 'vm-cell-cost', width: 'minmax(6em, 7em)', shed: 5, cell: cell_pick(vmCost_read, clusterCost_read) },
      { key: 'read', label: 'READ', className: 'vm-cell-read', width: 'minmax(4em, 5em)', shed: 6, cell: cell_pick((row: VmStatusRow): string => row.stands?.at.slice(11, 16) ?? '—', (cluster: ClusterSummary): string => cluster.resourcesAt?.slice(11, 16) ?? '—') },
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
