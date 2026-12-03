/*
 * move.ts: a TypeScript port of BSD trek(6), from move.c.
 * Ported from NetBSD src/games/trek (trunk 7a9ca154a8f6144307865f23390a3c63b400b801): move.c 1.11 2011/07/03.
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
 * @file Moving under warp or impulse power: the course through the
 * current quadrant, leaving it, ramming, black holes and the long range
 * tractor beam that cuts a move short.
 *
 * @module
 */
import { attack } from './attack.js';
import { checkcond } from './checkcond.js';
import { compkldist } from './compkl.js';
import { COMPUTER, E_LRTB, EMPTY, HOLE, L_NEGENB, NQUADS, NSECTS, SINS } from './consts.js';
import type { Trek } from './context.js';
import { damaged } from './damaged.js';
import { dumpme } from './dumpme.js';
import { initquad } from './initquad.js';
import { lose } from './lose.js';
import { ram } from './ram.js';
import { franf } from './rand.js';
import type { TrekState } from './state.js';

/** float.h's DBL_MIN: the smallest normalized double (not Number.MIN_VALUE, which is subnormal). */
const DBL_MIN: number = 2.2250738585072014e-308;

/** The step a move takes each sector, the larger component one whole sector. */
interface Heading {
  /** Row step per sector moved. */
  dx: number;
  /** Column step per sector moved. */
  dy: number;
  /** The larger of the raw row and column components, the step was scaled by. */
  bigger: number;
}

/** The move time, cut short when a long range tractor beam falls due first. */
interface TractorTrap {
  /** The time the move may take. */
  time: number;
  /** The time until the tractor beam, a little after it, when it cut the move; DBL_MIN when it did not. */
  evtime: number;
}

/** What the ship ran into inside the quadrant. */
interface Obstacle {
  /** 'stopped' when the computer stopped the ship short, 'hole' for a black hole, 'ram' for anything else rammed. */
  hit: 'stopped' | 'hole' | 'ram';
  /** The sector row: where the ship stopped, or what it hit. */
  ix: number;
  /** The sector column: where the ship stopped, or what it hit. */
  iy: number;
}

/**
 * Moves the ship under warp or impulse power.
 *
 * Move Under Warp or Impulse Power
 *
 * `Ramflag' is set if we are to be allowed to ram stars,
 * Klingons, etc.  This is passed from warp(), which gets it from
 * either play() or ram().  Course is the course (0 -> 360) at
 * which we want to move.  `Speed' is the speed we
 * want to go, and `time' is the expected time.  It
 * can get cut short if a long range tractor beam is to occur.  We
 * cut short the move so that the user doesn't get docked time and
 * energy for distance which he didn't travel.
 *
 * We check the course through the current quadrant to see that he
 * doesn't run into anything.  After that, though, space sort of
 * bends around him.  Note that this puts us in the awkward posi-
 * tion of being able to be dropped into a sector which is com-
 * pletely surrounded by stars.  Oh Well.
 *
 * If the SINS (Space Inertial Navigation System) is out, we ran-
 * domize the course accordingly before ever starting to move.
 * We will still move in a straight line.
 *
 * Note that if your computer is out, you ram things anyway.  In
 * other words, if your computer and sins are both out, you're in
 * potentially very bad shape.
 *
 * Klingons get a chance to zap you as you leave the quadrant.
 * By the way, they also try to follow you (heh heh).
 *
 * Return value is the actual amount of time used.
 *
 *
 * Uses trace flag 4.
 *
 * C: `move()` in move.c.
 *
 * @param t - The game: state, terminal and random numbers.
 * @param ramflag - Positive when the ship may ram what is in its way.
 * @param course - The course, 0 .. 360 degrees.
 * @param time - The time the move is expected to take.
 * @param speed - The speed.
 * @returns The time the move actually took.
 */
