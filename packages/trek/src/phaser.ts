/*
 * phaser.ts: a TypeScript port of BSD trek(6), from phaser.c.
 * Ported from NetBSD src/games/trek (trunk 7a9ca154a8f6144307865f23390a3c63b400b801): phaser.c 1.15 2009/08/12.
 *
 * Copyright (c) 1980, 1993
 *	The Regents of the University of California.  All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the University nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.
 *
 */
/**
 * @file Phaser control: up to NBANKS banks fired together, aimed by hand
 * (course, units and spread per bank) or automatically (total units,
 * shared out by the computer over the Klingons in the quadrant).
 *
 * Deviation: the C's klingon pointer walking the list is an index here,
 * re-read after each kill, since killk() copies
 * the list down.
 *
 * @module
 */
import { COMPUTER, DOCKED, Device, NBANKS, PHASER, SRSCAN } from './consts.js';
import type { Trek } from './context.js';
import { damaged } from './damaged.js';
import { getcodpar, getfltpar, getintpar, skiptonl, testnl, type Cvntab } from './getpar.js';
import { killk } from './kill.js';
import { out } from './out.js';
import { franf } from './rand.js';
import type { Kling, TrekState } from './state.js';

/* factors for phaser hits; see description below */

/** spread */
const ALPHA: number = 3.0;
/** franf() */
const BETA: number = 3.0;
/** cos(angle) */
const GAMMA: number = 0.30;
/** dist ** 2 */
const EPSILON: number = 150.0;
/** overall scaling factor */
const OMEGA: number = 10.596;

/* OMEGA ~= 100 * (ALPHA + 1) * (BETA + 1) / (EPSILON + 1) */

/** The mode table: value2 carries the C's (cmdfun) 1 / 0. */
const Matab: ReadonlyArray<Cvntab> = [
  { abbrev: 'm', full: 'anual', value: null, value2: 1 },
  { abbrev: 'a', full: 'utomatic', value: null, value2: 0 },
];

/** One phaser bank. */
interface Banks {
  /** Units of energy to fire from this bank. */
  units: number;
  /** The course to fire on, in radians. */
  angle: number;
  /** The spread, 0 (minimum) to 1 (maximum). */
  spread: number;
}

/**
 * Fires the phasers, aimed by hand or by the computer.
 *
 * Phaser Control
 *
 * There are up to NBANKS phaser banks which may be fired
 * simultaneously.  There are two modes, "manual" and
 * "automatic".  In manual mode, you specify exactly which
 * direction you want each bank to be aimed, the number
 * of units to fire, and the spread angle.  In automatic
 * mode, you give only the total number of units to fire.
 *
 * The spread is specified as a number between zero and
 * one, with zero being minimum spread and one being maximum
 * spread.  You  will normally want zero spread, unless your
 * short range scanners are out, in which case you probably
 * don't know exactly where the Klingons are.  In that case,
 * you really don't have any choice except to specify a
 * fairly large spread.
 *
 * Phasers spread slightly, even if you specify zero spread.
 *
 * Uses trace flag 30
 *
 * C: `phaser()` in phaser.c.
 *
 * @param t - The game: state, terminal and random numbers.
 * @param _v - The command table's argument, unused.
 */
export async function phaser(t: Trek, _v: number): Promise<void> {
  const { Ship, Etc, Move } = t.s;
  let b: Banks;
  let n: number;
  let ki: number;
  let k: Kling;
  const bank: Banks[] = Array.from({ length: NBANKS }, (): Banks => ({ units: 0, angle: 0, spread: 0 }));

  if (Ship.cond === DOCKED) {
    t.io.printf('Phasers cannot fire through starbase shields\n');
    return;
  }
  if (damaged(t, PHASER)) {
    await out(t, PHASER);
    return;
  }
  if (phaserBlocked_say(t)) return;

  const extra: number | null = await banks_aim(t, bank);
  if (extra === null) return;

  banks_trace(t, bank);

  /* actually fire the shots */
  Move.free = 0;
  for (let i: number = 0; i < NBANKS; i++) {
    b = bank[i];
    if (b.units <= 0) {
      continue;
    }
    t.io.printf('\nPhaser bank %d fires:\n', i);
    n = Etc.nkling;
    ki = 0;
    for (let j: number = 0; j < n && b.units > 0; j++) {
      k = Etc.klingon[ki];
      if (klingon_zap(t, b, k) && k.power <= 0) await killk(t, k.x, k.y);
      else ki++;
    }
  }

  overkill_say(t, bank, extra);
}

