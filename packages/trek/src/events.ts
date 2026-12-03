/*
 * events.ts: a TypeScript port of BSD trek(6), from events.c.
 * Ported from NetBSD src/games/trek (trunk 7a9ca154a8f6144307865f23390a3c63b400b801): events.c 1.11 2009/05/24.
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
 * @file Causing time to elapse: energy eaten and regenerated, and every
 * event that falls due processed in date order: supernovas, tractor beams,
 * attacks on starbases, distress calls, enslavement, Klingon
 * reproduction, galaxy snapshots, attacks during a rest, and repairs.
 *
 * Deviation: the snapshot is a copy of the state (state.ts), not a block
 * of bytes.
 *
 * @module
 */
import { attack } from './attack.js';
import { compkldist } from './compkl.js';
import {
  Device, DOCKED, E_ATTACK, E_ENSLV, E_EVENT, E_FIXDV, E_GHOST, E_HIDDEN, E_ISSUE, E_KATSB, E_KDESB, E_LRTB, E_REPRO, E_SNAP,
  E_SNOVA, KLINGON, L_NOTIME, LIFESUP, MAXDISTR, MAXEVENTS, MAXKLQUAD, NQUADS, NSECTS, Q_DISTRESSED, Q_SYSTEM, SINS, SSRADIO,
  Systemname,
} from './consts.js';
import type { Trek } from './context.js';
import { damaged } from './damaged.js';
import { dumpssradio } from './dumpssradio.js';
import { getynpar } from './getpar.js';
import { initquad, sector } from './initquad.js';
import { killb } from './kill.js';
import { lose } from './lose.js';
import { franf, ranf } from './rand.js';
import { reschedule, schedule, unschedule, xresched, xsched } from './schedule.js';
import { snova } from './snova.js';
import { snapshot_take, type Kling, type Quad, type TrekEvent, type TrekState, type XY } from './state.js';

/** The first event due before a date, as the scan of the event list finds it. */
interface EventNext {
  /** The date of the event found, or the date scanned to when none falls due. */
  xdate: number;
  /** The slot of the event found; the slot passed in when none falls due (the C's `ev`). */
  ev: number;
  /** The slot of the event found, or -1 when none falls due. */
  evnum: number;
}

/** Where the search around a full quadrant stopped, its loop counters as the C leaves them. */
interface QuadNeighbour {
  /** The row the search stopped at. */
  i: number;
  /** The column the search stopped at: past the full quadrant's column + 1 when no neighbour will do. */
  j: number;
  /** The last quadrant looked at: the neighbour found, when one was. */
  q: Quad;
}

/**
 * Reads one quadrant of the galaxy.
 *
 * @param s - The game state.
 * @param x - The quadrant row.
 * @param y - The quadrant column.
 * @returns The quadrant at x,y.
 */
function quad_get(s: TrekState, x: number, y: number): Quad {
  return (s.Quad[x] as Quad[])[y] as Quad;
}

/**
 * Reads one entry of the event list.
 *
 * @param s - The game state.
 * @param n - The index into Event[].
 * @returns The event at index n.
 */
function event_get(s: TrekState, n: number): TrekEvent {
  return s.Event[n] as TrekEvent;
}

/**
 * Causes time to elapse: processes every event that falls due, in date order, then eats and regenerates energy.
 *
 * CAUSE TIME TO ELAPSE
 *
 * This routine does a hell of a lot.  It elapses time, eats up
 * energy, regenerates energy, processes any events that occur,
 * and so on.
 *
 * 'timewarp' is set if called in a time warp.
 *
 * C: `events()` in events.c.
 *
 * @param t - The game: state, terminal and random numbers.
 * @param timewarp - Nonzero when called in a time warp, which skips the energy accounting.
 * @returns Always 0, as the C's int return.
 */
