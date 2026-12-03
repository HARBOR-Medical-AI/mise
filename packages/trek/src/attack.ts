/*
 * attack.ts: a TypeScript port of BSD trek(6), from attack.c.
 * Ported from NetBSD src/games/trek (trunk 7a9ca154a8f6144307865f23390a3c63b400b801): attack.c 1.9 2009/05/24.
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
 * @file The Klingon attack: each Klingon in the quadrant with power to
 * spare fires on the ship, shields absorbing their share; a hit hard
 * enough damages a device, and heavy attacks cost crew.
 *
 * @module
 */
import { DOCKED, L_DSTRYD, SHIELD, SRSCAN } from './consts.js';
import type { Trek } from './context.js';
import { damage } from './damage.js';
import { damaged } from './damaged.js';
import { klmove } from './klmove.js';
import { lose } from './lose.js';
import { franf, ranf } from './rand.js';
import type { TrekState } from './state.js';

/**
 * Has every Klingon in the quadrant with power to spare fire on the ship.
 *
 * Klingon Attack Routine
 *
 * This routine performs the Klingon attack provided that
 * (1) Something happened this move (i.e., not free), and
 * (2) You are not cloaked.  Note that if you issue the
 * cloak command, you are not considered cloaked until you
 * expend some time.
 *
 * Klingons are permitted to move both before and after the
 * attack.  They will tend to move toward you before the
 * attack and away from you after the attack.
 *
 * Under certain conditions you can get a critical hit.  This
 * sort of hit damages devices.  The probability that a given
 * device is damaged depends on the device.  Well protected
 * devices (such as the computer, which is in the core of the
 * ship and has considerable redundancy) almost never get
 * damaged, whereas devices which are exposed (such as the
 * warp engines) or which are particularly delicate (such as
 * the transporter) have a much higher probability of being
 * damaged.
 *
 * The actual amount of damage (i.e., how long it takes to fix
 * it) depends on the amount of the hit and the "damfac[]"
 * entry for the particular device.
 *
 * Casualties can also occur.
 *
 * C: `attack()` in attack.c.
 *
 * @param t - The game: state, terminal and random numbers.
 * @param resting - set if attack while resting
 */
export async function attack(t: Trek, resting: number): Promise<void> {
  const { Ship, Move, Etc, Game }: TrekState = t.s;
  let hit: number;
  let maxhit: number;
  let tothit: number;
  let chgfac: number;
  let hitflag: number;

  if (attackWithheld_is(t)) return;
  /* move before attack */
  await klmove(t, 0);
  if (dockedShelter_is(t, resting)) return;
  /* setup shield effectiveness */
  chgfac = 1.0;
  if (Move.shldchg) chgfac = 0.25 + 0.50 * franf(t.rnd);
  maxhit = tothit = 0;
  hitflag = 0;

  /* let each Klingon do his damndest */
  for (let i: number = 0; i < Etc.nkling; i++) {
    /* if he's low on power he won't attack */
    if (Etc.klingon[i].power < 20) continue;
    if (!hitflag) {
      t.io.printf('\nStardate %.2f: Klingon attack:\n', t.s.Now.date);
      hitflag++;
    }
    hit = klingonHit_take(t, i, chgfac);
    tothit += hit;
    if (hit > maxhit) maxhit = hit;
    Ship.energy -= hit;
    /* see if damages occurred */
    if (hit >= (15 - Game.skill) * (25 - ranf(t.rnd, 12))) await criticalHit_take(t, hit);
    if (Ship.energy <= 0) await lose(t, L_DSTRYD);
  }

  /* see what our casualities are like */
  if (maxhit >= 200 || tothit >= 500) casualties_take(t, tothit);

  /* allow Klingons to move after attacking */
  await klmove(t, 1);
}

/**
 * Whether there is no attack: nothing happened this move, no Klingon is here (or the quadrant has gone supernova),
 * or the ship is cloaked and the cloak is good.
 *
 * @param t - The game.
 * @returns True when the Klingons do not attack.
 */
