import { coachDef, economy, lessonStations, map, SETS, SLOTS, STAGES } from '../domain/content';
import { DayEngine } from '../domain/day_engine';
import { DayProgram } from '../domain/program';
import { cellKey, manhattan, sameCell } from '../domain/pathfinding';
import type { Booking, Cell, DayReport, GameState, Station, Tick } from '../domain/types';
import { secToTicks } from './game_clock';
import { stream, type Rng } from './rng';
import { newMover, Traffic, type Mover } from './traffic';

export const SLOT_TICKS = secToTicks(economy.slotSec);
export const OPENING_TICKS = secToTicks(economy.openingSec);
export const CLOSING_TICKS = secToTicks(economy.closingSec);
const L = economy.lesson;
/** 每一段先留時間走過去，再開始第一組。一個「拍」是做一組的時間；每個項目八拍，做和休息交替。 */
const LEAD = secToTicks(L.leadSec);
const BEAT = secToTicks(L.setSec);
const ITEM = LEAD + BEAT * SETS * 2;
const WARM = secToTicks(L.warmSec);
/** 六段各在什麼時候結束：熱身（含走進來）、四個項目（含換位置）、核心。最後一段結束就下課，剩下的時間換班。 */
export const STAGE_END: readonly Tick[] = [0, 1, 2, 3, 4].map((k) => WARM + k * ITEM).concat(WARM + 4 * ITEM + secToTicks(L.coreSec));
const STAGE_MIN = [L.warmMin, L.itemMin, L.itemMin, L.itemMin, L.itemMin, L.coreMin];
const LEAVE_AT = STAGE_END[STAGES - 1]!;
/** 上一班離開後，下一班可以提早一點進來熱身。 */
const ENTER_EARLY = secToTicks(2);
/** 提早多久到、在等候區坐著。 */
const ARRIVE_EARLY = secToTicks(4.5);
const PERSON_SPEED = 5 / 20;
const COACH_SPEED = 5.2 / 20;
/** 離下一站還很遠時走快一點，從深蹲架走到窗邊才來得及做第一組。 */
const FAST = 1.4;
/** 熱身結束前多久，要走遠路的人先起身。 */
const HEAD_START = secToTicks(0.8);
/** 上一班的人離開墊子這一帶，下一班就可以進來了。 */
const MAT_Y = Math.max(...map.mats.list.slice(0, map.mats.fixed + 1).map((c) => c.cell.y)) + 2;

export type PersonState = 'ENTER' | 'SEAT' | 'TO_CLASS' | 'CLASS' | 'LEAVE' | 'GONE';
export type BubbleKind = 'TIP' | 'GREET' | 'TIRED';
export interface Person extends Mover {
  role: 'MEMBER' | 'LEAD';
  ref: string;
  name: string;
  look: number;
  goal: string;
  booking: Booking;
  /** 這堂課的六段，和現在站的位子。 */
  plan: Station[];
  spot: Cell;
  state: PersonState;
  seat: Cell | null;
  bornAt: Tick;
  arriveAt: Tick;
  tipAt: Tick | null;
  index: number;
  /** 這堂課的第幾位；兩個人上課時第 0 位先做、第 1 位先休息。 */
  nth: number;
}
/** 現在做到第幾組。working 是輪到他做，不然就是休息；progress 是這一拍過了多少（0–1）。 */
export interface SetInfo { set: number; working: boolean; progress: number }
export interface CoachActor extends Mover { role: 'COACH'; ref: string; name: string; spot: Cell; booking: Booking | null; inPlace: boolean; index: number }
export type Actor = Person | CoachActor;
export type SimEvent = { kind: 'slot' | 'join' | 'renew' | 'leave' | 'bonus' | 'move'; text: string };

/**
 * 現場：只負責演出來，錢和會員都交給 DayEngine。
 * 每人佔一格、不能互相穿過；會員走右邊進、左邊出，教練走員工門。
 */