export async function events(t: Trek, timewarp: number): Promise<number> {
  const s: TrekState = t.s;
  const { Move, Now, Ship } = s;
  let ev: number = -1;
  let e: number;

  // if nothing happened, just allow for any Klingons killed
  if (Move.time <= 0.0) {
    Now.time = Now.resource / Now.klings;
    return 0;
  }

  // indicate that the cloaking device is now working
  Ship.cloakgood = 1;

  // idate is the initial date
  const idate: number = Now.date;

  // schedule attacks if resting too long
  if (Move.time > 0.5 && Move.resting) schedule(t, E_ATTACK, 0.5, 0, 0, 0);

  // scan the event list
  while (true) {
    // xdate is the date of the current event
    const { xdate, ev: found, evnum }: EventNext = eventNext_find(t, idate + Move.time, ev);
    ev = found;
    e = ev;
    eventDate_reach(t, xdate);

    // check for out of time
    if (Now.time <= 0.0) await lose(t, L_NOTIME);
    eventTrace_say(t, evnum, e, xdate);

    // if evnum < 0, no events occurred
    if (evnum < 0) break;

    // otherwise one did.  Find out what it is
    const taken: number | Promise<number> = event_take(t, e, { xdate, idate });
    const restcancel: number = typeof taken === 'number' ? taken : await taken;

    if (restcancel && Move.resting && (await getynpar(t, 'Spock: Shall we cancel our rest period'))) Move.time = xdate - idate;
  }

  events_settle(t, timewarp);
  return 0;
}

/**
 * Moves the date up to the next event's, the Federation's resources spent by the Klingons in between.
 *
 * C: part of `events()` in events.c (find the time between events).
 *
 * @param t - The game.
 * @param xdate - The date of the event.
 */
function eventDate_reach(t: Trek, xdate: number): void {
  // find the time between events
  const rtime: number = xdate - t.s.Now.date;

  // decrement the magic "Federation Resources" pseudo-variable
  t.s.Now.resource -= t.s.Now.klings * rtime;
  // and recompute the time left
  t.s.Now.time = t.s.Now.resource / t.s.Now.klings;

  // move us up to the next date
  t.s.Now.date = xdate;
}

/**
 * Traces the event that fell due, when tracing is on.
 *
 * @param t - The game.
 * @param evnum - The event's slot, or -1 when none fell due.
 * @param e - The event's slot.
 * @param xdate - Its date.
 */
function eventTrace_say(t: Trek, evnum: number, e: number, xdate: number): void {
  if (evnum < 0 || !t.s.Trace) return;
  const one: TrekEvent = event_get(t.s, e);
  t.io.printf('xdate = %.2f, evcode %d params %d %d %d\n', xdate, one.evcode, one.x, one.y, one.systemname);
}

/**
 * Ends the elapse: an attack scheduled for a rest period is unscheduled, and outside a time warp the energy is settled.
 *
 * @param t - The game.
 * @param timewarp - Nonzero when called in a time warp.
 */
function events_settle(t: Trek, timewarp: number): void {
  // unschedule an attack during a rest period
  const e: number = t.s.Now.eventptr[E_ATTACK] as number;
  if (e !== -1) unschedule(t, e);

  if (!timewarp) energy_settle(t);
}

/** The dates an event is taken between: its own, and the date the elapse began at. */
interface EventWhen {
  /** The date of the event. */
  xdate: number;
  /** The date the elapse began at. */
  idate: number;
}

/**
 * Takes one event that fell due. A promise only when the event awaits the game (the C's calls that print or ask);
 * else the rest-cancel count at once.
 */
type EventTaker = (t: Trek, e: number, when: EventWhen) => number | Promise<number>;

/**
 * Takes the event in a slot by its code; a code with nothing to do is taken at once.
 *
 * C: part of `events()` in events.c (the switch on the event code).
 *
 * @param t - The game.
 * @param e - The event's slot.
 * @param when - The event's date and the date the elapse began.
 * @returns The rest-cancel count, or a promise of it when the event awaits the game.
 */