function attackWithheld_is(t: Trek): boolean {
  if (t.s.Move.free) return true;
  if (t.s.Etc.nkling <= 0 || t.s.Quad[t.s.Ship.quadx][t.s.Ship.quady].stars < 0) return true;
  return Boolean(t.s.Ship.cloaked && t.s.Ship.cloakgood);
}

/**
 * Whether the ship is docked, where the starbase's shields protect it; said unless resting.
 *
 * @param t - The game.
 * @param resting - Set if the attack comes while resting.
 * @returns True when docked.
 */
function dockedShelter_is(t: Trek, resting: number): boolean {
  if (t.s.Ship.cond !== DOCKED) return false;
  if (!resting) t.io.printf('Starbase shields protect the %s\n', t.s.Ship.shipname);
  return true;
}

/**
 * Counts the crew lost to a heavy attack, two or more said and taken from the crew.
 *
 * @param t - The game.
 * @param tothit - The attack's total hit.
 */
function casualties_take(t: Trek, tothit: number): void {
  const cas: number = Math.trunc(tothit * 0.015 * franf(t.rnd));
  if (cas >= 2) {
    t.io.printf('McCoy: we suffered %d casualties in that attack.\n', cas);
    t.s.Game.deaths += cas;
    t.s.Ship.crew -= cas;
  }
}

/**
 * One Klingon's hit: its size by his power and distance, his energy spent, the shields' share taken off, and
 * the hit said.
 *
 * @param t - The game.
 * @param i - The Klingon's index.
 * @param chgfac - The shields' effectiveness (less while they are being raised or lowered).
 * @returns The effective hit, after the shields absorbed their share.
 */
function klingonHit_take(t: Trek, i: number, chgfac: number): number {
  /* complete the hit */
  let dustfac: number = 0.90 + 0.01 * franf(t.rnd);
  const tothe: number = t.s.Etc.klingon[i].avgdist;
  let hit: number = Math.trunc(t.s.Etc.klingon[i].power * Math.pow(dustfac, tothe) * t.s.Param.hitfac);
  /* deplete his energy */
  dustfac = t.s.Etc.klingon[i].power;
  t.s.Etc.klingon[i].power = Math.trunc(dustfac * t.s.Param.phasfac * (1.0 + (franf(t.rnd) - 0.5) * 0.2));
  /* see how much of hit shields will absorb */
  let shldabsb: number = 0;
  if (t.s.Ship.shldup || t.s.Move.shldchg) {
    let propor: number = t.s.Ship.shield;
    propor /= t.s.Param.shield;
    shldabsb = Math.trunc(propor * chgfac * hit);
    if (shldabsb > t.s.Ship.shield) shldabsb = t.s.Ship.shield;
    t.s.Ship.shield -= shldabsb;
  }
  /* actually do the hit */
  t.io.printf('\x07HIT: %d units', hit);
  if (!damaged(t, SRSCAN)) t.io.printf(' from %d,%d', t.s.Etc.klingon[i].x, t.s.Etc.klingon[i].y);
  const cas: number = Math.trunc((shldabsb * 100) / hit);
  hit -= shldabsb;
  if (shldabsb > 0) t.io.printf(', shields absorb %d%%, effective hit %d\n', cas, hit);
  else t.io.printf('\n');
  return hit;
}

/**
 * A critical hit: a device chosen from the probability vector is damaged by the hit's share, and damaged
 * shields come down.
 *
 * @param t - The game.
 * @param hit - The effective hit.
 */
async function criticalHit_take(t: Trek, hit: number): Promise<void> {
  t.io.printf('\x07CRITICAL HIT!!!\x07\n');
  /* select a device from probability vector */
  let cas: number = ranf(t.rnd, 1000);
  let l: number;
  for (l = 0; cas >= 0; l++) cas = Math.trunc(cas - t.s.Param.damprob[l]);
  l -= 1;
  /* compute amount of damage */
  const extradm: number = (hit * t.s.Param.damfac[l]) / (75 + ranf(t.rnd, 25)) + 0.5;
  /* damage the device */
  await damage(t, l, extradm);
  if (damaged(t, SHIELD)) {
    if (t.s.Ship.shldup) t.io.printf('Sulu: Shields knocked down, captain.\n');
    t.s.Ship.shldup = 0;
    t.s.Move.shldchg = 0;
  }
}
