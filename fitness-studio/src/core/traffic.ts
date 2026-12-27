import { cellKey, findCheapPath, sameCell } from '../domain/pathfinding';
import type { Cell, Tick } from '../domain/types';

/**
 * 人與人的碰撞與讓路。
 *
 * 規則：
 * - 每個人佔一格；走動途中同時佔著原本那格和要去的那格，所以任何時刻都不會有兩個人在同一格。
 * - 站定的客人（排隊、等餐、內用、看貨架）是障礙，其他人繞路。
 * - 走路的人每到一格就重新看路：前面有人就等，等久了改走別條。
 * - 迎面對上時，優先順序低的人退到最近的空格讓路（店長 > 店員 > 離店客 > 其他客人；閒著的人最先讓）。
 * 全部依固定順序計算，不用亂數，可重播。
 */
export interface Mover {
  id: string;
  cell: Cell;
  /** 接下來要走的格子；progress > 0 時 path[0] 是正在走進去的那一格。 */
  path: Cell[];
  progress: number;
  /** 想走卻走不了的連續 tick 數。 */
  blockedTicks: number;
  yieldGoal: Cell | null;
  yieldUntil: Tick;
  /** 讓給誰。 */
  yieldFor?: Mover | null;
  avoidCell: Cell | null;
  avoidUntil: Tick;
}

export const newMover = (id: string, cell: Cell): Mover => ({
  id,
  cell: { ...cell },
  path: [],
  progress: 0,
  blockedTicks: 0,
  yieldGoal: null,
  yieldUntil: 0,
  avoidCell: null,
  avoidUntil: 0,
});

export interface TrafficEnv {
  width: number;
  height: number;
  movers(): Mover[];
  /** 店面格局與區域是否允許這個人走這格（不看其他人）。 */
  passable(m: Mover, c: Cell): boolean;
  /** 數字小的先走；每個人都不同。 */
  priority(m: Mover): number;
  /** 站定不讓的人，別人要繞開。 */
  settled(m: Mover): boolean;
  /** 留給人站的格子（排隊、取餐、座位、貨架前）多算一點成本，走路時優先走通道。 */
  extraCost(c: Cell): number;
  /** 現在能不能請他讓一步。 */
  canYield(m: Mover): boolean;
}

export type MoveResult = 'arrived' | 'moving' | 'blocked';

const STEP = 10;
const PATIENT_TICKS = 10; // 等半秒還不動就找別條路
const STUCK_TICKS = 30; // 對方卡著 1.5 秒就請他讓

export class Traffic {
  constructor(private readonly env: TrafficEnv) {}

  static cells(m: Mover): Cell[] {
    return m.progress > 0 && m.path[0] ? [m.cell, m.path[0]] : [m.cell];
  }

  occupant(c: Cell, except?: Mover): Mover | null {
    for (const o of this.env.movers()) {
      if (o === except) continue;
      if (sameCell(o.cell, c)) return o;
      if (o.progress > 0 && o.path[0] && sameCell(o.path[0], c)) return o;
    }
    return null;
  }

  /** 只看格局，走不走得到（用來分辨「永遠到不了」和「現在被人擋住」）。 */
  layoutReachable(m: Mover, from: Cell, goals: readonly Cell[]): boolean {
    return findCheapPath(from, goals, (c) => (this.env.passable(m, c) ? 1 : null), this.env.width, this.env.height) !== null;
  }

  plan(m: Mover, goals: readonly Cell[], tick: Tick, avoidEveryone = false): Cell[] | null {
    const goalSet = new Set(goals.map(cellKey));
    const mine = this.env.priority(m);
    const extra = new Map<string, number | null>();
    for (const o of this.env.movers()) {
      if (o === m) continue;
      const settled = this.env.settled(o);
      for (const c of Traffic.cells(o)) {
        if (settled || avoidEveryone) extra.set(cellKey(c), null);
        else extra.set(cellKey(c), this.env.priority(o) < mine ? 20 : 8);
      }
    }
    if (m.avoidCell && tick < m.avoidUntil) {
      const k = cellKey(m.avoidCell);
      if (extra.get(k) !== null) extra.set(k, 100);
    }
    return findCheapPath(
      m.cell,
      goals,
      (c) => {
        if (!this.env.passable(m, c)) return null;
        const k = cellKey(c);
        const e = extra.get(k);
        if (e === null) return goalSet.has(k) ? STEP + 100 : null;
        return STEP + this.env.extraCost(c) + (e ?? 0);
      },
      this.env.width,
      this.env.height,
    );
  }

