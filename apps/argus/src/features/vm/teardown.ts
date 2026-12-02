/**
 * @file TEARDOWN on the VM controller (docs/stratus.adoc, D17 revised): what goes in order, each part a block (red while it stands, lit while it goes, gold once gone; the data STAYS on a default teardown), the guard with the lock and the two pills, and what a teardown stops billing, asked once per machine (`teardownCost`). Built and held by the controller; reached through its face.
 *
 * Key components:
 * `VmTeardown`: what goes, the guard, the bill.
 *
 * Typical usage:
 * ```ts
 * const nodes: HTMLElement[] = this.teardown.teardown_make();
 * ```
 *
 * Dependencies: the controller's face (`VmFace`).
 *
 * @module
 */
import { type VmCostRate, type VmStatusRow, STRATUS_VM_COST_MODEL_KIND, vmCostModelSchema } from '@fnndsc/menu';

import type { VmFace } from './face.js';
import { TEARDOWN_KEY } from './model.js';
import { answerModel_extract } from '../../calypso/answerModel.js';
import { HOURS_PER_MONTH, money_text } from '../controller/model.js';
import type { QuietAnswer } from '../script/hooks.js';
import { el } from '../takeover/el.js';
import { pairs_make, section_make } from '../takeover/sections.js';
import { lockWhere_text } from '../takeover/tier.js';

/**
 * TEARDOWN on the VM controller: what goes, in order, as blocks moved by the kernel's steps, the guard and what a teardown stops billing.
 *
 * @example
 * ```ts
 * private readonly teardown: VmTeardown = new VmTeardown(this.vmFace);
 * ```
 */