export class StudioSim {
  readonly engine: DayEngine;
  tick: Tick = 0;
  phase: 'OPENING' | 'SERVICE' | 'CLOSING' | 'DONE' = 'OPENING';
  people: Person[] = [];
  readonly coaches: CoachActor[];
  result: { state: GameState; report: DayReport } | null = null;
  readonly events: SimEvent[] = [];
  /** 檢查用：沒趕上站位的人次、最久卡住的 tick。 */
  readonly stats = { late: 0, spawned: 0, maxBlocked: 0, forced: 0 };
  private readonly outside: Person[] = [];
  private readonly traffic: Traffic;
  private readonly r: Rng;
  private seq = 0;
  private evSeen = 0;
  /** 今天每堂課做哪四個項目，照學員的訓練計畫排。 */
  readonly program: DayProgram;

  /** 走遠路的人，到了才慢下來。 */
  private readonly rush = new Set<string>();
  private walk(m: Mover, goal: Cell, v: number): 'arrived' | 'moving' | 'blocked' {
    if (m.path.length > 4) this.rush.add(m.id);
    const r = this.traffic.advance(m, [goal], this.rush.has(m.id) ? v * FAST : v, this.tick);
    if (r === 'arrived') this.rush.delete(m.id);
    return r;
  }

  constructor(state: GameState) {
    this.engine = new DayEngine(state);
    this.program = new DayProgram(() => this.engine.sheet.bookings, (id) => { const m = this.engine.member(id); return m ? { goal: m.goal, lessons: m.lessons } : { goal: this.engine.lead(id)?.goal ?? 'FIT', lessons: 0 }; });
    this.r = stream(state.gameSeed, `floor:${state.day}`);
    this.coaches = this.engine.coachIds.map((id, i) => ({
      ...newMover(`c:${id}`, map.coachRest[i]!), role: 'COACH' as const, ref: id, name: coachDef(id).name, spot: map.coachRest[i]!, booking: null, inPlace: false, index: i,
    }));
    this.traffic = new Traffic({
      width: map.width, height: map.height,
      movers: () => [...this.coaches, ...this.people],
      passable: (m, c) => this.passable(m as Actor, c),
      priority: (m) => this.priority(m as Actor),
      settled: (m) => this.settled(m as Actor),
      extraCost: (c) => this.extraCost(c),
      canYield: (m) => this.canYield(m as Actor),
    });
    this.queueArrivals(0);
  }

  /** 目前第幾格；開店前是 -1，最後一格結束後是 SLOTS。 */
  get slot(): number { return this.tick < OPENING_TICKS ? -1 : Math.min(SLOTS, Math.floor((this.tick - OPENING_TICKS) / SLOT_TICKS)); }
  get slotProgress(): number { return this.slot < 0 || this.slot >= SLOTS ? 0 : ((this.tick - OPENING_TICKS) % SLOT_TICKS) / SLOT_TICKS; }
  /** 現在做到第幾段（0 熱身、1–4 項目、5 核心），下課換班時是 STAGES。 */
  get stage(): number { const t = this.into; return t < 0 ? 0 : STAGE_END.findIndex((e) => t < e) === -1 ? STAGES : STAGE_END.findIndex((e) => t < e); }
  /** 這一段做了多少（0–1）。 */
  get stageProgress(): number { const k = this.stage, t = this.into; if (t < 0 || k >= STAGES) return 0; const a = k ? STAGE_END[k - 1]! : 0; return (t - a) / (STAGE_END[k]! - a); }
  private get into(): number { return this.slot < 0 || this.slot >= SLOTS ? -1 : (this.tick - OPENING_TICKS) % SLOT_TICKS; }
  /**
   * 遊戲裡的幾點（帶小數）。時鐘跟著課走：熱身是前 5 分鐘、每個項目 12.5 分鐘、核心是最後 5 分鐘，
   * 換班的那幾秒停在整點。
   */
  get hour(): number {
    if (this.slot < 0) return economy.openHour;
    if (this.slot >= SLOTS) return economy.openHour + SLOTS;
    const k = this.stage;
    const min = k >= STAGES ? 60 : STAGE_MIN.slice(0, k).reduce((a, b) => a + b, 0) + STAGE_MIN[k]! * this.stageProgress;
    return economy.openHour + this.slot + min / 60;
  }
  get totalTicks(): number { return OPENING_TICKS + SLOTS * SLOT_TICKS + CLOSING_TICKS; }