  /** 往目標走一個 tick。 */
  advance(m: Mover, wanted: readonly Cell[], speed: number, tick: Tick): MoveResult {
    if (m.progress > 0 && m.path[0]) {
      m.progress += speed;
      if (m.progress >= 1 - 1e-9) {
        m.cell = m.path.shift()!;
        m.progress = 0;
      }
      m.blockedTicks = 0;
      return 'moving';
    }
    let goals = wanted;
    if (m.yieldGoal) {
      if (sameCell(m.cell, m.yieldGoal)) {
        if (tick < m.yieldUntil && !this.passed(m, wanted, tick)) {
          m.path = [];
          return 'blocked';
        }
        m.yieldGoal = null;
      } else if (tick > m.yieldUntil + 60) m.yieldGoal = null;
      else goals = [m.yieldGoal];
    }
    if (goals.some((g) => sameCell(g, m.cell))) {
      m.path = [];
      m.blockedTicks = 0;
      return 'arrived';
    }
    const path = this.plan(m, goals, tick);
    if (!path || !path[0]) {
      m.path = [];
      m.blockedTicks++;
      return 'blocked';
    }
    const other = this.occupant(path[0], m);
    if (!other) return this.go(m, path, speed);

    // 前面有人：等、請對方讓、或改走別條
    m.path = path;
    m.blockedTicks++;
    if (other.progress === 0 && !other.yieldGoal && this.env.canYield(other)) {
      const first = this.env.priority(m) < this.env.priority(other);
      const stuckOnMe = other.path[0] && sameCell(other.path[0], m.cell);
      if (first || (other.blockedTicks >= STUCK_TICKS && m.blockedTicks >= STUCK_TICKS && !stuckOnMe)) {
        const asked = this.askToYield(other, m, new Set([cellKey(m.cell), ...path.map(cellKey)]), tick, 0);
        // 對方被夾住退不了，就換自己退開讓他先過
        if (!asked && !m.yieldGoal && this.env.canYield(m)) {
          if (stuckOnMe) this.askToYield(m, other, new Set([cellKey(other.cell), ...other.path.map(cellKey)]), tick, 5);
          else this.letOut(other, m, path, tick);
        }
      }
    }
    if (m.blockedTicks >= PATIENT_TICKS) {
      const detour = this.plan(m, goals, tick, true);
      if (detour && detour[0] && detour.length <= path.length + 10 && !this.occupant(detour[0], m)) {
        m.avoidCell = { ...path[0] };
        m.avoidUntil = tick + 60;
        return this.go(m, detour, speed);
      }
    }
    return 'blocked';
  }

  /** 讓路的對象已經不在我要走的前三格，就不用再等。 */
  private passed(m: Mover, wanted: readonly Cell[], tick: Tick): boolean {
    const by = m.yieldFor;
    if (!by || tick % 3) return false;
    const path = this.plan(m, wanted, tick)?.slice(0, 3);
    if (!path?.length) return false;
    const his = new Set([by.cell, ...by.path].map(cellKey));
    return !his.has(cellKey(m.cell)) && !path.some((c) => his.has(cellKey(c)));
  }

  private go(m: Mover, path: Cell[], speed: number): 'moving' {
    m.path = path;
    m.progress = Math.min(speed, 1 - 1e-6);
    m.blockedTicks = 0;
    return 'moving';
  }

  /**
   * x 站在死角，唯一的出路就是 m 現在站的格子（例如店長停在取餐區最裡面）：
   * m 先退開，x 從那裡走出來，m 再進去。
   */
  private letOut(x: Mover, m: Mover, route: Cell[], tick: Tick): void {
    const avoid = new Set([cellKey(m.cell), ...route.map(cellKey)]);
    const out = this.nearestFree(x, avoid, m);
    if (!out) return;
    if (!this.askToYield(m, x, new Set([...avoid, ...out.path.map(cellKey)]), tick, 5)) return;
    x.yieldGoal = { ...out.path[out.path.length - 1]! };
    x.yieldUntil = tick + 40 + out.path.length * 8;
    x.yieldFor = m;
  }

  /** 從 x 出發，最近一個不在 avoid 裡的空格；ignore 是等一下會走開的人。 */
  private nearestFree(x: Mover, avoid: Set<string>, ignore?: Mover): { path: Cell[] } | null {
    const seen = new Set<string>([cellKey(x.cell)]);
    const queue: Cell[][] = [[x.cell]];
    while (queue.length) {
      const path = queue.shift()!;
      const c = path[path.length - 1]!;
      if (path.length > 1 && !avoid.has(cellKey(c))) return { path: path.slice(1) };
      for (const s of [[0, 1], [1, 0], [-1, 0], [0, -1]] as const) {
        const next = { x: c.x + s[0], y: c.y + s[1] };
        const k = cellKey(next);
        if (seen.has(k) || !this.env.passable(x, next)) continue;
        const o = this.occupant(next, x);
        if (o && o !== ignore) continue;
        seen.add(k);
        queue.push([...path, next]);
      }
    }
    return null;
  }

  /** 請 x 讓路：退到最近、不在對方路線上的空格；自己被夾住就請旁邊的人先退。 */
  private askToYield(x: Mover, by: Mover, route: Set<string>, tick: Tick, depth: number): boolean {
    const env = this.env;
    const spot = this.nearestFree(x, route);
    if (spot) {
      x.yieldGoal = { ...spot.path[spot.path.length - 1]! };
      x.yieldUntil = tick + 20 + spot.path.length * 8;
      x.yieldFor = by;
      return true;
    }
    if (depth >= 5) return false;
    let asked = false;
    for (const s of [[0, 1], [1, 0], [-1, 0], [0, -1]] as const) {
      const y = this.occupant({ x: x.cell.x + s[0], y: x.cell.y + s[1] }, x);
      if (!y || y === by || y.yieldGoal || y.progress > 0 || !env.canYield(y)) continue;
      asked = this.askToYield(y, by, new Set([...route, cellKey(x.cell)]), tick, depth + 1) || asked;
    }
    return asked;
  }
}