function event_take(t: Trek, e: number, when: EventWhen): number | Promise<number> {
  const eventTaker_found: EventTaker | undefined = EVENT_TAKERS.get(event_get(t.s, e).evcode & E_EVENT);
  if (eventTaker_found === undefined) return 0;
  return eventTaker_found(t, e, when);
}

/**
 * A supernova happens, and the next is scheduled.
 *
 * C: part of `events()` in events.c (case E_SNOVA).
 *
 * @param t - The game.
 * @param e - The event's slot.
 * @returns 0: no rest is cancelled.
 */
async function supernova_take(t: Trek, e: number): Promise<number> {
  // cause the supernova to happen
  await snova(t, -1, 0);
  // and schedule the next one
  xresched(t, e, E_SNOVA, 1);
  return 0;
}

/**
 * A long range tractor beam: when it pulls the ship, the new quadrant is set up and the move cut short.
 *
 * C: part of `events()` in events.c (case E_LRTB).
 *
 * @param t - The game.
 * @param e - The event's slot.
 * @param when - The event's date and the date the elapse began.
 * @returns 0 at once when the beam does not pull; else a promise of 0.
 */
function tractorBeam_take(t: Trek, e: number, when: EventWhen): number | Promise<number> {
  if (!tractorBeam_pull(t, e)) return 0;
  return pulledQuadrant_enter(t, when);
}

/**
 * Sets up the quadrant the tractor beam pulled the ship into, and truncates the move time.
 *
 * @param t - The game.
 * @param when - The event's date and the date the elapse began.
 * @returns 0: no rest is cancelled.
 */
async function pulledQuadrant_enter(t: Trek, when: EventWhen): Promise<number> {
  await initquad(t, 0);
  // truncate the move time
  t.s.Move.time = when.xdate - when.idate;
  return 0;
}

/**
 * Klingons destroy a starbase, when there is one to destroy.
 *
 * C: part of `events()` in events.c (case E_KDESB).
 *
 * @param t - The game.
 * @param e - The event's slot.
 * @returns 0 at once when there is no base; else a promise of 0.
 */
function starbaseLoss_take(t: Trek, e: number): number | Promise<number> {
  const target: XY | null = starbaseLoss_target(t, e);
  if (target === null) return 0;
  return starbase_kill(t, target);
}

/**
 * Destroys the starbase in a quadrant.
 *
 * @param t - The game.
 * @param target - The quadrant.
 * @returns 0: no rest is cancelled.
 */
async function starbase_kill(t: Trek, target: XY): Promise<number> {
  await killb(t, target.x, target.y);
  return 0;
}

/**
 * Klingons attack during a rest period; out of one, the attack is forgotten.
 *
 * C: part of `events()` in events.c (case E_ATTACK).
 *
 * @param t - The game.
 * @param e - The event's slot.
 * @returns 0 at once when not resting; else a promise of 0.
 */
function restAttack_take(t: Trek, e: number): number | Promise<number> {
  if (!t.s.Move.resting) {
    unschedule(t, e);
    return 0;
  }
  return restAttack_fight(t, e);
}

/**
 * The Klingons attack the resting ship, and the next attack is scheduled.
 *
 * @param t - The game.
 * @param e - The event's slot.
 * @returns 0: no rest is cancelled.
 */
async function restAttack_fight(t: Trek, e: number): Promise<number> {
  await attack(t, 1);
  reschedule(t, e, 0.5);
  return 0;
}

/**
 * A snapshot of the galaxy is taken, and the next scheduled.
 *
 * C: part of `events()` in events.c (case E_SNAP).
 *
 * @param t - The game.
 * @param e - The event's slot.
 * @returns 0: no rest is cancelled.
 */
function snapshot_record(t: Trek, e: number): number {
  xresched(t, e, E_SNAP, 1);
  t.s.Etc.snapshot = snapshot_take(t.s);
  t.s.Game.snap = 1;
  return 0;
}