  private slotStart(s: number): Tick { return OPENING_TICKS + s * SLOT_TICKS; }

  // ───────── 走路規則 ─────────
  rackOf(b: Booking): number { return this.program.rackOf(b); }
  /** 這個項目的第幾拍（0–7）；還在走過去時是 -1，不是項目時是 null。 */
  private get beat(): number | null {
    const k = this.stage;
    if (this.into < 0 || k < 1 || k >= STAGES - 1) return null;
    const t = this.into - STAGE_END[k - 1]! - LEAD;
    return t < 0 ? -1 : Math.floor(t / BEAT);
  }
  /** 這位會員現在做到第幾組、是做還是休息。熱身、核心和換班時是 null。 */
  setOf(p: Person): SetInfo | null {
    const b = this.beat;
    if (b === null || p.booking.slot !== this.slot) return null;
    const turn = p.nth % 2;
    if (b < 0) return { set: 1, working: false, progress: 0 };
    return { set: Math.floor(b / 2) + 1, working: b % 2 === turn, progress: ((this.into - STAGE_END[this.stage - 1]! - LEAD) % BEAT) / BEAT };
  }
  /** 這個時段現在做到第幾組（全店同一個拍子），不是項目時是 0。 */
  get setNow(): number { const b = this.beat; return b === null ? 0 : Math.max(0, Math.floor(b / 2)) + 1; }
  /** 輪到這堂課的第幾位在做；一個人上課時，休息就是 1。還沒開始是 -1。 */
  get turnNow(): number { const b = this.beat; return b === null || b < 0 ? -1 : b % 2; }
  /** 兩個人一起上的團課才會換位子；一個人上課在原地休息。 */
  private pairs(b: Booking): boolean { return b.kind === 'GROUP' && economy.groupMax <= 2 && b.memberIds.length + b.leadIds.length > 1; }
  /** 現在該站的格子：輪到做的人站上去，另一個人在旁邊休息。 */
  private spotOf(p: Person): Cell {
    const st = this.stationOf(p);
    if (!st.rest || !this.pairs(p.booking)) return st.member;
    const b = this.beat;
    return (b === null || b < 0 ? 0 : b % 2) === p.nth % 2 ? st.member : st.rest;
  }
  /** 熱身的前半和後半：滾筒只有兩支，一半的人先滾、另一半先拉筋，中途交換。 */
  rollingNow(p: Person): boolean {
    const t = p.booking.slot === this.slot && this.into >= 0 ? this.into : 0;
    const first = t < WARM * 0.72;
    return ((p.plan[0]!.mat ?? 0) % 2 === 0) === first;
  }
  /** 臨時多鋪的墊子：熱身和核心時同時超過固定張數才有，下課收起來。 */
  tempMats(): number[] {
    const out = new Set<number>();
    for (const p of this.people) {
      if (p.state === 'LEAVE' || p.state === 'GONE') continue;
      const st = this.stationOf(p);
      if (st.mat !== undefined && st.mat >= map.mats.fixed) out.add(st.mat);
    }
    return [...out];
  }
  /** 正在被舉的架子；槓的兩端這時不能站人。 */
  liftingRacks(): number[] { return this.people.filter((p) => p.state === 'CLASS' && this.stationOf(p).item === 'SQUAT').map((p) => this.rackOf(p.booking)); }
  /** 這位會員現在該在哪一站。還沒上課的先去熱身的位子。 */
  stationOf(p: Person): Station { return p.plan[p.booking.slot > this.slot ? 0 : Math.min(this.stage, STAGES - 1)]!; }
  private passable(m: Actor, c: Cell): boolean {
    const z = map.zone(c);
    if (z === '#') return false;
    if (m.role === 'COACH') return z === 'T' || z === 'G' || z === 'S' ? !this.isKeepOut(c) : false;
    if (this.isKeepOut(c)) return false;
    switch (m.state) {
      case 'ENTER': case 'SEAT': return z === 'N' || z === 'A';
      case 'TO_CLASS': case 'CLASS': return z === 'N' || z === 'A' || z === 'I' || z === 'T';
      default: return z === 'T' || z === 'O' || z === 'X';
    }
  }
  private isKeepOut(c: Cell): boolean { return this.liftingRacks().some((i) => map.racks[i]!.keepOut.some((k) => sameCell(k, c))); }
  private priority(m: Actor): number {
    if (m.role === 'COACH') return m.index;
    // 換手時做完的人先退開，休息好的才站得上去
    const base = m.state === 'LEAVE' ? 100 : m.state === 'TO_CLASS' ? (this.turnNow >= 0 && this.setOf(m)?.working === false ? 150 : 200) : 300;
    return base + (m.index % 100);
  }
  private settled(m: Actor): boolean { return m.role === 'COACH' ? m.inPlace : m.state === 'CLASS' || m.state === 'SEAT'; }
  private canYield(m: Actor): boolean { return !this.settled(m); }
  /** 有人會站的位子，走路時盡量繞開。 */
  private static readonly SPOTS: ReadonlySet<string> = new Set([...map.mats.list.slice(0, map.mats.fixed + 1).map((x) => x.cell), ...map.matCoach.RACK, map.matCoach.FLOOR, ...Object.values(map.spots).flatMap((s) => [s.member, s.coach, ...s.rest]), ...map.seats].map(cellKey));
  private extraCost(c: Cell): number { return StudioSim.SPOTS.has(cellKey(c)) ? 6 : 0; }