export class VmTeardown {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: VmFace) {}

  /** What the machine shown bills, for TEARDOWN's guard: asked once per machine. */
  private teardownCost: { vm: string; rate: VmCostRate | null } | null = null;

  /**
   * What a teardown stops billing and what it leaves billing, from `vm cost`,
   * asked once per machine shown: the machine's share goes with TEARDOWN, the
   * data's stays until TEARDOWN · ALL.
   *
   * @param name - The VM.
   * @returns The pairs, or a line saying the price is being read.
   */
  private teardownBill_make(name: string, machineStands: boolean = true): HTMLElement {
    if (this.teardownCost?.vm !== name) {
      this.teardownCost = { vm: name, rate: null };
      void this.face.hooks.ask(`vm cost ${name}`).then((answer: QuietAnswer): void => {
        const model = answerModel_extract(answer, STRATUS_VM_COST_MODEL_KIND, (data: unknown) => vmCostModelSchema.safeParse(data));
        if (this.teardownCost?.vm === name) this.teardownCost = { vm: name, rate: model?.vms[0]?.cost ?? null };
        this.face.screen_draw();
      }, (): void => undefined);
    }
    const rate = this.teardownCost.rate;
    if (rate === null) return el('p', 'tdc-prose tdc-quiet', 'reading what it bills: vm cost');
    const month = (hourly: number): string => `${money_text(hourly * HOURS_PER_MONTH, rate.currency)} A MONTH`;
    // The machine gone, only its kept data bills: TEARDOWN · ALL stops that, and nothing else is left to stop.
    if (!machineStands) return pairs_make([['BILLS NOW', `${month(rate.dataHour)} · its data, backups and address, kept`], ['TEARDOWN · ALL STOPS', month(rate.dataHour)]]);
    return pairs_make([['TEARDOWN STOPS', `${month(rate.machineHour)} · the machine`], ['STILL BILLS', `${month(rate.dataHour)} · its data, backups and address, kept`], ['TEARDOWN · ALL STOPS', month(rate.machineHour + rate.dataHour)]]);
  }

  /**
   * TEARDOWN: the lock, then the undoing, each a line of the VM's own.
   *
   * @example
   * ```ts
   * teardown: (): HTMLElement[] => this.teardown.teardown_make(cluster),
   * ```
   */
  public teardown_make(): HTMLElement[] {
    const row: VmStatusRow | null = this.face.vmRow_get();
    const name: string = this.face.vm;
    const goes: HTMLElement = section_make('WHAT GOES · IN THIS ORDER', 'ss-col-form', 'ONLY WHAT THIS MACHINE MADE · AS THE TENANCY ANSWERS');
    // Each part is a step the kernel keeps on the record, a block each: red while it stands, lit while it goes, gold
    // once gone; a default teardown keeps the data, said as STAYS. The cluster teardown's blocks, a machine's words.
    const kept = new Map((row?.teardown?.steps ?? []).map((step) => [step.name, step]));
    const strip: HTMLElement = el('div', 'tdc-teardown-strip');
    for (const [part, what, how] of [
      ['machine', 'the machine', 'its instance, boot disk and security group, and the data volume\'s attachment: TEARDOWN'],
      ['data', 'its data', 'the volume, its backups and the reserved address: TEARDOWN · ALL only; a TEARDOWN keeps them so a build brings the machine back over them'],
    ] as const) {
      const step = kept.get(part);
      // A step under way, or one that failed, is the act's own word; otherwise whether the part stands is read from the
      // tenancy (the listing's `stands`, with when), and the record speaks only where the tenancy was not read.
      const stands = row?.stands;
      const there: boolean | null = stands === null || stands === undefined ? null : part === 'machine' ? stands.vcpu !== null : stands.data !== null;
      const acting: boolean = step?.state === 'running' || step?.state === 'failed';
      const state: string = acting || there === null ? step?.state ?? 'not done' : there ? (step?.state === 'kept' ? 'kept' : 'not done') : 'done';
      const tone: string = state === 'running' ? 'going' : state === 'done' ? 'gone' : state === 'kept' ? 'skipped' : state === 'failed' ? 'failed' : 'stands';
      const word: string = state === 'running' ? 'GOING' : state === 'done' ? 'GONE' : state === 'kept' ? 'STAYS' : state === 'failed' ? 'FAILED' : 'STANDS';
      const block: HTMLElement = el('div', `tdc-strip-step tdc-teardown-step tdc-step-${tone}`);
      block.setAttribute('aria-label', `${what}, ${word}`);
      const at: string = acting || there === null ? (step?.ended != null ? ` · ${step.ended.slice(11, 16)}` : ' · THIS HOST\'S RECORD') : ` · READ ${(stands as { at: string }).at.slice(11, 16)}`;
      block.append(el('span', 'tdc-strip-name', what), el('span', 'tdc-teardown-how', step?.note ?? how), el('span', 'tdc-strip-word', `${word}${at}`));
      strip.append(block);
    }
    goes.append(strip);
    // What stands of it, as the tenancy answered: the undoings offered are only those with something left to undo (a-change-is-a-loop, clause 5).
    // A machine found in the tenancy (no record here) stands as the cloud listed it: its instance, or its data alone.
    const found: boolean = row?.state === 'found';
    const machineStands: boolean = row !== null && (found ? row.found?.instanceId != null : row.stands != null ? row.stands.vcpu !== null : row.state === 'built');
    const dataStands: boolean = row !== null && (found || (row.stands != null ? row.stands.data !== null : row.state === 'built' || row.state === 'data kept'));
    if (row !== null && !machineStands && !dataStands) {
      const none: HTMLElement = el('div', 'tdc-note tdc-note-found');
      none.append(el('span', 'tdc-note-title', 'NOTHING OF IT STANDS'), el('span', 'tdc-prose', `The tenancy holds nothing of ${name}${row.stands != null ? `, as read ${row.stands.at.slice(11, 16)} UTC` : ''}: nothing to tear down, nothing bills. BUILD on SIZE builds it again, empty.`));
      const guard: HTMLElement = section_make('THE GUARD', 'ss-col-side');
      guard.append(none);
      return [goes, guard];
    }
    const lock: HTMLElement = el('div', `tdc-note ${row === null || row.protected ? 'tdc-note-locked' : 'tdc-note-refused'}`);
    lock.append(el('span', 'tdc-note-title', row === null ? 'NOT KEPT HERE' : row.protected ? 'PROTECTED' : 'UNLOCKED'), el('span', 'tdc-prose', row === null
      ? 'The host keeps no record of this machine yet: declare and build it first.'
      : row.protected ? 'A machine is born protected. Lifting the lock is a line of its own, so no single slip removes it: PROTECT · OFF writes the lock off in the tenancy and removes nothing; TEARDOWN then asks first, with what goes and what still bills.'
        : machineStands ? 'The lock is off. TEARDOWN asks first, with what goes and what still bills; TEARDOWN · ALL asks for the name typed back. PROTECT · ON writes the lock on in the tenancy: teardown refuses until it is lifted.' : 'The lock is off. The machine is gone; its data stands. TEARDOWN · ALL takes the data too, asking for the name typed back.'));
    const where: string | null = lockWhere_text(row?.lock);
    if (where !== null) lock.append(el('span', 'tdc-prose tdc-quiet ss-lock-where', where.toUpperCase()));
    const commands: HTMLElement = el('div', 'tdc-commands');
    if (row !== null) {
      // loop: vm-protect
      if (row.protected) commands.append(this.face.rows.linePill_make('PROTECT · OFF', `vm protect ${name} off`, TEARDOWN_KEY, 'quiet'));
      else {
        // loop: vm-teardown
        const machine: HTMLButtonElement = this.face.rows.linePill_make('TEARDOWN', `vm teardown ${name}`, TEARDOWN_KEY, 'destroy');
        // loop: vm-teardown-all
        const all: HTMLButtonElement = this.face.rows.linePill_make('TEARDOWN · ALL', `vm teardown ${name} --all`, TEARDOWN_KEY, 'destroy');
        all.classList.add('ss-pill-redder');
        // loop: vm-protect
        commands.append(this.face.rows.linePill_make('PROTECT · ON', `vm protect ${name} on`, TEARDOWN_KEY, 'quiet'), el('span', 'tdc-flex'), ...(machineStands ? [machine] : []), all);
      }
    }
    lock.append(commands);
    const guard: HTMLElement = section_make('THE GUARD', 'ss-col-side');
    guard.append(lock);
    // What each undoing stops billing and what keeps billing, beside the pills (a-change-is-a-loop, clause 2).
    if (row !== null && row.state !== 'gone') guard.append(this.teardownBill_make(name, machineStands));
    return [goes, guard];
  }
}