/**
 * Finds the first event, ghosts aside, that falls due before a date.
 *
 * C: part of `events()` in events.c (find the first event that has happened).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param until - The date to scan to: the end of this move.
 * @param last - The slot found by the last scan, kept when none falls due.
 * @returns The date and slot of the event found, and -1 in evnum when none falls due.
 */
function eventNext_find(t: Trek, until: number, last: number): EventNext {
  let xdate: number = until;
  let ev: number = last;
  let evnum: number = -1;
  for (let i: number = 0; i < MAXEVENTS; i++) {
    const one: TrekEvent = event_get(t.s, i);
    if (one.evcode === 0 || one.evcode & E_GHOST) continue;
    if (one.date < xdate) {
      xdate = one.date;
      ev = i;
      evnum = i;
    }
  }
  return { xdate, ev, evnum };
}

/**
 * Schedules the next long range tractor beam, and pulls the ship to the quadrant it picks.
 *
 * The beam cannot take hold while docked, and a pull to the quadrant the ship is in moves nothing.
 * Pulled, the ship is put in a random sector of its new quadrant; the caller lays the quadrant out
 * and truncates the move time.
 *
 * C: part of `events()` in events.c (case E_LRTB).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param e - The event's slot.
 * @returns True when the ship was pulled to a new quadrant.
 */
function tractorBeam_pull(t: Trek, e: number): boolean {
  const s: TrekState = t.s;
  let i: number;
  let ix: number;
  let iy: number = 0;

  // schedule the next one
  xresched(t, e, E_LRTB, s.Now.klings);
  // LRTB cannot occur if we are docked
  if (s.Ship.cond === DOCKED) return false;
  // pick a new quadrant
  i = ranf(t.rnd, s.Now.klings) + 1;
  for (ix = 0; ix < NQUADS; ix++) {
    for (iy = 0; iy < NQUADS; iy++) {
      const q: Quad = quad_get(t.s, ix, iy);
      if (q.stars >= 0) if ((i -= q.klings) <= 0) break;
    }
    if (i <= 0) break;
  }

  // test for LRTB to same quadrant
  if (s.Ship.quadx === ix && s.Ship.quady === iy) return false;

  // nope, dump him in the new quadrant
  s.Ship.quadx = ix;
  s.Ship.quady = iy;
  t.io.printf('\n%s caught in long range tractor beam\n', s.Ship.shipname);
  t.io.printf('*** Pulled to quadrant %d,%d\n', s.Ship.quadx, s.Ship.quady);
  s.Ship.sectx = ranf(t.rnd, NSECTS);
  s.Ship.secty = ranf(t.rnd, NSECTS);
  return true;
}

/**
 * Whether the starbase in a quadrant already has its destruction scheduled.
 *
 * C: part of `events()` in events.c (see if already distressed).
 *
 * @param t - The game.
 * @param ix - The quadrant row.
 * @param iy - The quadrant column.
 * @returns True when an E_KDESB event names that quadrant.
 */
function baseDistressed_is(t: Trek, ix: number, iy: number): boolean {
  for (let j: number = 0; j < MAXEVENTS; j++) {
    const one: TrekEvent = event_get(t.s, j);
    if ((one.evcode & E_EVENT) !== E_KDESB) continue;
    if (one.x === ix && one.y === iy) return true;
  }
  return false;
}

/**
 * Finds a starbase with Klingons beside it and no attack on it yet, and schedules the attack and the base's destruction.
 *
 * With no bases left the event is forgotten; with no base to attack it waits a while for Klingons to move in.
 *
 * C: part of `events()` in events.c (case E_KATSB).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param ev - The event's slot (the C's `e = ev`).
 * @returns The rest-cancel count: 1 when Uhura reported the distress signal, else 0.
 */