  // ───────── 時間 ─────────
  step(): void {
    if (this.phase === 'DONE') return;
    const prev = this.slot;
    this.tick++;
    const now = this.slot;
    if (now !== prev) {
      if (prev >= 0) this.finishSlot(prev);
      if (now < SLOTS) this.beginSlot(now); else this.phase = 'CLOSING';
    }
    if (this.phase === 'OPENING' && now >= 0) this.phase = 'SERVICE';
    const into = this.into;
    for (const k of [0, 1, 2, 3]) if (into === STAGE_END[k]! - (k ? BEAT - 4 : HEAD_START)) this.leaveEarly(now, k);
    if (STAGE_END.includes(into) && into !== LEAVE_AT) this.nextStage(now);
    if (into === LEAVE_AT) this.dismissClass(now);
    else if (this.beat !== null && (into - STAGE_END[this.stage - 1]! - LEAD) % BEAT === 0) this.swap(now);
    if (now + 1 < SLOTS && this.tick === this.slotStart(now + 1) - ARRIVE_EARLY - 1 && now >= 0) this.queueArrivals(now + 1);
    this.spawn();
    this.moveCoaches();
    this.movePeople();
    for (const a of [...this.coaches, ...this.people]) this.stats.maxBlocked = Math.max(this.stats.maxBlocked, a.blockedTicks);
    if (this.phase === 'CLOSING' && ((this.people.length === 0 && this.outside.length === 0) || this.tick >= this.totalTicks + secToTicks(20))) {
      this.stats.forced = this.people.length;
      this.people = [];
      this.result = this.engine.close();
      this.pullEvents();
      this.phase = 'DONE';
    }
  }