/**
 * Refuses to fire through raised shields or with the cloaking device up.
 *
 * @param t - The game.
 * @returns Whether the phasers cannot fire, said.
 */
function phaserBlocked_say(t: Trek): boolean {
  if (t.s.Ship.shldup) {
    t.io.printf('Sulu: Captain, we cannot fire through shields.\n');
    return true;
  }
  if (t.s.Ship.cloaked) {
    t.io.printf('Sulu: Captain, surely you must realize that we cannot fire\n');
    t.io.printf('  phasers with the cloaking device up.\n');
    return true;
  }
  return false;
}

/**
 * Decides the mode, then fills the banks by hand or by the computer.
 *
 * C: part of `phaser()` in phaser.c (decide the mode; collect manual statistics or distribute power).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param bank - The banks, filled in place.
 * @returns The units left over (0 by hand), or null when the command ends without firing.
 */
async function banks_aim(t: Trek, bank: Banks[]): Promise<number | null> {
  /* decide if we want manual or automatic mode */
  const manual: number = await phaserMode_choose(t);

  /* initialize the bank[] array */
  for (let i: number = 0; i < NBANKS; i++) bank[i].units = 0;
  if (manual) {
    /* collect manual mode statistics */
    return (await banksManual_read(t, bank)) ? 0 : null;
  }
  /* automatic distribution of power */
  if (t.s.Etc.nkling <= 0) {
    t.io.printf('Sulu: But there are no Klingons in this quadrant\n');
    return null;
  }
  return banksAuto_aim(t, bank);
}

/**
 * Says the units the banks did not spend on a Klingon, when there are any.
 *
 * @param t - The game.
 * @param bank - The banks, after firing.
 * @param extra - The units left over before firing.
 */
function overkill_say(t: Trek, bank: Banks[], extra: number): void {
  /* compute overkill */
  for (let i: number = 0; i < NBANKS; i++) extra += bank[i].units;
  if (extra > 0) t.io.printf('\n%d units expended on empty space\n', extra);
}

/**
 * Decides between manual and automatic mode.
 *
 * A newline instead of a mode picks manual when the computer or the short
 * range scanners are out; otherwise the mode is asked for, and automatic
 * with the computer out falls back to manual.
 *
 * C: part of `phaser()` in phaser.c (decide if we want manual or automatic mode).
 *
 * @param t - The game: state, terminal and random numbers.
 * @returns Nonzero for manual mode, 0 for automatic.
 */
async function phaserMode_choose(t: Trek): Promise<number> {
  let manual: number = 0;
  if (await testnl(t)) {
    if (damaged(t, COMPUTER)) {
      t.io.printf('%s', Device[COMPUTER].name);
      manual++;
    } else if (damaged(t, SRSCAN)) {
      t.io.printf('%s', Device[SRSCAN].name);
      manual++;
    }
    if (manual) t.io.printf(' damaged, manual mode selected\n');
  }

  if (!manual) {
    const ptr: Cvntab = await getcodpar(t, 'Manual or automatic', Matab);
    manual = ptr.value2;
  }
  if (!manual && damaged(t, COMPUTER)) {
    t.io.printf('Computer damaged, manual selected\n');
    await skiptonl(t, 0);
    manual++;
  }
  return manual;
}

/**
 * Reads each bank's units, course and spread by hand, until the units asked for are within the energy available.
 *
 * A zero for a bank's units ends the list; the units asked for are charged to the ship's energy.
 *
 * C: part of `phaser()` in phaser.c (collect manual mode statistics).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param bank - The banks, filled in place.
 * @returns False when a negative unit count, a course out of range or a spread out of range ends the command (the C's return).
 */