function starbaseAttack_schedule(t: Trek, ev: number): number {
  const s: TrekState = t.s;
  let i: number;
  let ix: number = 0;
  let iy: number = 0;

  // if out of bases, forget it
  if (s.Now.bases <= 0) {
    unschedule(t, ev);
    return 0;
  }

  // check for starbase and Klingons in same quadrant
  for (i = 0; i < s.Now.bases; i++) {
    ix = (s.Now.base[i] as XY).x;
    iy = (s.Now.base[i] as XY).y;
    // see if a Klingon exists in this quadrant
    const q: Quad = quad_get(t.s, ix, iy);
    if (q.klings <= 0) continue;

    // see if already distressed
    if (baseDistressed_is(t, ix, iy)) continue;

    // got a potential attack
    break;
  }
  if (i >= s.Now.bases) {
    // not now; wait a while and see if some Klingons move in
    reschedule(t, ev, 0.5 + 3.0 * franf(t.rnd));
    return 0;
  }
  // schedule a new attack, and a destruction of the base
  xresched(t, ev, E_KATSB, 1);
  const e: number = xsched(t, E_KDESB, 1, ix, iy, 0);

  // report it if we can
  if (!damaged(t, SSRADIO)) {
    t.io.printf('\nUhura:  Captain, we have received a distress signal\n');
    t.io.printf('  from the starbase in quadrant %d,%d.\n', ix, iy);
    return 1;
  }
  // SSRADIO out, make it so we can't see the distress call but it's still there!!!
  event_get(t.s, e).evcode |= E_HIDDEN;
  return 0;
}

/**
 * Ends a Klingon's attack on a starbase, and names the quadrant whose base falls.
 *
 * Spock reports a base lost in this quadrant; the caller destroys it.
 *
 * C: part of `events()` in events.c (case E_KDESB).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param e - The event's slot.
 * @returns The quadrant of the base to destroy, or null when the base has gone or the Klingons went home.
 */
function starbaseLoss_target(t: Trek, e: number): XY | null {
  const s: TrekState = t.s;
  unschedule(t, e);
  const one: TrekEvent = event_get(t.s, e);
  const q: Quad = quad_get(t.s, one.x, one.y);
  // if the base has mysteriously gone away, or if the Klingon got tired and went home, ignore this event
  if (q.bases <= 0 || q.klings <= 0) return null;
  // are we in the same quadrant?
  if (one.x === s.Ship.quadx && one.y === s.Ship.quady) {
    // yep, kill one in this quadrant
    t.io.printf('\nSpock: ');
    return { x: s.Ship.quadx, y: s.Ship.quady };
  }
  // kill one in some other quadrant
  return { x: one.x, y: one.y };
}

/**
 * Schedules the next distress call, and puts a starsystem under attack.
 *
 * C: part of `events()` in events.c (case E_ISSUE).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param e - The event's slot.
 * @returns The rest-cancel count: 1 when Uhura reported the attack, else 0.
 */
function distressCall_issue(t: Trek, e: number): number {
  const s: TrekState = t.s;
  let i: number;
  let ix: number = 0;
  let iy: number = 0;
  let q: Quad;

  xresched(t, e, E_ISSUE, 1);
  // if we already have too many, throw this one away
  if (s.Ship.distressed >= MAXDISTR) return 0;
  // try a bunch of times to find something suitable
  q = quad_get(t.s, 0, 0);
  for (i = 0; i < 100; i++) {
    ix = ranf(t.rnd, NQUADS);
    iy = ranf(t.rnd, NQUADS);
    q = quad_get(t.s, ix, iy);
    // need a quadrant which is not the current one, which has some inhabited stars which are not
    // already under attack, which is not supernova'ed, and which has some Klingons in it
    if (!((ix === s.Ship.quadx && iy === s.Ship.quady) || q.stars < 0 || q.qsystemname & Q_DISTRESSED || (q.qsystemname & Q_SYSTEM) === 0 || q.klings <= 0)) break;
  }
  // can't seem to find one; ignore this call
  if (i >= 100) return 0;

  // got one!!  Schedule its enslavement
  s.Ship.distressed++;
  const slave: number = xsched(t, E_ENSLV, 1, ix, iy, q.qsystemname);
  q.qsystemname = slave | Q_DISTRESSED;

  // tell the captain about it if we can
  if (!damaged(t, SSRADIO)) {
    t.io.printf('\nUhura: Captain, starsystem %s in quadrant %d,%d is under attack\n', Systemname[event_get(t.s, slave).systemname] as string, ix, iy);
    return 1;
  }
  // if we can't tell him, make it invisible
  event_get(t.s, slave).evcode |= E_HIDDEN;
  return 0;
}