  private pullEvents(): void {
    for (; this.evSeen < this.engine.events.length; this.evSeen++) this.events.push(this.engine.events[this.evSeen]!);
  }
  private beginSlot(s: number): void {
    for (const b of this.engine.sheet.bookings) if (b.slot === s) b.status = 'NOW';
    // 臨時改約進來的人可能還沒排進場
    this.queueArrivals(s);
    this.assignCoaches(s);
  }
  private finishSlot(s: number): void {
    this.engine.completeSlot(s);
    this.pullEvents();
  }
  /** 換下一段：全班同時放下器材，學員和教練走到下一站。 */
  private nextStage(s: number): void {
    for (const p of this.people) {
      if (p.booking.slot !== s || (p.state !== 'CLASS' && p.state !== 'TO_CLASS')) continue;
      this.send(p);
    }
    this.assignCoaches(s);
  }
  /** 下一站很遠的人先動身：熱身快結束時，或一個人上課做完第四組之後（本來就是在休息）。 */
  private leaveEarly(s: number, k: number): void {
    for (const p of this.people) {
      if (p.booking.slot !== s || p.state !== 'CLASS' || (k > 0 && this.pairs(p.booking))) continue;
      const next = p.plan[k + 1]!, to = next.rest && this.pairs(p.booking) && p.nth % 2 ? next.rest : next.member;
      if (manhattan(p.cell, to) > 8) { p.spot = to; p.state = 'TO_CLASS'; }
    }
  }
  /** 一組做完：兩人上課的換手，做完的退到旁邊，休息好的站上去。 */
  private swap(s: number): void {
    for (const p of this.people) if (p.booking.slot === s && (p.state === 'CLASS' || p.state === 'TO_CLASS')) this.send(p);
  }
  private send(p: Person): void {
    const spot = this.spotOf(p);
    if (sameCell(spot, p.spot)) return;
    p.spot = spot;
    p.state = 'TO_CLASS';
  }
  private dismissClass(s: number): void {
    for (const p of [...this.people]) {
      if (p.booking.slot > s || p.state === 'LEAVE') continue;
      if (p.state !== 'CLASS') this.stats.late++;
      // 還沒走進訓練區的人直接從等候區回家：排進離開走道會穿過矮牆，所以讓他們先走完再出來
      if (map.zone(p.cell) === 'T' || map.zone(p.cell) === 'I' || p.state === 'CLASS') { p.state = 'LEAVE'; p.path = p.progress > 0 ? p.path.slice(0, 1) : []; p.tipAt = null; }
    }
    this.assignCoaches(s + 1, true);
  }