async function banksManual_read(t: Trek, bank: Banks[]): Promise<boolean> {
  const s: TrekState = t.s;
  let flag: number = 1;
  let hit: number;
  while (flag) {
    t.io.printf('%d units available\n', s.Ship.energy);
    let extra: number = 0;
    flag = 0;
    for (let i: number = 0; i < NBANKS; i++) {
      const b: Banks = bank[i];
      t.io.printf('\nBank %d:\n', i);
      hit = await getintpar(t, 'units');
      if (hit < 0) return false;
      if (hit === 0) break;
      extra += hit;
      if (extra > s.Ship.energy) {
        t.io.printf('available energy exceeded.  ');
        await skiptonl(t, 0);
        flag++;
        break;
      }
      b.units = hit;
      if (!(await bankCourse_read(t, b))) return false;
    }
    s.Ship.energy -= extra;
  }
  return true;
}

/**
 * Reads one bank's course and spread by hand.
 *
 * C: part of `phaser()` in phaser.c (collect manual mode statistics).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param b - The bank, aimed in place.
 * @returns False when the course or the spread is out of range (the C's return).
 */
async function bankCourse_read(t: Trek, b: Banks): Promise<boolean> {
  const hit: number = await getintpar(t, 'course');
  if (hit < 0 || hit > 360) return false;
  b.angle = hit * 0.0174532925;
  b.spread = await getfltpar(t, 'spread');
  return !(b.spread < 0 || b.spread > 1);
}

/**
 * Reads the units to fire, then has the computer share them over the banks, one bank per Klingon, nearest first.
 *
 * C: part of `phaser()` in phaser.c (automatic distribution of power).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param bank - The banks, filled in place.
 * @returns The units left over once every bank holds what its Klingon needs, or null when no units were given (the C's return).
 */
async function banksAuto_aim(t: Trek, bank: Banks[]): Promise<number | null> {
  const s: TrekState = t.s;
  let flag: number = 1;
  let extra: number = 0;
  let hit: number;
  t.io.printf('Phasers locked on target.  ');
  while (flag) {
    t.io.printf('%d units available\n', s.Ship.energy);
    hit = await getintpar(t, 'Units to fire');
    if (hit <= 0) return null;
    if (hit > s.Ship.energy) {
      t.io.printf('available energy exceeded.  ');
      await skiptonl(t, 0);
      continue;
    }
    flag = 0;
    s.Ship.energy -= hit;
    extra = banks_share(t, bank, hit);
  }
  return extra;
}

/**
 * Shares the units to fire over the banks: each bank aimed at one Klingon with the units it needs, the surplus topping up the banks left short.
 *
 * C: part of `phaser()` in phaser.c (automatic distribution of power, once the units are read).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param bank - The banks, filled in place.
 * @param units - The units to fire.
 * @returns The units left over (overkill), printed when there are any.
 */
function banks_share(t: Trek, bank: Banks[], units: number): number {
  const s: TrekState = t.s;
  const hitreqd: number[] = new Array<number>(NBANKS).fill(0);
  let extra: number = units;
  let hit: number;
  let n: number = s.Etc.nkling;
  if (n > NBANKS) n = NBANKS;
  const tot: number = Math.trunc((n * (n + 1)) / 2);
  for (let i: number = 0; i < n; i++) {
    const k: Kling = s.Etc.klingon[i];
    const b: Banks = bank[i];
    let distfactor: number = k.dist;
    let anglefactor: number = (ALPHA * BETA * OMEGA) / (distfactor * distfactor + EPSILON);
    anglefactor *= GAMMA;
    distfactor = k.power;
    distfactor /= anglefactor;
    hitreqd[i] = Math.trunc(distfactor + 0.5);
    const dx: number = s.Ship.sectx - k.x;
    const dy: number = k.y - s.Ship.secty;
    b.angle = Math.atan2(dy, dx);
    b.spread = 0.0;
    b.units = Math.trunc(((n - i) / tot) * extra);
    if (s.Trace) {
      t.io.printf('b%d hr%d u%d df%.2f af%.2f\n', i, hitreqd[i], b.units, distfactor, anglefactor);
    }
    extra -= b.units;
    hit = b.units - hitreqd[i];
    if (hit > 0) {
      extra += hit;
      b.units -= hit;
    }
  }

  /* give out any extra energy we might have around */
  if (extra > 0) extra = banksShort_topUp(t, bank, hitreqd, n, extra);
  return extra;
}