/**
 * Enslaves a starsystem still held by Klingons, and schedules the first Klingon born there.
 *
 * C: part of `events()` in events.c (case E_ENSLV).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param e - The event's slot.
 * @returns The rest-cancel count: always 0, as this case never asks.
 */
function system_enslave(t: Trek, e: number): number {
  const s: TrekState = t.s;
  unschedule(t, e);
  // see if current distress call still active
  const one: TrekEvent = event_get(t.s, e);
  const q: Quad = quad_get(t.s, one.x, one.y);
  if (q.klings <= 0) {
    // no Klingons, clean up
    // restore the system name
    q.qsystemname = one.systemname;
    return 0;
  }

  // play stork and schedule the first baby
  const slot: number = schedule(t, E_REPRO, (s.Param.eventdly[E_REPRO] as number) * franf(t.rnd), one.x, one.y, one.systemname);

  // report the disaster if we can
  const baby: TrekEvent = event_get(t.s, slot);
  if (!damaged(t, SSRADIO)) {
    t.io.printf("\nUhura:  We've lost contact with starsystem %s\n", Systemname[baby.systemname] as string);
    t.io.printf('  in quadrant %d,%d.\n', baby.x, baby.y);
  } else {
    baby.evcode |= E_HIDDEN;
  }
  return 0;
}

/**
 * Has a Klingon born in an enslaved system's quadrant, or next door when it is full.
 *
 * C: part of `events()` in events.c (case E_REPRO).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param e - The event's slot.
 * @returns The rest-cancel count: always 0, as this case never asks.
 */
function klingon_reproduce(t: Trek, e: number): number {
  const s: TrekState = t.s;
  let q: Quad;

  // see if distress call is still active
  const one: TrekEvent = event_get(s, e);
  q = quad_get(s, one.x, one.y);
  if (q.klings <= 0) {
    unschedule(t, e);
    q.qsystemname = one.systemname;
    return 0;
  }
  xresched(t, e, E_REPRO, 1);
  // reproduce one Klingon
  let ix: number = one.x;
  let iy: number = one.y;
  if (s.Now.klings === 127) {
    // full right now
    return 0;
  }
  if (q.klings >= MAXKLQUAD) {
    // this quadrant not ok, pick an adjacent one
    const next: QuadNeighbour = quadNeighbour_find(s, ix, iy, q);
    q = next.q;
    // cannot create another yet
    if (next.j > iy + 1) return 0;
    ix = next.i;
    iy = next.j;
  }
  // deliver the child
  q.klings++;
  s.Now.klings++;
  if (ix === s.Ship.quadx && iy === s.Ship.quady) {
    // we must position Klingon
    const r: XY = sector(t);
    ix = r.x;
    iy = r.y;
    (s.Sect[ix] as string[])[iy] = KLINGON;
    const k: Kling = s.Etc.klingon[s.Etc.nkling++] as Kling;
    k.x = ix;
    k.y = iy;
    k.power = s.Param.klingpwr;
    k.srndreq = 0;
    const first: Kling = s.Etc.klingon[0] as Kling;
    compkldist(t, first.dist === first.avgdist ? 0 : 1);
  }

  // recompute time left
  s.Now.time = s.Now.resource / s.Now.klings;
  return 0;
}

/**
 * Searches the quadrants around a full one, row by row, for one neither full nor gone supernova.
 *
 * C: part of `events()` in events.c (case E_REPRO, the adjacent quadrant).
 *
 * @param s - The game state.
 * @param ix - The full quadrant's row.
 * @param iy - The full quadrant's column.
 * @param q - The full quadrant, kept when no neighbour is looked at.
 * @returns Where the search stopped: a column past iy + 1 means no neighbour will do.
 */