export async function move(t: Trek, ramflag: number, course: number, time: number, speed: number): Promise<number> {
  const { Ship, Move }: TrekState = t.s;
  let x: number;
  let y: number;
  let ix: number = 0;
  let iy: number = 0;
  let n: number;
  let i: number;

  if (t.s.Trace) {
    t.io.printf('move: ramflag %d course %d time %.2f speed %.2f\n',
      ramflag, course, time, speed);
  }
  const sectsize: number = NSECTS;
  /* initialize delta factors for move */
  const { dx, dy, bigger }: Heading = heading_derive(t, course);

  /* check for long range tractor beams */
  const trap: TractorTrap = tractorTrap_read(t, time);
  time = trap.time;
  const evtime: number = trap.evtime;
  const dist: number = time * speed;

  /* move within quadrant */
  t.s.Sect[Ship.sectx][Ship.secty] = EMPTY;
  x = Ship.sectx + 0.5;
  y = Ship.secty + 0.5;
  const xn: number = NSECTS * dist * bigger;
  n = Math.trunc(xn + 0.5);
  if (t.s.Trace) {
    t.io.printf('dx = %.2f, dy = %.2f, xn = %.2f, n = %d\n',
      dx, dy, xn, n);
  }
  Move.free = 0;

  for (i = 0; i < n; i++) {
    ix = Math.trunc(x += dx);
    iy = Math.trunc(y += dy);
    if (t.s.Trace) {
      t.io.printf('ix = %d, x = %.2f, iy = %d, y = %.2f\n',
        ix, x, iy, y);
    }
    if (x < 0.0 || y < 0.0 || x >= sectsize || y >= sectsize) {
      /* enter new quadrant */
      await quadrant_leave(t, x, y, dx, dy, xn);
      n = 0;
      break;
    }
    if (t.s.Sect[ix][iy] !== EMPTY) {
      /* we just hit something */
      const met: Obstacle = obstacle_meet(t, ramflag, x, y, dx, dy, ix, iy, speed);
      ix = met.ix;
      iy = met.iy;
      if (met.hit === 'hole') {
        /* get dumped elsewhere in the galaxy */
        await dumpme(t, 1);
        await initquad(t, 0);
        n = 0;
      } else if (met.hit === 'ram') {
        await ram(t, ix, iy);
      }
      break;
    }
  }
  if (n > 0) time = moveStop_place(t, ix, iy, speed, evtime);
  t.s.Sect[Ship.sectx][Ship.secty] = Ship.ship;
  compkldist(t, 0);
  return time;
}

/**
 * Stops the ship in the sector it reached within the quadrant, and works out the time the move took; a long
 * range tractor beam that springs first takes the time it was due.
 *
 * C: part of `move()` in move.c.
 *
 * @param t - The game.
 * @param ix - The sector row reached.
 * @param iy - The sector column reached.
 * @param speed - The speed.
 * @param evtime - When the tractor beam trap springs.
 * @returns The time the move took.
 */
function moveStop_place(t: Trek, ix: number, iy: number, speed: number, evtime: number): number {
  const sx: number = t.s.Ship.sectx - ix;
  const sy: number = t.s.Ship.secty - iy;
  const dist: number = Math.sqrt(sx * sx + sy * sy) / NSECTS;
  let time: number = dist / speed;
  if (evtime > time) {
    /* spring the LRTB trap */
    time = evtime;
  }
  t.s.Ship.sectx = ix;
  t.s.Ship.secty = iy;
  return time;
}

/**
 * Works out the step a move takes per sector along a course, the course wandering when SINS is out or uncalibrated.
 *
 * C: part of `move()` in move.c (initialize delta factors for move).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param course - The course, 0 .. 360 degrees.
 * @returns The row and column steps, scaled so the larger is one sector, and the factor they were scaled by.
 */
function heading_derive(t: Trek, course: number): Heading {
  const s: TrekState = t.s;
  let angle: number = course * 0.0174532925;
  if (damaged(t, SINS)) {
    angle += s.Param.navigcrud[1] * (franf(t.rnd) - 0.5);
  } else if (s.Ship.sinsbad) {
    angle += s.Param.navigcrud[0] * (franf(t.rnd) - 0.5);
  }
  let dx: number = -Math.cos(angle);
  let dy: number = Math.sin(angle);
  let bigger: number = Math.abs(dx);
  const dist: number = Math.abs(dy);
  if (dist > bigger) bigger = dist;
  dx /= bigger;
  dy /= bigger;
  return { dx, dy, bigger };
}

/**
 * Cuts the move short, with few Klingons about, when the long range tractor beam falls due before it ends.
 *
 * C: part of `move()` in move.c (check for long range tractor beams).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param time - The time the move is expected to take.
 * @returns The time the move may take, and the time until the beam (DBL_MIN when it does not cut the move).
 */