  // ───────── 會員 ─────────
  /** 這堂課第 i 位學員的六段。 */
  planOf(b: Booking, i = 0): Station[] {
    const key = `${b.id}:${i}`;
    let p = this.plans.get(key);
    if (!p) {
      const { warm: mat, core } = this.matOf(b, i);
      const duo = b.kind === 'GROUP' && economy.groupMax <= 2 ? i : undefined;
      p = lessonStations(this.program.itemsOf(b, i), b.space === 'RACK' ? map.matCoach.RACK[this.rackOf(b)]! : map.matCoach.FLOOR, mat, core, duo);
      this.plans.set(key, p);
    }
    return p;
  }
  private readonly plans = new Map<string, Station[]>();
  /**
   * 同一個時段的人各用一張墊子：熱身時深蹲架的兩堂先排、草皮的接著排；核心時照最後一項離墊子多遠排，近的坐裡面。
   * 臨時加進來的接在後面，排定後不會再換。
   */
  private readonly mats = new Map<number, { warm: string[]; core: string[] }>();
  private matOf(b: Booking, i: number): { warm: number; core: number } {
    const ids = (o: Booking): string[] => [...o.memberIds, ...o.leadIds].map((_, k) => `${o.id}:${k}`);
    let used = this.mats.get(b.slot);
    if (!used) {
      const all = this.engine.sheet.bookings.filter((o) => o.slot === b.slot);
      const first = map.mats.list[0]!.cell;
      const far = (o: Booking): number => { const c = this.program.itemsOf(o)[3]!.member; return Math.abs(c.x - first.x) + Math.abs(c.y - first.y); };
      used = { warm: [...all.filter((o) => o.space === 'RACK').sort((x, y) => this.rackOf(y) - this.rackOf(x)), ...all.filter((o) => o.space !== 'RACK')].flatMap(ids), core: [...all].sort((x, y) => far(x) - far(y)).flatMap(ids) };
      this.mats.set(b.slot, used);
    }
    const key = `${b.id}:${i}`, n = map.mats.list.length;
    if (!used.warm.includes(key)) { used.warm.push(key); used.core.push(key); }
    return { warm: used.warm.indexOf(key) % n, core: used.core.indexOf(key) % n };
  }
  private queued = new Set<string>();
  private queueArrivals(slot: number): void {
    const e = this.engine;
    let n = 0;
    // 練深蹲的先到：位子近，也不會等在團課的人後面
    for (const b of e.sheet.bookings.filter((x) => x.slot === slot).sort((x, y) => Number(y.space === 'RACK') - Number(x.space === 'RACK'))) {
      const ids = [...b.memberIds, ...b.leadIds];
      ids.forEach((id, i) => {
        const key = `${b.id}:${id}`;
        if (this.queued.has(key)) return;
        this.queued.add(key);
        const m = e.member(id);
        const l = e.lead(id);
        const src = m ?? l;
        if (!src) return;
        const plan = this.planOf(b, i);
        const start = Math.max(0, this.slotStart(slot));
        const early = Math.max(this.tick + 1, start - ARRIVE_EARLY + 14 * n + this.r.int(0, 5));
        n++;
        this.outside.push({
          ...newMover(`p:${++this.seq}`, map.doorIn), role: m ? 'MEMBER' : 'LEAD', ref: id, name: src.name, look: src.look, goal: src.goal,
          booking: b, plan, spot: plan[0]!.member, state: 'ENTER', seat: null, bornAt: this.tick, arriveAt: early,
          tipAt: m && this.r.next() < 0.3 ? start + this.r.int(WARM + LEAD, WARM + 3 * ITEM) : null, index: this.seq, nth: i,
        });
      });
    }
  }
  private spawn(): void {
    const p = this.outside.find((x) => x.arriveAt <= this.tick);
    if (!p || this.traffic.occupant(map.doorIn)) return;
    this.outside.splice(this.outside.indexOf(p), 1);
    p.cell = { ...map.doorIn };
    p.bornAt = this.tick;
    this.stats.spawned++;
    this.people.push(p);
  }
  private classOpen(p: Person): boolean { return this.tick >= this.slotStart(p.booking.slot) - (p.booking.slot ? ENTER_EARLY : 0); }
  /** 上一堂的人走光、位子空出來了才進場。 */
  private canEnter(p: Person): boolean {
    if (!this.classOpen(p)) return false;
    return !this.people.some((o) => o !== p && o.booking.slot < p.booking.slot && o.state === 'LEAVE' && map.zone(o.cell) === 'T' && o.cell.y <= MAT_Y);
  }
  private freeSeat(p: Person): Cell | null {
    const taken = new Set(this.people.filter((o) => o !== p && o.seat).map((o) => cellKey(o.seat!)));
    return map.seats.find((s) => !taken.has(cellKey(s))) ?? null;
  }
  private movePeople(): void {
    const order = [...this.people].sort((a, b) => this.priority(a) - this.priority(b));
    for (const p of order) {
      const over = p.booking.slot < this.slot || p.booking.status === 'DONE';
      switch (p.state) {
        case 'ENTER':
        case 'SEAT':
          if (this.canEnter(p)) { p.state = 'TO_CLASS'; p.seat = null; p.spot = this.spotOf(p); this.traffic.advance(p, [p.spot], PERSON_SPEED, this.tick); break; }
          p.seat ??= this.freeSeat(p);
          if (p.state === 'ENTER' && p.seat && this.traffic.advance(p, [p.seat], PERSON_SPEED, this.tick) === 'arrived') p.state = 'SEAT';
          break;
        case 'TO_CLASS':
          if (over && 'T'.includes(map.zone(p.cell)) && p.progress === 0) { p.state = 'LEAVE'; break; }
          if (this.walk(p, p.spot, PERSON_SPEED) === 'arrived') p.state = 'CLASS';
          break;
        case 'CLASS':
          if (over) p.state = 'LEAVE';
          break;
        case 'LEAVE': {
          // 走到入口又遇到下課：先走進訓練區，再從出口離開
          if (map.zone(p.cell) === 'I' || 'NA'.includes(map.zone(p.cell))) { p.state = 'TO_CLASS'; break; }
          if (this.traffic.advance(p, [map.doorOut], PERSON_SPEED, this.tick) === 'arrived') p.state = 'GONE';
          break;
        }
        default:
      }
    }
    if (this.people.some((p) => p.state === 'GONE')) this.people = this.people.filter((p) => p.state !== 'GONE');
  }