function quadNeighbour_find(s: TrekState, ix: number, iy: number, q: Quad): QuadNeighbour {
  let i: number;
  let j: number = 0;
  let last: Quad = q;
  for (i = ix - 1; i <= ix + 1; i++) {
    if (i < 0 || i >= NQUADS) continue;
    for (j = iy - 1; j <= iy + 1; j++) {
      if (j < 0 || j >= NQUADS) continue;
      last = quad_get(s, i, j);
      // check for this quad ok (not full & no snova)
      if (last.klings >= MAXKLQUAD || last.stars < 0) continue;
      break;
    }
    if (j <= iy + 1) break;
  }
  return { i, j, q: last };
}

/**
 * Finishes a device's repair, with what its fix brings: life support reserves, a SINS that needs a base, the radio's backlog.
 *
 * C: part of `events()` in events.c (case E_FIXDV).
 *
 * @param t - The game: state, terminal and random numbers.
 * @param e - The event's slot.
 * @returns The rest-cancel count: dumpssradio()'s for the subspace radio, else 0.
 */
function device_repair(t: Trek, e: number): number {
  const s: TrekState = t.s;
  let restcancel: number = 0;
  const i: number = event_get(t.s, e).systemname;
  unschedule(t, e);

  // de-damage the device
  const device: Device = Device[i] as Device;
  t.io.printf('%s reports repair work on the %s finished.\n', device.person, device.name);

  // handle special processing upon fix
  switch (i) {
    case LIFESUP:
      s.Ship.reserves = s.Param.reserves;
      break;

    case SINS:
      if (s.Ship.cond === DOCKED) break;
      t.io.printf('Spock has tried to recalibrate your Space Internal Navigation System,\n');
      t.io.printf('  but he has no standard base to calibrate to.  Suggest you get\n');
      t.io.printf('  to a starbase immediately so that you can properly recalibrate.\n');
      s.Ship.sinsbad = 1;
      break;

    case SSRADIO:
      restcancel = dumpssradio(t);
      break;
  }
  return restcancel;
}

/**
 * Eats the cloaking device's energy, regenerates shields and energy, and draws on life support when it is damaged.
 *
 * C: part of `events()` in events.c (the tail, outside a time warp).
 *
 * @param t - The game: state, terminal and random numbers.
 */
function energy_settle(t: Trek): void {
  const s: TrekState = t.s;
  // eat up energy if cloaked
  if (s.Ship.cloaked) s.Ship.energy = Math.trunc(s.Ship.energy - s.Param.cloakenergy * s.Move.time);

  // regenerate resources
  const rtime: number = 1.0 - Math.exp(-s.Param.regenfac * s.Move.time);
  s.Ship.shield = Math.trunc(s.Ship.shield + (s.Param.shield - s.Ship.shield) * rtime);
  s.Ship.energy = Math.trunc(s.Ship.energy + (s.Param.energy - s.Ship.energy) * rtime);

  // decrement life support reserves
  if (damaged(t, LIFESUP) && s.Ship.cond !== DOCKED) s.Ship.reserves -= s.Move.time;
}

/** What each event does, by its code; a code not here does nothing. */
const EVENT_TAKERS: ReadonlyMap<number, EventTaker> = new Map<number, EventTaker>([
  [E_SNOVA, supernova_take],
  [E_LRTB, tractorBeam_take],
  [E_KATSB, starbaseAttack_schedule],
  [E_KDESB, starbaseLoss_take],
  [E_ISSUE, distressCall_issue],
  [E_ENSLV, system_enslave],
  [E_REPRO, klingon_reproduce],
  [E_SNAP, snapshot_record],
  [E_ATTACK, restAttack_take],
  [E_FIXDV, device_repair],
]);