function tractorTrap_read(t: Trek, time: number): TractorTrap {
  const s: TrekState = t.s;
  let cut: number = time;
  /****  TEMPORARY CODE == DEBUGGING  ****/
  let evtime: number = s.Event[s.Now.eventptr[E_LRTB]].date - s.Now.date;
  if (s.Trace) {
    // the C prints the event pointer with %p; the port prints its index
    t.io.printf('E.ep = %d, ->evcode = %d, ->date = %.2f, ' +
      'evtime = %.2f\n',
    s.Now.eventptr[E_LRTB], s.Event[s.Now.eventptr[E_LRTB]].evcode,
    s.Event[s.Now.eventptr[E_LRTB]].date, evtime);
  }
  if (cut > evtime && s.Etc.nkling < 3) {
    /* then we got a LRTB */
    evtime += 0.005;
    cut = evtime;
  } else {
    evtime = DBL_MIN;
  }
  return { time: cut, evtime };
}

/**
 * Leaves the quadrant: the Klingons get their chance at the ship, then it lands in the quadrant its course reaches,
 * thrown back or lost at the negative energy barrier when that is off the galaxy.
 *
 * C: part of `move()` in move.c (enter new quadrant).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param x - The sector row reached, off the quadrant.
 * @param y - The sector column reached, off the quadrant.
 * @param dx - The row step per sector.
 * @param dy - The column step per sector.
 * @param xn - The number of sectors the whole move covers.
 */
async function quadrant_leave(t: Trek, x: number, y: number, dx: number, dy: number, xn: number): Promise<void> {
  const s: TrekState = t.s;
  let ix: number;
  let iy: number;
  const gx: number = s.Ship.quadx * NSECTS + s.Ship.sectx + dx * xn;
  const gy: number = s.Ship.quady * NSECTS + s.Ship.secty + dy * xn;
  if (gx < 0.0) ix = -1;
  else ix = Math.trunc(gx + 0.5);
  if (gy < 0.0) iy = -1;
  else iy = Math.trunc(gy + 0.5);
  if (s.Trace) t.io.printf('New quad: ix = %d, iy = %d\n', ix, iy);
  s.Ship.sectx = Math.trunc(x);
  s.Ship.secty = Math.trunc(y);
  compkldist(t, 0);
  s.Move.newquad = 2;
  await attack(t, 0);
  await checkcond(t);
  s.Ship.quadx = Math.trunc(ix / NSECTS);
  s.Ship.quady = Math.trunc(iy / NSECTS);
  s.Ship.sectx = ix % NSECTS;
  s.Ship.secty = iy % NSECTS;
  if (ix < 0 || s.Ship.quadx >= NQUADS || iy < 0 ||
      s.Ship.quady >= NQUADS) {
    if (!damaged(t, COMPUTER)) {
      await dumpme(t, 0);
    } else {
      await lose(t, L_NEGENB);
    }
  }
  await initquad(t, 0);
}

/**
 * Meets something in the ship's path: the computer stops the ship short unless ramming is allowed or the computer is
 * out; otherwise it is a black hole or a ram, which the caller carries out.
 *
 * C: part of `move()` in move.c (we just hit something).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param ramflag - Positive when the ship may ram what is in its way.
 * @param x - The sector row reached.
 * @param y - The sector column reached.
 * @param dx - The row step per sector.
 * @param dy - The column step per sector.
 * @param ix - The sector row of what is in the way.
 * @param iy - The sector column of what is in the way.
 * @param speed - The speed, for the energy an emergency stop costs.
 * @returns What was met, and the sector: where the ship stopped, or what it hit.
 */
function obstacle_meet(t: Trek, ramflag: number, x: number, y: number, dx: number, dy: number, ix: number, iy: number, speed: number): Obstacle {
  const s: TrekState = t.s;
  if (!damaged(t, COMPUTER) && ramflag <= 0) {
    const sx: number = Math.trunc(x - dx);
    const sy: number = Math.trunc(y - dy);
    t.io.printf('Computer reports navigation error; ' +
      '%s stopped at %d,%d\n',
    s.Ship.shipname, sx, sy);
    s.Ship.energy = Math.trunc(s.Ship.energy - s.Param.stopengy * speed);
    return { hit: 'stopped', ix: sx, iy: sy };
  }
  /* test for a black hole */
  if (s.Sect[ix][iy] === HOLE) return { hit: 'hole', ix, iy };
  return { hit: 'ram', ix, iy };
}
