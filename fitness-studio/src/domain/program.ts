import { economy, gearOf, goalDef, map, PART_ORDER, ringSpots, type Part, type PlanStep, type Spot } from './content';
import { cellKey } from './pathfinding';
import type { Booking, Cell, ItemKind } from './types';

/**
 * 每堂課做哪四個項目：照學員自己的訓練計畫（members.json 的 plan）走，順序是大肌群到小肌群。
 * 同一個小時最多三堂課，一起排：同一段不搶器材、不搶站位、走得到；被占用就換成練同一部位的動作，順序不變。
 */

/** 每個部位有哪些動作可以換。前面的比較常用。 */
export const PART_MOVES: Record<Part, readonly ItemKind[]> = {
  LEG: ['SQUAT', 'SLED', 'BOX', 'HEXBAR'],
  HIP: ['HEXBAR', 'KETTLEBELL'],
  BACK: ['PULLDOWN', 'ROW', 'TRX'],
  ARM: ['BENCH', 'DUMBBELL', 'CURL', 'RINGS', 'PLATE'],
  ABS: ['BALLPLANK', 'YOGABALL', 'BALL'],
  CARDIO: ['BIKE', 'ROPE', 'BAG', 'BALL', 'SLED', 'BOX'],
};

/** 兩個人目標不同時，先留兩份計畫都有的部位，不夠四個再照這個順序補。 */
const FILL: readonly Part[] = ['ARM', 'CARDIO', 'HIP', 'ABS'];
/** 這堂課的計畫。兩個人一起上時，用兩個人都適合的那一份。 */
export function sharedPlan(goals: readonly string[]): PlanStep[] {
  const ids = [...new Set(goals)];
  const plans = ids.map((g) => goalDef(g).plan);
  if (plans.length <= 1) return plans[0] ?? goalDef('FIT').plan;
  const has = (p: Part): PlanStep[] => plans.flatMap((x) => x.filter((s) => s.part === p));
  const parts = PART_ORDER.filter((p) => plans.every((x) => x.some((s) => s.part === p)));
  for (const p of FILL) if (parts.length < 4 && !parts.includes(p) && has(p).length) parts.push(p);
  // 兩份計畫的動作輪流排前面
  const zip = (a: readonly ItemKind[][]): ItemKind[] => [...new Set(Array.from({ length: 6 }, (_, i) => a.map((x) => x[i])).flat().filter((x): x is ItemKind => !!x))];
  return PART_ORDER.filter((p) => parts.includes(p)).map((part) => ({ part, moves: zip(has(part).map((s) => s.moves)) }));
}
export const partsOf = (plan: readonly PlanStep[]): Part[] => plan.map((s) => s.part);

export interface Trainee { goal: string; /** 上過幾堂，每堂換一個主角動作。 */ lessons: number }
interface Klass { duo: boolean; rack: number | null; plan: PlanStep[]; turn: number }

const key = cellKey;
const cellsOf = (s: Spot, duo: boolean): Cell[] => [s.member, s.coach, ...(duo ? s.rest : [])];
const gearKey = (s: Spot): string => gearOf(s.item) ?? s.id;
/** 兩堂課同一段用這兩站，會不會搶到。 */
export function clash(a: Spot, da: boolean, b: Spot, db: boolean): boolean {
  if (gearKey(a) === gearKey(b)) return true;
  const A = cellsOf(a, da).map(key), B = cellsOf(b, db).map(key), ka = a.keep.map(key), kb = b.keep.map(key);
  return A.some((c) => B.includes(c) || kb.includes(c)) || B.some((c) => ka.includes(c)) || ka.some((c) => kb.includes(c));
}
/** 走幾格會到；走不到是 99。 */
function steps(from: Cell, to: Cell, walls: ReadonlySet<string>): number {
  if (from.x === to.x && from.y === to.y) return 0;
  const seen = new Set([key(from)]);
  let edge: Cell[] = [from];
  for (let d = 1; edge.length; d++) {
    const next: Cell[] = [];
    for (const c of edge) for (const [x, y] of [[0, 1], [1, 0], [-1, 0], [0, -1]] as const) {
      const n = { x: c.x + x, y: c.y + y }, k = key(n);
      if (seen.has(k) || map.zone(n) !== 'T' || (walls.has(k) && !(n.x === to.x && n.y === to.y))) continue;
      if (n.x === to.x && n.y === to.y) return d;
      seen.add(k); next.push(n);
    }
    edge = next;
  }
  return 99;
}
const FREE = new Set<string>();
const memo = new Map<string, number>();
const plain = (a: Cell, b: Cell): number => { const k = `${key(a)}>${key(b)}`; let d = memo.get(k); if (d === undefined) memo.set(k, (d = steps(a, b, FREE))); return d; };

/** 熱身和核心都在窗邊的墊子，走路從這裡算。 */
const MAT = map.mats.list[1]!.cell;
/** 走這麼遠還來得及做第一組。 */
const EASY = 9, FAR = 15;
const walkCost = (d: number): number => (d > FAR ? 60 + d : d > EASY ? (d - EASY) * 1.1 : 0);

/** 這一格可以做的站，附上順位（越小越想做）。 */
function options(c: Klass, k: number): { s: Spot; cost: number }[] {
  const step = c.plan[k]!;
  if (c.rack !== null && k === 0) return [{ s: map.spots[`SQUAT_${c.rack}`]!, cost: 0 }];
  // 每堂課換一個主角；計畫沒寫到的同部位動作排在最後，器材被占用時才換過去
  const n = step.moves.length, first = c.turn % n;
  const rank = (it: ItemKind): number => { const i = step.moves.indexOf(it); return i >= 0 ? ((i - first + n) % n) * 1.6 : 7 + PART_MOVES[step.part].indexOf(it) * 0.3; };
  const items = [...new Set([...step.moves, ...PART_MOVES[step.part]])].filter((it) => it !== 'SQUAT');
  return items.flatMap((it) => Object.values(map.spots).filter((s) => s.item === it && (!c.duo || s.rest.length === 2)).map((s) => ({ s, cost: rank(it) })));
}