  // ───────── 教練 ─────────
  private assignCoaches(slot: number, early = false): void {
    for (const c of this.coaches) {
      const b = this.engine.sheet.at(c.ref, slot) ?? null;
      if (early && !b && slot < SLOTS) { c.booking = null; c.spot = map.coachRest[c.index]!; c.inPlace = false; continue; }
      c.booking = b;
      const spot = b ? this.planOf(b)[early ? 0 : Math.min(this.stage, STAGES - 1)]!.coach : map.coachRest[c.index]!;
      if (!sameCell(spot, c.spot)) { c.spot = spot; c.inPlace = false; }
    }
  }
  private moveCoaches(): void {
    for (const c of this.coaches) {
      // 重訓的教練等會員就位、舉起來前先站好
      if (this.walk(c, c.spot, COACH_SPEED) === 'arrived') c.inPlace = true;
      else if (c.progress > 0) c.inPlace = false;
    }
  }

  // ───────── 可以做的小事 ─────────
  bubbleOf(a: Actor): BubbleKind | null {
    const e = this.engine;
    if (a.role === 'COACH') return e.isTired(a.ref) && !e.rested.has(a.ref) && this.phase === 'SERVICE' ? 'TIRED' : null;
    if (a.role === 'LEAD') return !e.greeted.has(a.ref) && (a.state === 'ENTER' || a.state === 'SEAT' || a.state === 'TO_CLASS' || a.state === 'CLASS') ? 'GREET' : null;
    return (a.state === 'CLASS' || a.state === 'TO_CLASS') && a.booking.slot === this.slot && a.tipAt !== null && this.tick >= a.tipAt && this.tick < a.tipAt + secToTicks(10) && !e.tipped.has(a.ref) ? 'TIP' : null;
  }
  act(a: Actor): boolean {
    const k = this.bubbleOf(a);
    if (!k) return false;
    const e = this.engine;
    const ok = k === 'TIP' ? e.tip(a.ref) : k === 'GREET' ? e.greet(a.ref) : e.rest(a.ref);
    if (ok) this.events.push({ kind: 'bonus', text: k === 'TIP' ? `提醒${a.name}調整動作` : k === 'GREET' ? `招呼了新客${a.name}` : `請${a.name}喝口水` });
    return ok;
  }
  /** 臨時調課：只能改到下一格以後。 */
  askMove(memberId: string): { ok: boolean; text: string } {
    const m = this.engine.missed.find((x) => x.id === memberId);
    if (!m) return { ok: false, text: '' };
    const res = this.engine.askMove(memberId, Math.max(0, this.slot + 1));
    const text = res.ok ? `${m.name}改到 ${economy.openHour + res.slot!}:00` : res.reason === 'FULL' ? '後面的時段都滿了' : `${m.name}今天沒辦法改時間`;
    this.events.push({ kind: 'move', text });
    return { ok: res.ok, text };
  }
  /** 測試用：現在有沒有兩個人佔同一格、有沒有人站在不該去的區域。 */
  overlaps(): string[] {
    const seen = new Map<string, string>();
    const out: string[] = [];
    for (const a of [...this.coaches, ...this.people] as Actor[]) {
      for (const c of Traffic.cells(a)) {
        const k = cellKey(c);
        if (seen.has(k)) out.push(`${this.tick}: ${seen.get(k)} 和 ${a.id} 都在 ${k}`);
        seen.set(k, a.id);
      }
      const z = map.zone(a.cell);
      if (a.role === 'COACH' ? !'TGS'.includes(z) || z === '#' : 'GS#'.includes(z)) out.push(`${this.tick}: ${a.id} 站在 ${z}`);
    }
    return out;
  }
}