/**
 * Tops up the banks left short of what their Klingon needs from the surplus, in order, and says any overkill left.
 *
 * C: part of `phaser()` in phaser.c (give out any extra energy we might have around).
 *
 * @param t - The game.
 * @param bank - The banks, topped up in place.
 * @param hitreqd - The units each bank's Klingon needs.
 * @param n - The banks aimed.
 * @param extra - The surplus, above zero.
 * @returns The units left over.
 */
function banksShort_topUp(t: Trek, bank: Banks[], hitreqd: number[], n: number, extra: number): number {
  for (let i: number = 0; i < n; i++) {
    const b: Banks = bank[i];
    const hit: number = hitreqd[i] - b.units;
    if (hit <= 0) continue;
    if (hit >= extra) {
      b.units += extra;
      extra = 0;
      break;
    }
    b.units = hitreqd[i];
    extra -= hit;
  }
  if (extra > 0) t.io.printf('%d units overkill\n', extra);
  return extra;
}

/**
 * Prints each bank's units, and the course and spread of those that will fire, when tracing is on.
 *
 * C: part of `phaser()` in phaser.c (trace flag 30).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param bank - The banks.
 */
function banks_trace(t: Trek, bank: Banks[]): void {
  if (!t.s.Trace) return;
  for (let i: number = 0; i < NBANKS; i++) {
    const b: Banks = bank[i];
    t.io.printf('b%d u%d', i, b.units);
    if (b.units > 0) t.io.printf(' a%.2f s%.2f\n', b.angle, b.spread);
    else t.io.printf('\n');
  }
}

/**
 * Fires one bank's shot at one Klingon, which hits unless the Klingon is outside the spread.
 *
 * The hit is taken from the Klingon's power and from the bank's units; the
 * caller kills a Klingon left with no power.
 *
 * C: part of `phaser()` in phaser.c (actually fire the shots).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param b - The bank firing.
 * @param k - The Klingon fired at.
 * @returns False when the Klingon is outside the spread and is not hit.
 */
function klingon_zap(t: Trek, b: Banks, k: Kling): boolean {
  const s: TrekState = t.s;
  /*
  ** The formula for hit is as follows:
  **
  **  zap = OMEGA * [(sigma + ALPHA) * (rho + BETA)]
  **	/ (dist ** 2 + EPSILON)]
  **	* [cos(delta * sigma) + GAMMA]
  **	* hit
  **
  ** where sigma is the spread factor,
  ** rho is a random number (0 -> 1),
  ** GAMMA is a crud factor for angle (essentially
  **	cruds up the spread factor),
  ** delta is the difference in radians between the
  **	angle you are shooting at and the actual
  **	angle of the klingon,
  ** ALPHA scales down the significance of sigma,
  ** BETA scales down the significance of rho,
  ** OMEGA is the magic number which makes everything
  **	up to "* hit" between zero and one,
  ** dist is the distance to the klingon
  ** hit is the number of units in the bank, and
  ** zap is the amount of the actual hit.
  **
  ** Everything up through dist squared should maximize
  ** at 1.0, so that the distance factor is never
  ** greater than one.  Conveniently, cos() is
  ** never greater than one, but the same restric-
  ** tion applies.
  */
  let distfactor: number = BETA + franf(t.rnd);
  distfactor *= ALPHA + b.spread;
  distfactor *= OMEGA;
  let anglefactor: number = k.dist;
  distfactor /= anglefactor * anglefactor + EPSILON;
  distfactor *= b.units;
  const dx: number = s.Ship.sectx - k.x;
  const dy: number = k.y - s.Ship.secty;
  anglefactor = Math.atan2(dy, dx) - b.angle;
  anglefactor = Math.cos(anglefactor * b.spread + GAMMA);
  if (anglefactor < 0.0) return false;
  const hit: number = Math.trunc(anglefactor * distfactor + 0.5);
  k.power -= hit;
  t.io.printf('%d unit hit on Klingon', hit);
  if (!damaged(t, SRSCAN)) t.io.printf(' at %d,%d', k.x, k.y);
  t.io.printf('\n');
  b.units -= hit;
  return true;
}