/** 同一個小時的幾堂課一起排。fixed 是已經開始、不能再改的課。回傳每堂課的四個項目。 */
function solve(classes: readonly Klass[], fixed: readonly { spots: Spot[]; duo: boolean }[]): Spot[][] {
  interface State { cost: number; got: Spot[][] }
  let beam: State[] = [{ cost: 0, got: classes.map(() => []) }];
  for (let k = 0; k < 4; k++) {
    const opts = classes.map((c) => options(c, k).filter((o) => !fixed.some((f) => clash(o.s, c.duo, f.spots[k]!, f.duo))));
    // 這一段所有不互相搶的組合
    let sets: { pick: Spot[]; cost: number }[] = [{ pick: [], cost: 0 }];
    for (const [i, c] of classes.entries()) sets = sets.flatMap((x) => opts[i]!.filter((o) => !x.pick.some((p, j) => clash(p, classes[j]!.duo, o.s, c.duo))).map((o) => ({ pick: [...x.pick, o.s], cost: x.cost + o.cost })));
    const next: State[] = [];
    for (const b of beam) for (const x of sets) {
      let cost = b.cost + x.cost;
      for (const [i, s] of x.pick.entries()) {
        const from = k ? b.got[i]![k - 1]!.member : MAT;
        cost += walkCost(plain(from, s.member));
        if (b.got[i]!.some((o) => o.item === s.item)) cost += 200;
      }
      next.push({ cost, got: b.got.map((g, i) => [...g, x.pick[i]!]) });
    }
    next.sort((a, b) => a.cost - b.cost);
    // 前面幾個再仔細看：別人都站定時，繞不繞得過去
    const all = (st: State): { duo: boolean; s: Spot }[] => [...classes.map((c, i) => ({ duo: c.duo, s: st.got[i]![k]! })), ...fixed.map((f) => ({ duo: f.duo, s: f.spots[k]! }))];
    const checked = next.slice(0, 60).map((st) => {
      const now = all(st);
      let extra = 0;
      for (const [i, c] of classes.entries()) {
        const mine = st.got[i]![k]!, from = k ? st.got[i]![k - 1]!.member : MAT;
        const walls = new Set([...now.filter((_, j) => j !== i).flatMap((o) => [...cellsOf(o.s, o.duo), ...o.s.keep]), mine.coach].map(key));
        const d = Math.max(steps(from, mine.member, walls), ...(c.duo ? mine.rest.map((r) => steps(from, r, walls)) : []));
        extra += walkCost(d) - walkCost(plain(from, mine.member));
      }
      return { ...st, cost: st.cost + extra };
    });
    beam = checked.sort((a, b) => a.cost - b.cost).slice(0, 24);
    if (!beam.length) throw new Error('排不出這個小時的課');
  }
  return beam[0]!.got;
}

/** 一天的課程內容。同一份預約表排出來的結果固定；臨時加進來的課會避開已經排好的。 */
export class DayProgram {
  private readonly racks = new Map<string, number>();
  private readonly done = new Map<string, Spot[]>();
  constructor(private readonly bookings: () => readonly Booking[], private readonly who: (id: string) => Trainee) {}

  /** 這堂用哪一座深蹲架：教練上一堂在哪個架子就留在那邊，不然用空的那個。排定後不會再換。 */
  rackOf(b: Booking): number {
    const got = this.racks.get(b.id);
    if (got !== undefined) return got;
    const all = this.bookings();
    const taken = all.filter((o) => o.slot === b.slot && this.racks.has(o.id)).map((o) => this.racks.get(o.id)!);
    const last = all.find((o) => o.slot === b.slot - 1 && o.coachId === b.coachId && o.space === 'RACK');
    const want = last ? this.racks.get(last.id) : undefined;
    const ix = want !== undefined && !taken.includes(want) ? want : taken.includes(0) ? 1 : 0;
    this.racks.set(b.id, ix);
    return ix;
  }
  private trainees(b: Booking): Trainee[] { return [...b.memberIds, ...b.leadIds].map((id) => this.who(id)); }
  /** 這堂課照哪一份計畫上。 */
  planOf(b: Booking): PlanStep[] { return sharedPlan(this.trainees(b).map((t) => t.goal)); }
  /** 這堂課的四個項目。團課上限三人以上時改用六站循環，每個人不一樣。 */
  itemsOf(b: Booking, nth = 0): Spot[] {
    if (b.kind === 'GROUP' && economy.groupMax > 2) return ringSpots(nth);
    if (!this.done.has(b.id)) {
      const same = this.bookings().filter((o) => o.slot === b.slot);
      const todo = same.filter((o) => !this.done.has(o.id) && !(o.kind === 'GROUP' && economy.groupMax > 2));
      const isDuo = (o: Booking): boolean => o.kind === 'GROUP';
      const klass = (o: Booking): Klass => ({ duo: isDuo(o), rack: o.space === 'RACK' ? this.rackOf(o) : null, plan: this.planOf(o), turn: Math.max(0, ...this.trainees(o).map((t) => t.lessons)) });
      const got = solve(todo.map(klass), same.filter((o) => this.done.has(o.id)).map((o) => ({ spots: this.done.get(o.id)!, duo: isDuo(o) })));
      todo.forEach((o, i) => this.done.set(o.id, got[i]!));
    }
    return this.done.get(b.id)!;
  }
}
