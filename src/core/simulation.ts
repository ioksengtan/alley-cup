import { secToTicks, TICKS_PER_SEC } from './game_clock';
import { cellOpen, type Content } from '../domain/content';
import {
  acceptanceProbability,
  clamp,
  pacePhase,
  adGuests,
  expectedCandidates,
  generateCandidates,
  rushExtraCandidates,
  segmentById,
  type Candidate,
} from '../domain/customers';
import { consumeFEFO, expireLots, inventoryValue, makeLot, stockQty } from '../domain/inventory';
import { Ledger, summarize } from '../domain/ledger';
import { fixedCostDue } from '../domain/daily_plan';
import { adAfterDay, investCost, JOBS, ownedUpgrades, planClerks, planRoster, shopContent } from '../domain/shop';
import { cellKey, sameCell } from '../domain/pathfinding';
import { buildReport, guestsLost } from '../domain/report';
import { nextReputation, scoreFromSatisfaction } from '../domain/reputation';
import { newMover, Traffic, type Mover } from './traffic';
import type {
  AdRun,
  Cell,
  ClerkJob,
  ClerkSpec,
  DayMetrics,
  DayRow,
  DayPlan,
  DayReport,
  GameState,
  HoldKind,
  LossReason,
  Money,
  ProductId,
  RetailId,
  SegmentId,
  StationId,
  StockId,
  TableId,
  Tick,
  WorkKind,
} from '../domain/types';

// ───────────────────────── 型別 ─────────────────────────

export type ItemKind = HoldKind | 'DIRTY_CUP' | 'GOODS';

export interface Item {
  id: string;
  kind: ItemKind;
  cost: Money;
  bonusStations: number;
  penalty: number;
  product?: RetailId;
  qty?: number;
  /** 誰開機做的：店員只收自己做的東西。 */
  by?: ActorId;
  /** 在置物檯上累計放了幾個 tick；拿起來再放回去會接著算。 */
  heldTicks?: number;
  /** 已經因為放太久扣過分。 */
  stale?: boolean;
}

export type ActorId = 'P1' | `CLERK_${ClerkJob}`;

export type StationPhase = 'EMPTY' | 'PROCESSING' | 'READY' | 'WASTE';

export interface StationState {
  id: StationId;
  phase: StationPhase;
  itemId: string | null;
  startTick: Tick;
  readyTick: Tick;
  wasteClearTick: Tick;
}

export interface Cup {
  orderId: string;
  product: 'DR01' | 'DR02';
  container: 'CLEAN_CUP' | 'TAKEOUT_CUP';
  hasEspresso: boolean;
  hasMilk: boolean;
  cost: Money;
  bonusStations: number;
  penalty: number;
  ready: boolean;
}

export type CustomerState =
  | 'TO_SHELF'
  | 'AT_SHELF'
  | 'QUEUED'
  | 'TO_PICKUP'
  | 'WAIT_PICKUP'
  | 'TO_SEAT'
  | 'SEATED'
  | 'LEAVING';

export interface Customer extends Mover {
  candidateId: string;
  segment: SegmentId;
  product: ProductId;
  state: CustomerState;
  target: Cell | null;
  patienceLeft: number;
  patienceMax: number;
  waitTicks: number;
  orderId: string | null;
  holdingRetail: boolean;
  seat: TableId | null;
  seatLeft: number;
  shelfWaitLeft: number;
  bubble: string | null;
  bubbleUntil: Tick;
  happy: boolean | null;
  cand: Candidate;
  tutorial: boolean;
}

export type OrderStatus = 'ACCEPTED' | 'READY' | 'DELIVERED' | 'ABANDONED';

export interface Order {
  id: string;
  seq: number;
  customerId: string;
  product: 'DR01' | 'DR02';
  service: 'TAKEOUT' | 'DINE_IN';
  price: Money;
  status: OrderStatus;
  acceptTick: Tick;
  cupSlot: number | null;
  reason?: LossReason;
}

export interface Task {
  target: StationId;
  /** 指定置物檯的哪一格；不指定就自動挑。 */
  slot?: number;
  waitedTicks: number;
}

export type ActionKind =
  | 'START_GRIND'
  | 'START_EXTRACT'
  | 'START_STEAM'
  | 'PICKUP'
  | 'SERVE_ESPRESSO'
  | 'SERVE_MILK'
  | 'SERVE_LATTE'
  | 'PUT_HOLD'
  | 'TAKE_HOLD'
  | 'CASHIER'
  | 'TAKE_GOODS'
  | 'RETURN_GOODS'
  | 'RESTOCK'
  | 'TAKE_DIRTY'
  | 'DROP_DIRTY'
  | 'DELIVER';

export interface ActorAction {
  kind: ActionKind;
  target: StationId;
  slot?: number;
  startTick: Tick;
  endTick: Tick;
}

/** 會動手做事的人：店長和店員共用同一套取放、加工、佔位規則。 */
export interface Actor extends Mover {
  id: ActorId;
  facing: Cell;
  heldItemId: string | null;
  action: ActorAction | null;
  waiting: boolean;
}

export interface Player extends Actor {
  id: 'P1';
  tasks: Task[];
  pendingMove: Cell | null;
  moveGoal: Cell | null;
}

/** 店員：一天只做一種工作（GDD 9.2），沒事就去待命格。 */
export interface Clerk extends Actor {
  id: `CLERK_${ClerkJob}`;
  job: ClerkJob;
  spec: ClerkSpec;
  /** 「讓我接手」：做完手上的事就停下來待命。 */
  paused: boolean;
  tasksDone: number;
  /** 真的在做事（含走去做事）的 tick。 */
  busyTicks: number;
}

/** 離店客人在門口留下的一句話，只給畫面用，不佔位置。 */
export interface Echo {
  cell: Cell;
  text: string;
  happy: boolean | null;
  until: Tick;
}

export type Command =
  | { type: 'MOVE'; cell: Cell }
  | { type: 'STEP'; dir: Cell }
  | { type: 'INTERACT'; target: StationId; slot?: number }
  | { type: 'INTERACT_HERE' }
  | { type: 'CANCEL_TASKS' }
  | { type: 'DISCARD' }
  /** 不指定 job 就是全部店員。 */
  | { type: 'CLERK_PAUSE'; paused: boolean; job?: ClerkJob }
  | { type: 'SKIP_TUTORIAL' };

export interface LoggedCommand {
  tick: Tick;
  seq: number;
  cmd: Command;
}

export type DayPhase = 'TUTORIAL' | 'OPENING' | 'SERVICE' | 'CLOSE' | 'DONE';

export interface Feedback {
  tick: Tick;
  text: string;
  kind: 'info' | 'warn' | 'good' | 'bad';
}

export interface DomainEvent {
  tick: Tick;
  type: string;
  [key: string]: unknown;
}

export interface DayOptions {
  tutorial?: boolean;
}

const NO_TABLES = { TABLE_1: false, TABLE_2: false, TABLE_3: false, TABLE_4: false, TABLE_5: false, TABLE_6: false };
const SHELF_OF: Record<RetailId, 'SHELF_A' | 'SHELF_B'> = { RET01: 'SHELF_A', RET02: 'SHELF_B' };
const RETAIL_STOCK: Record<RetailId, StockId> = { RET01: 'BOTTLED_MILK', RET02: 'COOKIE' };
const HOLDABLE: readonly ItemKind[] = ['GROUNDS', 'ESPRESSO', 'MILK', 'LATTE'];
/** 店員最多佔幾格置物檯，留位置給店長。 */
const CLERK_HOLD_MAX = 2;
/** 被人擋住多久後，店長放棄這件待辦並提示（GDD 8.2：超時提示而非永久卡死）。 */
const GIVE_UP_SEC = 15;
/** 完整日報留幾天；存檔放在瀏覽器裡，空間有限。 */
const REPORTS_KEPT = 8;

// ───────────────────────── 單日模擬 ─────────────────────────

/**
 * 純邏輯的一天營業。不依賴 Phaser、DOM 或畫面幀率，可在測試中直接跑。
 * 同一份開店狀態 + 同一串指令（含 tick）重播，結果相同。
 */
const nextTo = (a: Cell, b: Cell): boolean => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;

export class DaySim {
  readonly content: Content;
  readonly day: number;
  readonly seed: string;
  readonly plan: DayPlan;
  readonly opening: GameState;
  /** 營業中的店鋪狀態（庫存、現金在打烊結算時才寫入）。 */
  readonly game: GameState;
  readonly ledger: Ledger;

  tick: Tick = 0;
  phase: DayPhase;
  phaseStartTick: Tick = 0;
  serviceTicks: number;
  closeTicks: number;
  openingTicks: number;
  serviceElapsed = 0;

  candidates: Candidate[];
  nextCandidate = 0;
  customers: Customer[] = [];
  queue: string[] = [];
  orders: Order[] = [];
  items: Record<string, Item> = {};
  stations: Record<StationId, StationState>;
  cups: (Cup | null)[];
  player: Player;
  /** 今天上班的店員，每種工作最多一位。 */
  clerks: Clerk[] = [];
  /** 會自己跑的機器（磨豆、每個萃取頭、奶泡）。 */
  readonly machines: StationId[];
  /** 每個萃取頭。 */
  readonly heads: StationId[];
  readonly tables: TableId[];
  readonly adRun: AdRun | null;
  /** 置物檯每格放的東西（item id）。 */
  hold: (string | null)[];
  echoes: Echo[] = [];
  readonly traffic: Traffic;

  shelf: Record<RetailId, number> = { RET01: 0, RET02: 0 };
  reservedRetail: Record<RetailId, number> = { RET01: 0, RET02: 0 };
  cleanCups: number;
  tableDirty: Record<TableId, boolean> = { ...NO_TABLES };
  seatTaken: Partial<Record<TableId, string | null>> = {};
  sink = 0;
  sinkReadyTick = 0;

  tutorial: { active: boolean; step: number; spawned: number; doneTick: Tick | null };

  metrics: DayMetrics;
  events: DomainEvent[] = [];
  feedback: Feedback[] = [];
  commandLog: LoggedCommand[] = [];
  report: DayReport | null = null;
  result: GameState | null = null;

  private pending: Command[] = [];
  private cmdSeq = 0;
  private idSeq = 0;
  private orderSeq = 0;

  /** content 給原店就好，這裡會依開店狀態換成擴充後的店。 */
  constructor(shop: Content, opening: GameState, plan: DayPlan, opts: DayOptions = {}) {
    const content = shopContent(shop, ownedUpgrades(opening));
    this.content = content;
    const ids = Object.keys(content.stations) as StationId[];
    this.machines = ids.filter((id) => ['GRINDER', 'ESPRESSO', 'MILK'].includes(content.stations[id].kind));
    this.heads = ids.filter((id) => content.stations[id].kind === 'ESPRESSO');
    this.tables = ids.filter((id): id is TableId => content.stations[id].kind === 'TABLE');
    this.adRun = plan.rescue ? null : opening.ad ?? null;
    this.opening = structuredClone(opening);
    this.game = structuredClone(opening);
    this.plan = structuredClone(plan);
    this.day = opening.day;
    this.seed = `${opening.gameSeed}:day${opening.day}`;
    this.ledger = new Ledger(this.day);
    const e = content.economy;
    this.serviceTicks = secToTicks(e.serviceSec);
    this.closeTicks = secToTicks(e.closeGraceSec);
    this.openingTicks = secToTicks(e.openingSec);
    this.cleanCups = e.cleanCups;

    if (plan.rescue) {
      // 保底開店：免費 4 份豆與外帶杯，收店即失效。
      const r = e.rescue;
      this.game.lots.push(makeLot(`RESCUE${this.day}B`, 'BEAN', r.freeBeans, 0, this.day, 1));
      this.game.lots.push(makeLot(`RESCUE${this.day}C`, 'TAKEOUT_CUP', r.freeCups, 0, this.day, 1));
    }

    const count = plan.rescue ? e.rescue.customers : expectedCandidates(content, opening.reputation);
    // 保底開店固定 4 位客人，不加尖峰客
    const rushExtra = plan.rescue ? 0 : rushExtraCandidates(content, opening.reputation);
    const ad = this.adRun ? { run: this.adRun, count: adGuests(content, opening.reputation, this.adRun) } : null;
    this.candidates = generateCandidates(content, this.seed, count, e.serviceSec, rushExtra, !plan.rescue, ad);

    // 開店前把貨架補到容量（從倉庫拿）。
    for (const r of ['RET01', 'RET02'] as RetailId[]) {
      const cap = content.stations[SHELF_OF[r]].capacity ?? 3;
      this.shelf[r] = Math.min(cap, stockQty(this.game.lots, RETAIL_STOCK[r]));
    }

    const stations = {} as Record<StationId, StationState>;
    for (const id of Object.keys(content.stations) as StationId[]) {
      stations[id] = { id, phase: 'EMPTY', itemId: null, startTick: 0, readyTick: 0, wasteClearTick: 0 };
    }
    this.stations = stations;
    this.cups = Array.from({ length: content.stations.SERVE.capacity ?? 3 }, () => null);
    this.hold = Array.from({ length: content.stations.HOLD.capacity ?? 3 }, () => null);

    this.player = {
      ...newMover('P1', content.map.spawn),
      id: 'P1',
      facing: { x: 0, y: 1 },
      heldItemId: null,
      tasks: [],
      action: null,
      pendingMove: null,
      waiting: false,
      moveGoal: null,
    };
    // 固定順序：同一份班表不管先後怎麼選，重播都一樣
    const working = planClerks(plan);
    for (const job of JOBS.filter((j) => working.includes(j))) {
      this.clerks.push({
        ...newMover(`CLERK_${job}`, content.map.standbyCells[job]),
        id: `CLERK_${job}`,
        facing: { x: 0, y: 1 },
        heldItemId: null,
        action: null,
        waiting: false,
        job,
        spec: content.staff[job],
        paused: false,
        tasksDone: 0,
        busyTicks: 0,
      });
    }
    const map = content.map;
    const stays = new Set(
      [...map.queueCells, ...map.pickupCells, ...Object.values(map.seatCells), ...Object.values(map.shelfBrowseCells)].map(cellKey),
    );
    this.traffic = new Traffic({
      width: content.map.width,
      height: content.map.height,
      movers: () => this.movers(),
      passable: (m, c) => cellOpen(content.map, c, this.isStaff(m)),
      priority: (m) => this.movePriority(m),
      settled: (m) => this.isSettled(m),
      extraCost: (c) => (stays.has(cellKey(c)) ? 6 : 0),
      canYield: (m) => this.canYield(m),
    });

    this.metrics = {
      effectiveTicks: 0,
      walkTicks: 0,
      stationWaitTicks: 0,
      stationBusyTicks: {},
      successWaitTicks: [],
      failWaitTicks: [],
      candidates: this.candidates.length,
      accepted: 0,
      delivered: 0,
      retailSold: 0,
      drinksSold: { DR01: 0, DR02: 0 },
      lost: {
        price_rejected: 0,
        out_of_stock: 0,
        queue_full: 0,
        no_seat: 0,
        queue_timeout: 0,
        order_timeout: 0,
        shelf_empty: 0,
        closed: 0,
      },
      stockoutByProduct: {},
      priceRejectByProduct: {},
      qualitySum: 0,
      qualityCount: 0,
      satisfaction: [],
      clerkTasks: 0,
      holdPut: 0,
      holdWasted: 0,
      staff: {},
      playerTicks: {},
      espressoWaitTicks: 0,
      pickupFullTicks: 0,
      dirtyTicks: 0,
      ...(this.adRun ? { ad: { came: 0, served: 0, lost: 0, margin: 0 } } : {}),
    };

    const tutorial = Boolean(opts.tutorial) && !plan.rescue;
    this.tutorial = { active: tutorial, step: 0, spawned: 0, doneTick: null };
    this.phase = tutorial ? 'TUTORIAL' : 'OPENING';
    this.emit('day_started', { day: this.day, seed: this.seed, candidates: this.candidates.length });
  }

  // ───────────── 公開 API ─────────────

  /** 排入指令；在下一個 tick 開頭依序處理。 */
  enqueue(cmd: Command): void {
    if (this.phase === 'DONE') return;
    this.pending.push(cmd);
  }

  get held(): Item | null {
    return this.heldBy(this.player);
  }

  heldBy(a: Actor): Item | null {
    return a.heldItemId ? this.items[a.heldItemId] ?? null : null;
  }

  private actors(): Actor[] {
    return [this.player, ...this.clerks];
  }

  private isStaff(m: Mover): boolean {
    return m === this.player || this.clerks.includes(m as Clerk);
  }

  /** 第一位店員；只請一位時方便取用。 */
  get clerk(): Clerk | null {
    return this.clerks[0] ?? null;
  }

  /** 別人正在對這個站點動手。 */
  private busyByOther(a: Actor, id: StationId): boolean {
    return this.actors().some((o) => o !== a && o.action?.target === id);
  }

  get secondsLeft(): number {
    if (this.phase === 'SERVICE') return Math.max(0, (this.serviceTicks - this.serviceElapsed) / TICKS_PER_SEC);
    if (this.phase === 'CLOSE') return Math.max(0, (this.closeTicks - (this.tick - this.phaseStartTick)) / TICKS_PER_SEC);
    if (this.phase === 'OPENING') return Math.max(0, (this.openingTicks - (this.tick - this.phaseStartTick)) / TICKS_PER_SEC);
    return this.serviceTicks / TICKS_PER_SEC;
  }

  /** 目前的營業節奏段（平穩／尖峰／收尾），以來客時間軸換算。 */
  get pace(): { id: string; name: string } {
    const pacing = this.content.customers.pacing;
    if (this.phase !== 'SERVICE') return pacing[0]!;
    const spawnEnd = this.content.economy.serviceSec * this.content.customers.demand.spawnEndFraction;
    const sec = this.serviceElapsed / TICKS_PER_SEC;
    return pacePhase(pacing, clamp((sec - 2) / (spawnEnd - 2), 0, 0.9999));
  }

  get completedCount(): number {
    return this.metrics.delivered + this.metrics.retailSold;
  }

  /** 營業中的即時收入（未扣成本），給 HUD 顯示。 */
  get liveRevenue(): Money {
    return (this.ledger.sum('SALE') + this.ledger.sum('TIP')) / this.content.economy.dayScale;
  }

  stock(id: StockId): number {
    return stockQty(this.game.lots, id);
  }

  storageAvailable(r: RetailId): number {
    return Math.max(0, this.stock(RETAIL_STOCK[r]) - this.shelf[r] - this.reservedRetail[r] - this.carriedGoods(r));
  }

  private carriedGoods(r: RetailId, except?: Actor): number {
    let n = 0;
    for (const a of this.actors()) {
      const held = a === except ? null : this.heldBy(a);
      if (held && held.kind === 'GOODS' && held.product === r) n += held.qty ?? 0;
    }
    return n;
  }

  /** 跑一個邏輯 tick。 */
  step(): void {
    if (this.phase === 'DONE') return;
    // 1. 指令
    const cmds = this.pending;
    this.pending = [];
    for (const cmd of cmds) {
      this.commandLog.push({ tick: this.tick, seq: ++this.cmdSeq, cmd });
      this.applyCommand(cmd);
    }
    // 2. 時段
    this.updatePhase();
    if ((this.phase as DayPhase) === 'DONE') return;
    // 3. 生成顧客
    this.spawnCustomers();
    // 4. 店長、店員的行動與移動（固定先店長後店員，可重播）
    this.updatePlayer();
    for (const c of this.clerks) this.updateClerk(c);
    // 5. 站點計時
    this.updateStations();
    // 6. 交付：GDD 3.2 由玩家點出餐台或客人交餐（見 DELIVER 動作）
    // 7. 顧客（移動、耐心、離開）
    this.updateCustomers();
    // 8. 統計
    if (this.phase === 'SERVICE' || this.phase === 'CLOSE') this.countTick();
    this.tick++;
  }

  /** 連續跑到打烊（測試與重播用）。 */
  runUntilDone(maxTicks = 20000, onTick?: (sim: DaySim) => void): void {
    let n = 0;
    while (this.phase !== 'DONE' && n++ < maxTicks) {
      onTick?.(this);
      this.step();
    }
    if (this.phase !== 'DONE') throw new Error('DaySim did not finish');
  }

  drainFeedback(): Feedback[] {
    const f = this.feedback;
    this.feedback = [];
    return f;
  }

  // ───────────── 指令 ─────────────

  private applyCommand(cmd: Command): void {
    const p = this.player;
    switch (cmd.type) {
      case 'SKIP_TUTORIAL':
        if (this.tutorial.active) this.finishTutorial(true);
        return;
      case 'CANCEL_TASKS':
        p.tasks = [];
        p.waiting = false;
        p.pendingMove = null;
        p.moveGoal = null;
        return;
      case 'DISCARD':
        this.discardHeld();
        return;
      case 'CLERK_PAUSE': {
        for (const c of this.clerks) {
          if ((cmd.job && c.job !== cmd.job) || c.paused === cmd.paused) continue;
          c.paused = cmd.paused;
          this.emit('clerk_paused', { job: c.job, paused: c.paused });
          this.say(c.paused ? `店員停手了，${c.spec.name}換你來` : `店員回來${c.spec.name}了`, 'info');
        }
        return;
      }
      case 'MOVE': {
        p.tasks = [];
        p.waiting = false;
        p.yieldGoal = null;
        if (p.action) {
          p.pendingMove = { ...cmd.cell };
          return;
        }
        this.planMoveTo(cmd.cell);
        return;
      }
      case 'STEP': {
        if (p.action) return;
        p.tasks = [];
        p.waiting = false;
        p.moveGoal = null;
        p.yieldGoal = null;
        p.facing = { ...cmd.dir };
        const from = p.progress > 0 && p.path[0] ? p.path[0] : p.cell;
        const to = { x: from.x + cmd.dir.x, y: from.y + cmd.dir.y };
        // 前面是牆、檯面或有人：只轉向，不穿過去
        if (this.playerPassable(to)) p.moveGoal = to;
        return;
      }
      case 'INTERACT': {
        if (p.tasks.length >= 3) {
          this.say('待辦已滿（最多 3 件），先完成或取消', 'warn');
          return;
        }
        // 正在照「點地板」走路時點站點：不必走完原路，直接改去站點
        p.moveGoal = null;
        p.yieldGoal = null;
        p.tasks.push({ target: cmd.target, waitedTicks: 0, ...(cmd.slot === undefined ? {} : { slot: cmd.slot }) });
        p.pendingMove = null;
        return;
      }
      case 'INTERACT_HERE': {
        const here = p.progress > 0 && p.path[0] ? p.path[0] : p.cell;
        const near = this.stationsAccessibleFrom(here);
        if (near.length === 0) {
          this.say('附近沒有可以操作的地方', 'info');
          return;
        }
        const faced = near.find((id) => {
          const c = this.content.map.stations[id].cell;
          return c.x === here.x + p.facing.x && c.y === here.y + p.facing.y;
        });
        p.tasks = [{ target: faced ?? near[0]!, waitedTicks: 0 }];
        p.pendingMove = null;
        p.moveGoal = null;
        p.yieldGoal = null;
        p.waiting = false;
        return;
      }
    }
  }

  stationsAccessibleFrom(cell: Cell): StationId[] {
    const out: StationId[] = [];
    for (const [id, s] of Object.entries(this.content.map.stations) as [StationId, { access: Cell[] }][]) {
      if (s.access.some((a) => sameCell(a, cell))) out.push(id);
    }
    return out;
  }

  // ───────────── 時段 ─────────────

  private setPhase(phase: DayPhase): void {
    this.phase = phase;
    this.phaseStartTick = this.tick;
    this.emit('phase', { phase });
  }

  private updatePhase(): void {
    switch (this.phase) {
      case 'TUTORIAL':
        this.updateTutorial();
        return;
      case 'OPENING':
        if (this.tick - this.phaseStartTick >= this.openingTicks) this.setPhase('SERVICE');
        return;
      case 'SERVICE':
        this.serviceElapsed++;
        if (this.serviceElapsed >= this.serviceTicks) {
          this.setPhase('CLOSE');
          this.say('打烊了！不再接新客，把手上的單做完', 'info');
        }
        return;
      case 'CLOSE': {
        const busy =
          this.queue.length > 0 ||
          this.orders.some((o) => o.status === 'ACCEPTED' || o.status === 'READY') ||
          this.customers.some((c) => c.state === 'AT_SHELF' || c.state === 'TO_SHELF');
        if (!busy || this.tick - this.phaseStartTick >= this.closeTicks) this.finishDay();
        return;
      }
      default:
        return;
    }
  }

  // ───────────── 教學 ─────────────

  /** GDD 2.3：教學依序演示美式、拿鐵、結帳與補貨、洗杯。 */
  static readonly TUTORIAL_SCRIPT: { segment: SegmentId; product: ProductId; dineIn: boolean; title: string }[] = [
    { segment: 'OFFICE', product: 'DR01', dineIn: false, title: '美式' },
    { segment: 'OFFICE', product: 'DR02', dineIn: false, title: '拿鐵' },
    { segment: 'ELDER', product: 'RET01', dineIn: false, title: '結帳＋補貨' },
    { segment: 'STUDENT', product: 'DR01', dineIn: true, title: '內用＋洗杯' },
  ];

  /** 教學中零售那一步之後，要把牛奶架補滿才進下一步。 */
  get tutorialNeedsRestock(): boolean {
    const t = this.tutorial;
    const cap = this.content.stations.SHELF_A.capacity ?? 3;
    return t.active && t.spawned === 3 && this.shelf.RET01 < cap && this.storageAvailable('RET01') > 0;
  }

  private updateTutorial(): void {
    const t = this.tutorial;
    const script = DaySim.TUTORIAL_SCRIPT;
    const tutorialCustomersLeft = this.customers.some((c) => c.tutorial);
    if (t.spawned < script.length && !tutorialCustomersLeft && !this.tutorialNeedsRestock && !this.traffic.occupant(this.content.map.door)) {
      const s = script[t.spawned]!;
      const cand: Candidate = {
        id: `T${t.spawned + 1}`,
        arriveTick: this.tick,
        segment: s.segment,
        product: s.product,
        acceptRoll: 0,
        dineInRoll: s.dineIn ? 0 : 1,
        takeoutRoll: 0,
        substituteRoll: 1,
      };
      t.spawned++;
      t.step = t.spawned;
      this.spawnCustomer(cand, true);
      return;
    }
    // 最後一位內用客離開、桌上髒杯洗好後結束教學。
    if (
      t.spawned >= script.length &&
      !tutorialCustomersLeft &&
      !this.tables.some((t) => this.tableDirty[t]) &&
      this.sink === 0 &&
      !(this.held && this.held.kind === 'DIRTY_CUP')
    ) {
      t.step = script.length + 1;
      this.finishTutorial(false);
    }
  }

  private finishTutorial(skipped: boolean): void {
    this.tutorial.active = false;
    this.tutorial.doneTick = this.tick;
    this.game.tutorialDone = true;
    this.emit('tutorial_done', { skipped });
    this.say(skipped ? '已跳過教學，3 秒後開店' : '教學完成！3 秒後正式開店 180 秒', 'good');
    this.setPhase('OPENING');
  }

  get patienceRunning(): boolean {
    return this.phase === 'SERVICE' || this.phase === 'CLOSE';
  }

  // ───────────── 顧客生成 ─────────────

  private spawnCustomers(): void {
    if (this.phase !== 'SERVICE') return;
    while (this.nextCandidate < this.candidates.length) {
      const cand = this.candidates[this.nextCandidate]!;
      if (cand.arriveTick > this.serviceElapsed) break;
      // 門口還有人就等他走開再進來
      if (this.traffic.occupant(this.content.map.door)) break;
      this.nextCandidate++;
      this.spawnCustomer(cand, false);
    }
  }

  priceOf(product: ProductId): Money {
    if (product === 'DR02') return this.game.lattePrice;
    return this.content.recipes[product].basePrice;
  }

  /** 店裡最多容得下幾位客人：排隊、等餐、座位，加上兩個貨架前後各一位。 */
  private get standingRoom(): number {
    const m = this.content.map;
    return m.queueCells.length + m.pickupCells.length + this.tables.length + 4;
  }

  private spawnCustomer(cand: Candidate, tutorial: boolean): void {
    const seg = segmentById(this.content, cand.segment);
    const c: Customer = {
      ...newMover(`${cand.id}`, this.content.map.door),
      candidateId: cand.id,
      segment: cand.segment,
      product: cand.product,
      state: 'LEAVING',
      target: null,
      patienceLeft: 0,
      patienceMax: secToTicks(seg.patienceSec),
      waitTicks: 0,
      orderId: null,
      holdingRetail: false,
      seat: null,
      seatLeft: 0,
      shelfWaitLeft: 0,
      bubble: null,
      bubbleUntil: 0,
      happy: null,
      cand,
      tutorial,
    };
    this.customers.push(c);
    this.emit('customer_arrived', { customerId: c.id, segment: c.segment, product: c.product, price: this.priceOf(c.product) });

    // 看價目表：價格接受
    const recipe = this.content.recipes[c.product];
    const a = acceptanceProbability(this.content, seg.k, this.priceOf(c.product), recipe.basePrice);
    if (!tutorial && cand.acceptRoll >= a) {
      this.metrics.lost.price_rejected++;
      this.metrics.priceRejectByProduct[c.product] = (this.metrics.priceRejectByProduct[c.product] ?? 0) + 1;
      this.emit('price_rejected', { customerId: c.id, product: c.product, price: this.priceOf(c.product) });
      this.leave(c, '有點貴…', null);
      return;
    }

    if (cand.ad) this.metrics.ad!.came++;

    // 站的地方都滿了就不擠進來，不然要出去的人會被堵在門口
    if (this.customers.length > this.standingRoom) {
      this.lose(c, 'queue_full', '店裡站滿了');
      return;
    }

    if (recipe.kind === 'RETAIL') {
      const r = c.product as RetailId;
      if (this.stock(RETAIL_STOCK[r]) - this.reservedRetail[r] <= 0) {
        this.lose(c, 'out_of_stock', `${recipe.name}賣完了`);
        return;
      }
      // 架上是空的、前面又已經有兩個人在等：不擠過去
      if (this.shelf[r] === 0 && this.customers.filter((o) => o.product === r && (o.state === 'TO_SHELF' || o.state === 'AT_SHELF')).length >= 2) {
        this.lose(c, 'shelf_empty', '架上沒貨');
        return;
      }
      c.state = 'TO_SHELF';
      c.shelfWaitLeft = secToTicks(this.content.customers.shelfWaitSec);
      c.target = { ...this.content.map.shelfBrowseCells[SHELF_OF[r]] };
      return;
    }

    // 飲料：先看是否有料
    if (!this.drinkAvailable(c.product as 'DR01' | 'DR02')) {
      if (!this.trySubstitute(c)) return;
    }
    this.joinQueue(c);
  }

  /** 缺料時改點美式（若偏好允許、價格可接受）；否則離開。回傳是否繼續。 */
  private trySubstitute(c: Customer): boolean {
    const seg = segmentById(this.content, c.segment);
    this.emit('out_of_stock', { customerId: c.id, product: c.product });
    if (c.product === 'DR02' && c.cand.substituteRoll < seg.substitute && this.drinkAvailable('DR01')) {
      this.metrics.stockoutByProduct.DR02 = (this.metrics.stockoutByProduct.DR02 ?? 0) + 1;
      c.product = 'DR01';
      this.emit('substituted', { customerId: c.id, to: 'DR01' });
      c.bubble = '拿鐵沒了，改美式';
      c.bubbleUntil = this.tick + secToTicks(2.5);
      return true;
    }
    this.lose(c, 'out_of_stock', `${this.content.recipes[c.product].name}賣完了`);
    return false;
  }

  private joinQueue(c: Customer): void {
    if (this.queue.length >= this.content.customers.queueCapacity) {
      this.lose(c, 'queue_full', '排隊太長了');
      return;
    }
    this.queue.push(c.id);
    c.state = 'QUEUED';
    c.patienceLeft = c.patienceMax;
    this.emit('queued', { customerId: c.id, position: this.queue.length });
    this.layoutQueue();
  }

  private layoutQueue(): void {
    const cells = this.content.map.queueCells;
    this.queue.forEach((id, i) => {
      const c = this.customer(id);
      if (!c) return;
      c.target = { ...cells[Math.min(i, cells.length - 1)]! };
    });
  }

  /**
   * 轉彎的隊伍裡，後面的人有時會先走到前面那格，把排在他前面的人夾在外面。
   * 前面的人卡住一秒多，就照現在站的位置換一下順序。
   */
  private settleQueue(): void {
    this.queue.forEach((id, i) => {
      const c = this.customer(id);
      const cell = c?.target;
      if (!c || !cell || c.blockedTicks < 25) return;
      const near = this.queue.findIndex((o, k) => k > i && this.isSettled(this.customer(o)!) && nextTo(this.customer(o)!.cell, c.cell));
      if (near < 0) return;
      [this.queue[i], this.queue[near]] = [this.queue[near]!, id];
      c.blockedTicks = 0;
      this.layoutQueue();
    });
  }

  customer(id: string): Customer | undefined {
    return this.customers.find((c) => c.id === id);
  }

  // ───────────── 可用量 ─────────────

  private inFlight(kinds: ItemKind[]): number {
    let n = 0;
    const counted = new Set<string>();
    const add = (id: string | null) => {
      if (!id || counted.has(id)) return;
      const it = this.items[id];
      if (it && kinds.includes(it.kind)) {
        counted.add(id);
        n++;
      }
    };
    for (const a of this.actors()) add(a.heldItemId);
    for (const id of this.hold) add(id);
    for (const s of Object.values(this.stations)) if (s.phase !== 'WASTE') add(s.itemId);
    return n;
  }

  private openDrinkOrders(): Order[] {
    return this.orders.filter((o) => o.status === 'ACCEPTED');
  }

  private ordersNeeding(part: 'espresso' | 'milk'): number {
    return this.openDrinkOrders().filter((o) => {
      if (part === 'milk' && o.product !== 'DR02') return false;
      const cup = o.cupSlot === null ? null : this.cups[o.cupSlot];
      if (!cup) return true;
      return part === 'espresso' ? !cup.hasEspresso : !cup.hasMilk;
    }).length;
  }

  /** 還沒開始裝杯的拿鐵單，可以直接用做好的拿鐵出餐。 */
  private lattesCovering(): number {
    const open = this.openDrinkOrders().filter((o) => o.product === 'DR02' && o.cupSlot === null).length;
    return Math.min(open, this.inFlight(['LATTE']));
  }

  beansFree(): number {
    return this.stock('BEAN') + this.inFlight(['GROUNDS', 'ESPRESSO']) + this.lattesCovering() - this.ordersNeeding('espresso');
  }
  milkFree(): number {
    return this.stock('FRESH_MILK') + this.inFlight(['MILK']) + this.lattesCovering() - this.ordersNeeding('milk');
  }
  takeoutCupsFree(): number {
    const pending = this.openDrinkOrders().filter((o) => o.service === 'TAKEOUT' && o.cupSlot === null).length;
    return this.stock('TAKEOUT_CUP') - pending;
  }
  cleanCupsFree(): number {
    const pending = this.openDrinkOrders().filter((o) => o.service === 'DINE_IN' && o.cupSlot === null).length;
    return this.cleanCups - pending;
  }

  drinkAvailable(product: 'DR01' | 'DR02'): boolean {
    const spareLatte = product === 'DR02' && this.inFlight(['LATTE']) > this.lattesCovering();
    if (!spareLatte && this.beansFree() <= 0) return false;
    if (!spareLatte && product === 'DR02' && this.milkFree() <= 0) return false;
    return this.takeoutCupsFree() > 0 || this.cleanCupsFree() > 0;
  }

  private freeTable(): TableId | null {
    for (const t of this.tables) {
      const reserved = this.orders.some((o) => o.status !== 'DELIVERED' && o.status !== 'ABANDONED' && this.customer(o.customerId)?.seat === t);
      if (!this.tableDirty[t] && !this.seatTaken[t] && !reserved) return t;
    }
    return null;
  }

  // ───────────── 收銀 ─────────────

  /** 隊首客人走到收銀台前了沒（隔著檯面結帳，人要到）。 */
  private frontCustomer(): Customer | null {
    const c = this.queue[0] ? this.customer(this.queue[0]) : undefined;
    return c && c.progress === 0 && sameCell(c.cell, this.content.map.queueCells[0]!) ? c : null;
  }

  /** 收銀現在能不能動作：沒人排、客人還沒走到、取餐區站滿了。 */
  cashierState(): 'empty' | 'walking' | 'pickup_full' | 'ok' {
    if (this.queue.length === 0) return 'empty';
    const c = this.frontCustomer();
    if (!c) return 'walking';
    if (this.content.recipes[c.product].kind === 'DRINK' && !this.freePickupCell(c)) return 'pickup_full';
    return 'ok';
  }

  /** 收銀台處理隊首：零售結帳，或飲料接單。 */
  private processCashier(): void {
    // 結帳那一秒內客人可能等不及走了，再確認一次
    if (this.cashierState() !== 'ok') return;
    const c = this.frontCustomer()!;
    this.queue.shift();
    this.layoutQueue();
    const recipe = this.content.recipes[c.product];
    const seg = segmentById(this.content, c.segment);
    const remaining = c.patienceMax > 0 ? c.patienceLeft / c.patienceMax : 1;

    if (recipe.kind === 'RETAIL') {
      const r = c.product as RetailId;
      const used = consumeFEFO(this.game.lots, RETAIL_STOCK[r], 1);
      if (!used.ok) {
        // 理論上預留了就有貨；保險起見不憑空賣出。
        c.holdingRetail = false;
        this.reservedRetail[r] = Math.max(0, this.reservedRetail[r] - 1);
        this.lose(c, 'out_of_stock', '找不到貨');
        return;
      }
      this.reservedRetail[r] = Math.max(0, this.reservedRetail[r] - 1);
      c.holdingRetail = false;
      const eventId = `sale:${this.day}:${c.id}`;
      this.ledger.record(eventId, 'SALE', this.fullDay(recipe.basePrice), { orderId: c.id });
      this.ledger.record(`cogs:${this.day}:${c.id}`, 'COGS', used.cost, { orderId: c.id });
      this.metrics.retailSold++;
      this.countAd(c, this.fullDay(recipe.basePrice) - used.cost);
      this.metrics.successWaitTicks.push(c.waitTicks);
      const s = clamp(0.55 + 0.35 * remaining + 0.1 * this.content.economy.ambience, 0, 1);
      this.metrics.satisfaction.push(s);
      this.emit('retail_sold', { customerId: c.id, product: c.product, price: recipe.basePrice, cost: used.cost });
      this.say(`+${recipe.basePrice} ${recipe.name}`, 'good');
      c.happy = true;
      this.leave(c, '謝謝！', null);
      return;
    }

    // 飲料接單：再確認一次材料
    if (!this.drinkAvailable(c.product as 'DR01' | 'DR02')) {
      if (!this.trySubstitute(c)) return;
    }
    const wantsDineIn = c.cand.dineInRoll < seg.dineIn;
    let service: 'TAKEOUT' | 'DINE_IN' = 'TAKEOUT';
    if (wantsDineIn) {
      const table = this.freeTable();
      if (table && this.cleanCupsFree() > 0) {
        service = 'DINE_IN';
        c.seat = table;
      } else if (c.cand.takeoutRoll < seg.takeoutIfNoSeat && this.takeoutCupsFree() > 0) {
        service = 'TAKEOUT';
      } else {
        this.lose(c, 'no_seat', '沒位子了');
        return;
      }
    } else if (this.takeoutCupsFree() <= 0) {
      const table = this.freeTable();
      if (table && this.cleanCupsFree() > 0) {
        service = 'DINE_IN';
        c.seat = table;
      } else {
        this.lose(c, 'out_of_stock', '外帶杯用完了');
        return;
      }
    }
    const order: Order = {
      id: `O${this.day}-${++this.orderSeq}`,
      seq: this.orderSeq,
      customerId: c.id,
      product: c.product as 'DR01' | 'DR02',
      service,
      price: this.priceOf(c.product),
      status: 'ACCEPTED',
      acceptTick: this.tick,
      cupSlot: null,
    };
    this.orders.push(order);
    c.orderId = order.id;
    c.patienceLeft = c.patienceMax;
    c.state = 'TO_PICKUP';
    this.metrics.accepted++;
    c.target = { ...this.freePickupCell(c)! };
    this.emit('order_accepted', { orderId: order.id, customerId: c.id, product: order.product, service, price: order.price });
    this.say(`接單 #${order.seq} ${recipe.name}${service === 'DINE_IN' ? '（內用）' : '（外帶）'}`, 'info');
  }

  private freePickupCell(c: Customer): Cell | null {
    const taken = this.customers
      .filter((o) => o !== c && (o.state === 'TO_PICKUP' || o.state === 'WAIT_PICKUP') && o.target)
      .map((o) => o.target!);
    return this.content.map.pickupCells.find((p) => !taken.some((t) => sameCell(t, p))) ?? null;
  }

  // ───────────── 走路與讓路 ─────────────

  /** 店裡所有人，固定順序。 */
  movers(): Mover[] {
    return [...this.actors(), ...this.customers];
  }

  private movePriority(m: Mover): number {
    const p = this.player;
    if (m === p) return p.action || p.tasks.length > 0 || p.moveGoal || p.progress > 0 ? 0 : 900_000;
    const ci = this.clerks.indexOf(m as Clerk);
    if (ci >= 0) {
      const c = this.clerks[ci]!;
      return (c.action || this.clerkGoal(c) || m.progress > 0 ? 1 : 1_000_000) + ci;
    }
    const i = this.customers.indexOf(m as Customer);
    const st = (m as Customer).state;
    if (st === 'LEAVING') {
      // 要出去的人，離門口近的先走，後面才跟得上；不然會互相讓來讓去
      const { exit } = this.content.map;
      return 1000 + (Math.abs(m.cell.x - exit.x) + Math.abs(m.cell.y - exit.y)) * 100 + i;
    }
    return (st === 'TO_PICKUP' || st === 'TO_SEAT' ? 4000 : 5000) + i;
  }

  private isSettled(m: Mover): boolean {
    if (this.isStaff(m) || m.progress > 0) return false;
    const c = m as Customer;
    return c.state !== 'LEAVING' && c.state !== 'TO_SHELF' && c.target !== null && sameCell(c.cell, c.target);
  }

  private canYield(m: Mover): boolean {
    if (this.isStaff(m)) return !(m as Actor).action;
    return !this.isSettled(m);
  }

  // ───────────── 玩家 ─────────────

  /** 店長走不走得進這格：格局允許，而且沒有站定的人。 */
  playerPassable(cell: Cell): boolean {
    if (!cellOpen(this.content.map, cell, true)) return false;
    const o = this.traffic.occupant(cell, this.player);
    return !o || o.progress > 0;
  }

  private planMoveTo(goal: Cell): boolean {
    const p = this.player;
    const from = p.progress > 0 && p.path[0] ? p.path[0] : p.cell;
    const o = this.traffic.occupant(goal, p);
    if (!cellOpen(this.content.map, goal, true) || !this.traffic.layoutReachable(p, from, [goal]) || (o && this.isSettled(o))) {
      this.say('走不過去', 'warn');
      p.moveGoal = null;
      this.emit('command_rejected', { command: 'MOVE', reason: 'no_path' });
      return false;
    }
    p.moveGoal = { ...goal };
    return true;
  }

  /** 往 goals 走一步並更新面向、走路統計。 */
  private walk(a: Actor, goals: readonly Cell[]): 'arrived' | 'moving' | 'blocked' {
    const res = this.traffic.advance(a, goals, this.content.economy.playerSpeed / TICKS_PER_SEC, this.tick);
    if (a.path[0]) a.facing = { x: Math.sign(a.path[0].x - a.cell.x), y: Math.sign(a.path[0].y - a.cell.y) };
    if (res === 'moving' && a === this.player && this.patienceRunning) this.metrics.walkTicks++;
    return res;
  }

  private face(a: Actor, target: StationId): void {
    const sc = this.content.map.stations[target].cell;
    a.facing = { x: Math.sign(sc.x - a.cell.x), y: Math.sign(sc.y - a.cell.y) };
  }

  private updatePlayer(): void {
    const p = this.player;
    // 動作進行中
    if (p.action) {
      if (this.tick >= p.action.endTick) {
        const a = p.action;
        p.action = null;
        this.completeAction(p, a);
        p.tasks.shift();
        if (p.pendingMove) {
          const goal = p.pendingMove;
          p.pendingMove = null;
          this.planMoveTo(goal);
        }
      }
      return;
    }
    const task = p.tasks[0];
    // 走完正在走的那一格，或讓路中
    if (p.progress > 0 || (p.yieldGoal && !task && !p.moveGoal)) {
      this.walk(p, [p.yieldGoal ?? p.cell]);
      return;
    }
    if (!task) {
      if (!p.moveGoal) {
        p.path = [];
        return;
      }
      const res = this.walk(p, [p.moveGoal]);
      if (res === 'arrived') p.moveGoal = null;
      else if (res === 'blocked') {
        this.noteBlocked(p);
        if (p.blockedTicks > secToTicks(GIVE_UP_SEC)) {
          this.say('路一直被擋住，先停下來', 'warn');
          p.moveGoal = null;
          p.blockedTicks = 0;
          p.path = [];
        }
      }
      return;
    }
    // 任務
    const access = this.content.map.stations[task.target].access;
    const name = this.content.stations[task.target].name;
    if (!access.some((a) => sameCell(a, p.cell)) || p.yieldGoal) {
      if (!this.traffic.layoutReachable(p, p.cell, access)) {
        this.say(`走不到${name}`, 'warn');
        this.emit('command_rejected', { command: 'INTERACT', target: task.target, reason: 'no_path' });
        p.tasks.shift();
        return;
      }
      if (this.walk(p, access) === 'blocked') {
        this.noteBlocked(p);
        if (p.blockedTicks > secToTicks(GIVE_UP_SEC)) {
          this.say(`去${name}的路一直被擋住，先跳過這件`, 'warn');
          this.emit('command_rejected', { command: 'INTERACT', target: task.target, reason: 'blocked' });
          p.blockedTicks = 0;
          p.tasks.shift();
        }
      }
      return;
    }
    // 到站：面向站點
    p.path = [];
    p.blockedTicks = 0;
    this.face(p, task.target);
    const outcome = this.tryStartAction(p, task);
    if (outcome === 'wait') {
      p.waiting = true;
      task.waitedTicks++;
      if (this.patienceRunning) this.metrics.stationWaitTicks++;
      if (task.waitedTicks > secToTicks(GIVE_UP_SEC)) {
        p.waiting = false;
        this.say(`在${name}等太久，先跳過這件`, 'warn');
        p.tasks.shift();
      }
      return;
    }
    p.waiting = false;
    if (outcome === 'fail') p.tasks.shift();
  }

  private noteBlocked(p: Player): void {
    if (p.blockedTicks === secToTicks(2)) this.say('前面有人，等他讓開', 'info');
  }

  // ───────────── 店員 ─────────────

  /** 今天上班的店員。 */
  staff(): Clerk[] {
    return this.clerks;
  }

  /** 還有單的濃縮沒開始做（雙頭時，一個頭在跑也可以再磨一份）。 */
  shotShort(): boolean {
    return this.ordersNeeding('espresso') - this.lattesCovering() > this.inFlight(['GROUNDS', 'ESPRESSO']);
  }

  /** 萃好等人拿的萃取頭。 */
  readyHead(): StationId | null {
    return this.heads.find((h) => this.stations[h].phase === 'READY') ?? null;
  }

  /** 空著的萃取頭；都在忙就是 null。 */
  freeHead(): StationId | null {
    return this.heads.find((h) => this.stations[h].phase === 'EMPTY') ?? null;
  }

  /** 店長手上的飲料材料現在有沒有地方放：出餐台收得下，或置物檯有位置。 */
  canPlaceHeld(): boolean {
    const held = this.held;
    if (!held) return true;
    if (this.hold.some((h) => h === null)) return true;
    if (held.kind === 'GROUNDS') return this.freeHead() !== null;
    const part = servePart(held.kind);
    return part !== null && typeof this.findCupTarget(part) === 'number';
  }

  /** 店員現在該去哪個站點；沒事回傳 null。 */
  private clerkGoal(c: Clerk): StationId | null {
    return this.clerkTask(c)?.target ?? null;
  }

  private clerkTask(c: Clerk): { target: StationId; slot?: number } | null {
    const fetch = this.clerkFetchSlot(c);
    if (fetch !== null) return { target: 'HOLD', slot: fetch };
    const target = this.clerkStation(c);
    return target ? { target } : null;
  }

  /** 磨豆、打奶泡：機器或杯子空出來時，把置物檯上備好的那份拿過去。 */
  private clerkFetchSlot(c: Clerk): number | null {
    if (c.heldItemId || c.paused || !this.patienceRunning) return null;
    if (c.job === 'SERVER') {
      // 有杯子在等濃縮才去拿備好的
      if (this.deliverableSlot() !== null || this.readyHead() || typeof this.findCupTarget('espresso') !== 'number') return null;
      const i = this.hold.findIndex((_, k) => this.holdItem(k)?.kind === 'ESPRESSO');
      return i < 0 ? null : i;
    }
    const kind = c.job === 'GRIND' ? 'GROUNDS' : c.job === 'STEAM' ? 'MILK' : null;
    if (!kind || !(kind === 'GROUNDS' ? this.espressoWantsGrounds() : this.milkCanGoToCup())) return null;
    const i = this.hold.findIndex((_, k) => this.holdItem(k)?.kind === kind);
    return i < 0 ? null : i;
  }

  /** 有空的萃取頭、有單缺濃縮，而且店長沒有正拿著粉要放。 */
  private espressoWantsGrounds(): boolean {
    const free = this.heads.filter((h) => this.stations[h].phase === 'EMPTY').length;
    if (free <= (this.held?.kind === 'GROUNDS' ? 1 : 0)) return false;
    return this.shotsWanted() > 0;
  }

  /** 還要再萃取幾份濃縮。 */
  private shotsWanted(): number {
    return this.ordersNeeding('espresso') - this.lattesCovering() - this.inFlight(['ESPRESSO']);
  }

  /** 出餐台有拿鐵等奶泡，或還有兩格以上的空位可以先放（留一格給店長）。 */
  private milkCanGoToCup(): boolean {
    const t = this.findCupTarget('milk');
    if (typeof t !== 'number') return false;
    if (t >= 0) return true;
    if (this.cups.filter((x) => x === null).length < 2) return false;
    const o = this.nextCupOrder('milk');
    return o.service === 'TAKEOUT' ? this.stock('TAKEOUT_CUP') > 0 : this.cleanCups > 0;
  }

  /** 店員放粉的萃取頭：從後面那個開始，把前面的留給店長，兩個人比較不會互等。 */
  private freeHeadFor(c: Clerk): StationId {
    const free = this.heads.filter((h) => this.stations[h].phase === 'EMPTY' && !this.busyByOther(c, h));
    return free[free.length - 1] ?? this.freeHead()!;
  }

  private clerkStation(c: Clerk): StationId | null {
    const held = this.heldBy(c);
    // 手上有東西就先放好，停手前也一樣
    if (held) {
      if (held.kind === 'DIRTY_CUP') return 'WASH';
      if (held.kind === 'GOODS') {
        const shelf = SHELF_OF[held.product!];
        return this.shelf[held.product!] < (this.content.stations[shelf].capacity ?? 3) ? shelf : 'STORAGE';
      }
      if (held.kind === 'GROUNDS' && this.espressoWantsGrounds()) return this.freeHeadFor(c);
      // 有單在等、只是萃取頭都在忙：拿著在磨豆機前等，一空出來就放，不要繞去置物檯
      if (held.kind === 'GROUNDS' && this.shotsWanted() > 0 && !this.freeHead()) return null;
      if (held.kind === 'MILK' && this.milkCanGoToCup()) return 'SERVE';
      if (held.kind === 'ESPRESSO' && (typeof this.findCupTarget('espresso') === 'number' || !this.hold.some((h) => h === null))) return 'SERVE';
      return 'HOLD';
    }
    if (c.paused || !this.patienceRunning) return null;
    switch (c.job) {
      case 'CASHIER':
        return this.queue.length > 0 ? 'CASHIER' : null;
      case 'SERVER': {
        if (this.deliverableSlot() !== null) return 'SERVE';
        const head = this.readyHead();
        return head && this.player.tasks[0]?.target !== head ? head : null;
      }
      case 'FLOOR':
        return (
          this.tables.find((t) => this.tableDirty[t] && this.player.tasks[0]?.target !== t) ?? (this.pickRestockProduct(c, 1) ? 'STORAGE' : null)
        );
      case 'GRIND':
      case 'STEAM': {
        const id = c.job === 'GRIND' ? 'GRINDER' : 'MILK';
        const st = this.stations[id];
        const mine = st.itemId ? this.items[st.itemId]?.by === c.id : false;
        const slotFree = this.hold.some((h) => h === null);
        if (mine) return slotFree || st.phase === 'PROCESSING' ? id : null;
        if (st.phase !== 'EMPTY' || !slotFree || this.player.tasks[0]?.target === id) return null;
        const onHold = (who?: ActorId) => this.hold.filter((h) => h && this.items[h] && (who ? this.items[h]!.by === who : this.items[h]!.by !== 'P1')).length;
        // 自己最多兩格；全部店員加起來也要留一格給店長
        if (onHold(c.id) >= CLERK_HOLD_MAX || onHold() >= this.hold.length - 1) return null;
        const waiting = this.queue.filter((q) => {
          const p = this.customer(q)!.product;
          return c.job === 'GRIND' ? p === 'DR01' || p === 'DR02' : p === 'DR02';
        }).length;
        const need = this.ordersNeeding(c.job === 'GRIND' ? 'espresso' : 'milk') - this.lattesCovering() + waiting;
        const have = this.inFlight(c.job === 'GRIND' ? ['GROUNDS', 'ESPRESSO'] : ['MILK']);
        return need > have && this.stock(c.job === 'GRIND' ? 'BEAN' : 'FRESH_MILK') > 0 ? id : null;
      }
    }
  }

  private updateClerk(c: Clerk): void {
    if (c.action) {
      if (this.tick >= c.action.endTick) {
        const a = c.action;
        c.action = null;
        this.completeAction(c, a);
        if (a.kind === 'CASHIER' || a.kind === 'DROP_DIRTY' || a.kind === 'RESTOCK' || a.kind === 'PUT_HOLD' || a.kind === 'START_EXTRACT' || a.kind === 'SERVE_MILK' || a.kind === 'DELIVER' || a.kind === 'SERVE_ESPRESSO') {
          c.tasksDone++;
          this.metrics.clerkTasks = this.clerks.reduce((a, x) => a + x.tasksDone, 0);
        }
      }
      return;
    }
    if (c.progress > 0) {
      this.walk(c, [c.cell]);
      return;
    }
    const task = this.clerkTask(c);
    const target = task?.target ?? null;
    const goals = target ? this.content.map.stations[target].access : [c.paused ? this.content.map.pausedCells[this.clerks.indexOf(c)]! : this.content.map.standbyCells[c.job]];
    c.waiting = false;
    if (this.walk(c, goals) !== 'arrived' || !target) return;
    this.face(c, target);
    c.waiting = this.tryStartAction(c, { target, waitedTicks: 0, ...(task!.slot === undefined ? {} : { slot: task!.slot }) }) !== 'started';
  }

  private newItem(kind: ItemKind, cost: Money, extra: Partial<Item> = {}): Item {
    const it: Item = { id: `I${++this.idSeq}`, kind, cost, bonusStations: 0, penalty: 0, heldTicks: 0, ...extra };
    this.items[it.id] = it;
    return it;
  }

  private startAction(a: Actor, kind: ActionKind, target: StationId, slot?: number): 'started' {
    const spec = this.content.stations[target];
    const sec = (kind === 'DELIVER' ? spec.deliverSec ?? 0.5 : spec.startSec) / this.speedOf(a);
    a.action = { kind, target, startTick: this.tick, endTick: this.tick + Math.max(1, secToTicks(sec)), ...(slot === undefined ? {} : { slot }) };
    return 'started';
  }

  /** GDD 9.2 初始處理倍率；店長是 1。 */
  private speedOf(a: Actor): number {
    return a === this.player ? 1 : (a as Clerk).spec.speed;
  }

  /** 驗證並開始動作。回傳 started / wait / fail。 */
  private tryStartAction(a: Actor, task: Task): 'started' | 'wait' | 'fail' {
    const id = task.target;
    const st = this.stations[id];
    const held = this.heldBy(a);
    const spec = this.content.stations[id];
    const fail = (msg: string, reason: string): 'fail' => {
      if (a !== this.player) return 'fail';
      this.say(msg, 'warn');
      this.emit('command_rejected', { command: 'INTERACT', target: id, reason });
      return 'fail';
    };
    if (this.busyByOther(a, id) && spec.kind !== 'HOLD') return 'wait';
    switch (spec.kind) {
      case 'GRINDER':
      case 'MILK':
      case 'ESPRESSO': {
        if (st.phase === 'READY') {
          if (held) return fail('先放下手上的東西，才能拿', 'hands_full');
          return this.startAction(a, 'PICKUP', id);
        }
        if (st.phase === 'PROCESSING' || st.phase === 'WASTE') {
          if (held) return fail(`${spec.name}還在忙`, 'station_busy');
          return 'wait';
        }
        // EMPTY
        if (spec.kind === 'ESPRESSO') {
          if (!held) return fail('先到磨豆機磨豆', 'need_grounds');
          if (held.kind !== 'GROUNDS') return fail('義式機要放咖啡粉', 'wrong_item');
          return this.startAction(a, 'START_EXTRACT', id);
        }
        if (held) return fail('手上已經有東西了，可以先放到置物檯', 'hands_full');
        if (spec.kind === 'GRINDER') {
          if (this.stock('BEAN') <= 0) return fail('咖啡豆用完了', 'out_of_stock');
          return this.startAction(a, 'START_GRIND', id);
        }
        if (this.stock('FRESH_MILK') <= 0) return fail('鮮奶用完了', 'out_of_stock');
        return this.startAction(a, 'START_STEAM', id);
      }
      case 'HOLD': {
        const plan = this.holdPlan(a, task.slot);
        if ('error' in plan) return a !== this.player ? 'wait' : fail(plan.error, plan.reason);
        return this.startAction(a, plan.kind, id, plan.slot);
      }
      case 'SERVE': {
        if (!held) {
          if (this.deliverableSlot() !== null) return this.startAction(a, 'DELIVER', id);
          if (this.cups.some((c) => c?.ready)) return 'wait'; // 客人還在走過來
          return fail('把濃縮、奶泡或做好的拿鐵拿來這裡出餐', 'need_item');
        }
        const part = servePart(held.kind);
        if (part) {
          const t = this.findCupTarget(part);
          if (t === 'no_order') {
            return fail(
              part === 'espresso' ? '目前沒有需要濃縮的訂單，可以先放到置物檯' : part === 'milk' ? '目前沒有拿鐵單需要奶泡，可以先放到置物檯' : '目前沒有整杯都還沒做的拿鐵單，可以先放到置物檯',
              'no_order',
            );
          }
          if (t === 'full') return fail('出餐台滿了', 'serve_full');
          return this.startAction(a, part === 'espresso' ? 'SERVE_ESPRESSO' : part === 'milk' ? 'SERVE_MILK' : 'SERVE_LATTE', id);
        }
        return fail('出餐台只收濃縮、奶泡或做好的拿鐵', 'wrong_item');
      }
      case 'CASHIER': {
        const state = this.cashierState();
        if (state === 'empty') return fail('沒有排隊的客人', 'no_customer');
        if (state === 'pickup_full') return fail('取餐區站滿了，先把做好的餐交出去', 'pickup_full');
        if (state === 'walking') return 'wait';
        return this.startAction(a, 'CASHIER', id);
      }
      case 'STORAGE': {
        if (held && held.kind === 'GOODS') return this.startAction(a, 'RETURN_GOODS', id);
        if (held) return fail('手上已經有東西了', 'hands_full');
        const pick = this.pickRestockProduct(a);
        if (!pick) {
          const anyStock = (['RET01', 'RET02'] as RetailId[]).some((r) => this.storageAvailable(r) > 0);
          return fail(anyStock ? '貨架都是滿的' : '倉庫沒有零售貨了', 'nothing_to_take');
        }
        return this.startAction(a, 'TAKE_GOODS', id);
      }
      case 'SHELF': {
        const r = spec.product!;
        const cap = spec.capacity ?? 3;
        if (!held) {
          if (this.shelf[r] >= cap) return fail(`${spec.name}是滿的`, 'shelf_full');
          return fail('先到倉庫拿貨', 'need_goods');
        }
        if (held.kind !== 'GOODS') return fail('手上的東西不能放貨架', 'wrong_item');
        if (held.product !== r) return fail(`這是${spec.name}，手上是${this.content.recipes[held.product!].name}`, 'wrong_shelf');
        if (this.shelf[r] >= cap) return fail(`${spec.name}已經滿了`, 'shelf_full');
        return this.startAction(a, 'RESTOCK', id);
      }
      case 'TABLE': {
        const t = id as TableId;
        if (!this.tableDirty[t]) return fail('桌上沒有髒杯', 'no_dirty');
        if (held) return fail('手上已經有東西了', 'hands_full');
        return this.startAction(a, 'TAKE_DIRTY', id);
      }
      case 'WASH': {
        if (!held) return fail('把桌上的髒杯拿來洗', 'need_dirty');
        if (held.kind !== 'DIRTY_CUP') return fail('洗杯台只收髒杯', 'wrong_item');
        return this.startAction(a, 'DROP_DIRTY', id);
      }
    }
  }

  // ───────────── 置物檯 ─────────────

  holdItem(slot: number): Item | null {
    const id = this.hold[slot];
    return id ? this.items[id] ?? null : null;
  }

  /** 置物檯某格還新鮮多少（1 剛放上去 → 0 要扣分；扣分後改成離報廢多久）。 */
  holdFreshness(slot: number): number {
    const it = this.holdItem(slot);
    if (!it) return 0;
    const h = this.content.stations.HOLD.hold![it.kind as HoldKind];
    const sec = (it.heldTicks ?? 0) / TICKS_PER_SEC;
    if (!it.stale) return clamp(1 - sec / h.goodSec, 0, 1);
    return h.wasteSec === null ? 1 : clamp((h.wasteSec - sec) / (h.wasteSec - h.goodSec), 0, 1);
  }

  /** 置物檯現在要做什麼：手上有東西就放（或合成拿鐵），空手就拿。 */
  private holdPlan(a: Actor, slot?: number): { kind: 'PUT_HOLD' | 'TAKE_HOLD'; slot: number } | { error: string; reason: string } {
    const held = this.heldBy(a);
    const free = this.hold.findIndex((h) => h === null);
    if (held) {
      if (!HOLDABLE.includes(held.kind)) {
        return { error: held.kind === 'DIRTY_CUP' ? '髒杯要拿去洗杯台' : '貨品要放貨架或搬回倉庫', reason: 'wrong_item' };
      }
      const mixes = (i: number) => {
        const other = this.holdItem(i);
        return Boolean(other) && ((held.kind === 'MILK' && other!.kind === 'ESPRESSO') || (held.kind === 'ESPRESSO' && other!.kind === 'MILK'));
      };
      // 指定某一格：空的就放，濃縮配奶泡就合成拿鐵
      if (slot !== undefined && this.hold[slot] === null) return { kind: 'PUT_HOLD', slot };
      if (slot !== undefined && a === this.player && mixes(slot)) return { kind: 'PUT_HOLD', slot };
      if (free >= 0) return { kind: 'PUT_HOLD', slot: free };
      const mix = a === this.player ? this.hold.findIndex((_, i) => mixes(i)) : -1;
      if (mix >= 0) return { kind: 'PUT_HOLD', slot: mix };
      return { error: '置物檯滿了，先拿走一樣', reason: 'hold_full' };
    }
    if (slot !== undefined) {
      if (this.hold[slot]) return { kind: 'TAKE_HOLD', slot };
      return { error: '這一格是空的', reason: 'hold_empty' };
    }
    const pick = this.bestHoldSlot();
    if (pick === null) return { error: '置物檯是空的，先把做好的東西放上來', reason: 'hold_empty' };
    return { kind: 'TAKE_HOLD', slot: pick };
  }

  /** 空手點置物檯時自動拿哪一格：最急的單缺什麼就拿什麼，其次咖啡粉，最後拿放最久的。 */
  bestHoldSlot(): number | null {
    const oldest = (kind?: ItemKind): number | null => {
      let best: number | null = null;
      this.hold.forEach((_, i) => {
        const it = this.holdItem(i);
        if (!it || (kind && it.kind !== kind)) return;
        if (best === null || (it.heldTicks ?? 0) > (this.holdItem(best)!.heldTicks ?? 0)) best = i;
      });
      return best;
    };
    const open = this.openDrinkOrders().sort((x, y) => this.patienceOf(x) - this.patienceOf(y) || x.seq - y.seq);
    for (const o of open) {
      const cup = o.cupSlot === null ? null : this.cups[o.cupSlot];
      if (o.product === 'DR02' && !cup && oldest('LATTE') !== null) return oldest('LATTE');
      if (!cup?.hasEspresso && oldest('ESPRESSO') !== null) return oldest('ESPRESSO');
      if (o.product === 'DR02' && !cup?.hasMilk && oldest('MILK') !== null) return oldest('MILK');
    }
    if (this.freeHead() && oldest('GROUNDS') !== null) return oldest('GROUNDS');
    return oldest();
  }

  private updateHold(): void {
    if (this.phase === 'TUTORIAL') return;
    const spec = this.content.stations.HOLD.hold!;
    this.hold.forEach((id, i) => {
      const it = id ? this.items[id] : undefined;
      if (!it) return;
      const h = spec[it.kind as HoldKind];
      it.heldTicks = (it.heldTicks ?? 0) + 1;
      if (!it.stale && it.heldTicks > secToTicks(h.goodSec)) {
        it.stale = true;
        it.penalty += h.penalty;
        this.emit('hold_stale', { slot: i, kind: it.kind });
      }
      if (h.wasteSec !== null && it.heldTicks >= secToTicks(h.wasteSec)) {
        const name = HOLD_NAME[it.kind as HoldKind];
        this.wasteItem(it, 'hold_expired');
        this.hold[i] = null;
        this.metrics.holdWasted = (this.metrics.holdWasted ?? 0) + 1;
        this.emit('hold_waste', { slot: i, kind: it.kind });
        this.say(`置物檯的${name}放太久，報廢了`, 'bad');
      }
    });
  }

  /** 拿哪種零售貨：缺最多的先；maxLeft 限定架上剩幾件以下才算要補。 */
  private pickRestockProduct(a: Actor, maxLeft = Infinity): RetailId | null {
    let best: RetailId | null = null;
    let bestDeficit = 0;
    for (const r of ['RET01', 'RET02'] as RetailId[]) {
      const cap = this.content.stations[SHELF_OF[r]].capacity ?? 3;
      const coming = this.shelf[r] + this.carriedGoods(r, a);
      const deficit = cap - coming;
      if (coming <= maxLeft && deficit > bestDeficit && this.storageAvailable(r) > 0) {
        best = r;
        bestDeficit = deficit;
      }
    }
    return best;
  }

  private findCupTarget(part: 'espresso' | 'milk' | 'latte'): number | 'no_order' | 'full' {
    // 已在出餐台、缺這一份的杯子，耐心少的先
    const open = this.openDrinkOrders()
      .filter((o) => part === 'espresso' || o.product === 'DR02')
      .sort((a, b) => this.patienceOf(a) - this.patienceOf(b) || a.seq - b.seq);
    if (part !== 'latte') {
      for (const o of open) {
        if (o.cupSlot === null) continue;
        const cup = this.cups[o.cupSlot];
        if (cup && (part === 'espresso' ? !cup.hasEspresso : !cup.hasMilk)) return o.cupSlot;
      }
    }
    const noCup = open.find((o) => o.cupSlot === null);
    if (!noCup) return 'no_order';
    const free = this.cups.findIndex((c) => c === null);
    if (free < 0) return 'full';
    return -1 - free; // 負數代表要在 free 槽開新杯
  }

  /** 下一張要開新杯的單：耐心最少的先。呼叫前先用 findCupTarget 確認有。 */
  private nextCupOrder(part: 'espresso' | 'milk' | 'latte'): Order {
    return this.openDrinkOrders()
      .filter((o) => (part === 'espresso' || o.product === 'DR02') && o.cupSlot === null)
      .sort((x, y) => this.patienceOf(x) - this.patienceOf(y) || x.seq - y.seq)[0]!;
  }

  private patienceOf(o: Order): number {
    return this.customer(o.customerId)?.patienceLeft ?? 0;
  }

  private completeAction(p: Actor, a: ActorAction): void {
    const say: DaySim['say'] = (text, kind) => {
      if (p === this.player) this.say(text, kind);
    };
    const st = this.stations[a.target];
    const spec = this.content.stations[a.target];
    switch (a.kind) {
      case 'START_GRIND': {
        if (st.phase !== 'EMPTY') return say('磨豆機剛被用了', 'info');
        const used = consumeFEFO(this.game.lots, 'BEAN', 1);
        if (!used.ok) return say('咖啡豆用完了', 'warn');
        const it = this.newItem('GROUNDS', used.cost, { by: p.id });
        this.startStation(st, it.id, (spec.durationSec ?? 1) / this.speedOf(p));
        this.emit('inventory_used', { stockId: 'BEAN', qty: 1, cost: used.cost, reason: 'grind' });
        return;
      }
      case 'START_STEAM': {
        if (st.phase !== 'EMPTY') return say('奶泡機剛被用了', 'info');
        const used = consumeFEFO(this.game.lots, 'FRESH_MILK', 1);
        if (!used.ok) return say('鮮奶用完了', 'warn');
        const it = this.newItem('MILK', used.cost, { by: p.id });
        this.startStation(st, it.id, (spec.durationSec ?? 1) / this.speedOf(p));
        this.emit('inventory_used', { stockId: 'FRESH_MILK', qty: 1, cost: used.cost, reason: 'steam' });
        return;
      }
      case 'START_EXTRACT': {
        const held = this.heldBy(p);
        if (!held || held.kind !== 'GROUNDS' || st.phase !== 'EMPTY') return;
        held.kind = 'ESPRESSO';
        p.heldItemId = null;
        this.startStation(st, held.id, spec.durationSec ?? 1); // 萃取是機器自己跑，誰放粉都一樣久
        return;
      }
      case 'PICKUP': {
        if (st.phase !== 'READY' || !st.itemId || p.heldItemId) return;
        const it = this.items[st.itemId]!;
        const late = this.tick - st.readyTick;
        if (late <= secToTicks(spec.goodWindowSec ?? 0)) it.bonusStations += 1;
        else it.penalty += spec.degradePenalty ?? 0;
        p.heldItemId = it.id;
        st.phase = 'EMPTY';
        st.itemId = null;
        this.emit('station_collected', { stationId: st.id, itemId: it.id, lateTicks: late });
        return;
      }
      case 'SERVE_ESPRESSO':
      case 'SERVE_MILK':
      case 'SERVE_LATTE': {
        const held = this.heldBy(p);
        const part = held ? servePart(held.kind) : null;
        if (!held || !part || a.kind !== (part === 'espresso' ? 'SERVE_ESPRESSO' : part === 'milk' ? 'SERVE_MILK' : 'SERVE_LATTE')) return;
        const t = this.findCupTarget(part);
        if (t === 'no_order' || t === 'full') return say('剛剛那張單已經沒了', 'warn');
        let slot = t;
        if (t < 0) {
          slot = -1 - t;
          const order = this.nextCupOrder(part);
          let containerCost = 0;
          if (order.service === 'TAKEOUT') {
            const used = consumeFEFO(this.game.lots, 'TAKEOUT_CUP', 1);
            if (!used.ok) return say('外帶杯用完了', 'warn');
            containerCost = used.cost;
          } else {
            if (this.cleanCups <= 0) return say('沒有乾淨的杯子', 'warn');
            this.cleanCups--;
          }
          this.cups[slot] = {
            orderId: order.id,
            product: order.product,
            container: order.service === 'TAKEOUT' ? 'TAKEOUT_CUP' : 'CLEAN_CUP',
            hasEspresso: false,
            hasMilk: false,
            cost: containerCost,
            bonusStations: 0,
            penalty: 0,
            ready: false,
          };
          order.cupSlot = slot;
        }
        const cup = this.cups[slot]!;
        if (part !== 'milk') cup.hasEspresso = true;
        if (part !== 'espresso') cup.hasMilk = true;
        cup.cost += held.cost;
        cup.bonusStations += held.bonusStations;
        cup.penalty += held.penalty;
        delete this.items[held.id];
        p.heldItemId = null;
        const complete = cup.hasEspresso && (cup.product === 'DR01' || cup.hasMilk);
        if (complete) {
          cup.ready = true;
          const order = this.orders.find((o) => o.id === cup.orderId)!;
          order.status = 'READY';
          this.emit('order_ready', { orderId: order.id });
        }
        return;
      }
      case 'CASHIER':
        this.processCashier();
        return;
      case 'PUT_HOLD': {
        const held = this.heldBy(p);
        // 動作途中別人可能先放或先拿，重新決定一次
        const plan = this.holdPlan(p, a.slot);
        if (!held || 'error' in plan || plan.kind !== 'PUT_HOLD') return say('置物檯剛被放滿了', 'warn');
        const other = this.holdItem(plan.slot);
        p.heldItemId = null;
        if (!other) {
          this.hold[plan.slot] = held.id;
          this.metrics.holdPut = (this.metrics.holdPut ?? 0) + 1;
          this.emit('hold_put', { slot: plan.slot, kind: held.kind, by: p.id });
          return;
        }
        // 濃縮＋奶泡合成一杯拿鐵；放置時間取較久的那份，扣分照加
        other.kind = 'LATTE';
        other.cost += held.cost;
        other.bonusStations += held.bonusStations;
        other.penalty += held.penalty;
        other.heldTicks = Math.max(other.heldTicks ?? 0, held.heldTicks ?? 0);
        other.stale = Boolean(other.stale || held.stale);
        other.by = p.id;
        delete this.items[held.id];
        this.emit('hold_mixed', { slot: plan.slot, itemId: other.id });
        say('合成一杯拿鐵，放在置物檯', 'good');
        return;
      }
      case 'TAKE_HOLD': {
        const it = this.holdItem(a.slot ?? -1);
        if (p.heldItemId) return;
        if (!it) return say('東西剛被拿走了', 'warn');
        p.heldItemId = it.id;
        this.hold[a.slot!] = null;
        this.emit('hold_taken', { slot: a.slot, kind: it.kind, heldTicks: it.heldTicks });
        return;
      }
      case 'DELIVER': {
        const slot = this.deliverableSlot();
        if (slot !== null) this.deliverSlot(slot);
        return;
      }
      case 'TAKE_GOODS': {
        const r = this.pickRestockProduct(p);
        if (!r) return;
        const carry = this.content.stations.STORAGE.carryMax ?? 3;
        const cap = this.content.stations[SHELF_OF[r]].capacity ?? 3;
        const qty = Math.min(carry, this.storageAvailable(r), cap - this.shelf[r] - this.carriedGoods(r, p));
        if (qty <= 0) return;
        const it = this.newItem('GOODS', 0, { product: r, qty });
        p.heldItemId = it.id;
        return;
      }
      case 'RETURN_GOODS': {
        const held = this.heldBy(p);
        if (held && held.kind === 'GOODS') {
          delete this.items[held.id];
          p.heldItemId = null;
        }
        return;
      }
      case 'RESTOCK': {
        const held = this.heldBy(p);
        if (!held || held.kind !== 'GOODS' || !held.product) return;
        const r = held.product;
        const cap = spec.capacity ?? 3;
        const put = Math.min(held.qty ?? 0, cap - this.shelf[r]);
        this.shelf[r] += put;
        held.qty = (held.qty ?? 0) - put;
        if ((held.qty ?? 0) <= 0) {
          delete this.items[held.id];
          p.heldItemId = null;
        }
        this.emit('restocked', { product: r, qty: put });
        return;
      }
      case 'TAKE_DIRTY': {
        const t = a.target as TableId;
        if (!this.tableDirty[t] || p.heldItemId) return;
        this.tableDirty[t] = false;
        const it = this.newItem('DIRTY_CUP', 0);
        p.heldItemId = it.id;
        return;
      }
      case 'DROP_DIRTY': {
        const held = this.heldBy(p);
        if (!held || held.kind !== 'DIRTY_CUP') return;
        delete this.items[held.id];
        p.heldItemId = null;
        if (this.sink === 0) this.sinkReadyTick = this.tick + secToTicks(this.content.stations.WASH.durationSec ?? 2);
        this.sink++;
        return;
      }
    }
  }

  private startStation(st: StationState, itemId: string, durationSec: number): void {
    st.phase = 'PROCESSING';
    st.itemId = itemId;
    st.startTick = this.tick;
    st.readyTick = this.tick + secToTicks(durationSec);
    this.emit('station_started', { stationId: st.id, itemId });
  }

  private discardHeld(): void {
    const held = this.held;
    if (!held) return this.say('手上沒有東西', 'info');
    if (this.player.action) return;
    if (held.kind === 'DIRTY_CUP') return this.say('髒杯要拿去洗杯台', 'warn');
    if (held.kind === 'GOODS') {
      delete this.items[held.id];
      this.player.heldItemId = null;
      this.say('貨品放回倉庫', 'info');
      return;
    }
    this.wasteItem(held, 'discarded');
    this.player.heldItemId = null;
    this.say('已丟棄', 'info');
  }

  private wasteItem(it: Item, reason: string): void {
    if (it.cost > 0) this.ledger.record(`waste:${this.day}:${it.id}`, 'WASTE', it.cost, { note: reason });
    this.emit('discarded', { itemId: it.id, kind: it.kind, cost: it.cost, reason });
    delete this.items[it.id];
  }

  // ───────────── 站點 ─────────────

  private updateStations(): void {
    for (const id of this.machines) {
      const st = this.stations[id];
      const spec = this.content.stations[id];
      if (st.phase === 'PROCESSING') {
        this.metrics.stationBusyTicks[id] = (this.metrics.stationBusyTicks[id] ?? 0) + 1;
        if (this.tick >= st.readyTick) {
          st.phase = 'READY';
          this.emit('station_ready', { stationId: id, itemId: st.itemId });
        }
      } else if (st.phase === 'READY' && spec.wasteAfterSec != null) {
        if (this.tick - st.readyTick >= secToTicks(spec.wasteAfterSec)) {
          const it = st.itemId ? this.items[st.itemId] : undefined;
          if (it) this.wasteItem(it, 'overcooked');
          st.phase = 'WASTE';
          st.itemId = null;
          st.wasteClearTick = this.tick + secToTicks(1.5);
          this.emit('station_waste', { stationId: id });
          this.say(`${spec.name}放太久，報廢了`, 'bad');
        }
      } else if (st.phase === 'WASTE' && this.tick >= st.wasteClearTick) {
        st.phase = 'EMPTY';
      }
    }
    this.updateHold();
    // 洗杯：水槽裡的髒杯自動一個一個洗
    if (this.sink > 0) {
      this.metrics.stationBusyTicks.WASH = (this.metrics.stationBusyTicks.WASH ?? 0) + 1;
      if (this.tick >= this.sinkReadyTick) {
        this.sink--;
        this.cleanCups++;
        this.emit('cup_washed', { clean: this.cleanCups });
        if (this.sink > 0) this.sinkReadyTick = this.tick + secToTicks(this.content.stations.WASH.durationSec ?? 2);
      }
    }
  }

  // ───────────── 交付 ─────────────

  /** 出餐台上做好、客人已在取餐處的杯子（耐心少的先）。 */
  deliverableSlot(): number | null {
    let best: number | null = null;
    let bestPatience = Infinity;
    for (let slot = 0; slot < this.cups.length; slot++) {
      const cup = this.cups[slot];
      if (!cup || !cup.ready) continue;
      const order = this.orders.find((o) => o.id === cup.orderId);
      if (!order || order.status !== 'READY') continue;
      const c = this.customer(order.customerId);
      if (!c || c.state !== 'WAIT_PICKUP') continue;
      if (c.patienceLeft < bestPatience) {
        best = slot;
        bestPatience = c.patienceLeft;
      }
    }
    return best;
  }

  private deliverSlot(slot: number): void {
    const cup = this.cups[slot];
    if (!cup) return;
    const order = this.orders.find((o) => o.id === cup.orderId);
    const c = order ? this.customer(order.customerId) : undefined;
    if (!order || !c || order.status !== 'READY' || c.state !== 'WAIT_PICKUP') return;
    this.deliver(order, cup, c);
    this.cups[slot] = null;
  }

  quality(bonusStations: number, penalty: number): number {
    const e = this.content.economy;
    const bonus = Math.min(bonusStations, e.maxBonusStations) * e.goodTimingBonus;
    return clamp(e.baseQuality + bonus - penalty, 0, 100);
  }

  private deliver(order: Order, cup: Cup, c: Customer): void {
    // 付款與交付是同一事件，eventId 去重確保只發生一次。
    const saleId = `sale:${this.day}:${order.id}`;
    if (this.ledger.has(saleId)) return;
    const q = this.quality(cup.bonusStations, cup.penalty);
    const remaining = clamp(c.patienceLeft / c.patienceMax, 0, 1);
    const e = this.content.economy;
    const tip = Math.max(0, Math.round(order.price * e.tipRate * remaining * (q / 100)));
    this.ledger.record(saleId, 'SALE', this.fullDay(order.price), { orderId: order.id });
    if (tip > 0) this.ledger.record(`tip:${this.day}:${order.id}`, 'TIP', this.fullDay(tip), { orderId: order.id });
    this.ledger.record(`cogs:${this.day}:${order.id}`, 'COGS', cup.cost, { orderId: order.id });
    this.countAd(c, this.fullDay(order.price + tip) - cup.cost);
    order.status = 'DELIVERED';
    this.metrics.delivered++;
    this.metrics.drinksSold[order.product]++;
    this.metrics.qualitySum += q;
    this.metrics.qualityCount++;
    this.metrics.successWaitTicks.push(c.waitTicks);
    const s = clamp(0.55 * (q / 100) + 0.35 * remaining + 0.1 * e.ambience, 0, 1);
    this.metrics.satisfaction.push(s);
    this.emit('order_delivered', { orderId: order.id, quality: q, tip, waitTicks: c.waitTicks, cost: cup.cost });
    const name = this.content.recipes[order.product].name;
    // 沒有小費後，出餐快、品質好改用一句話回饋（分數反映在口碑）
    const praise = q < 60 ? '・品質不佳' : q >= 85 && remaining >= 0.5 ? '・客人很滿意' : '';
    this.say(`+${order.price}${tip > 0 ? `（小費 ${tip}）` : ''} ${name}${praise}`, 'good');
    c.happy = q >= 60;
    if (order.service === 'DINE_IN' && c.seat) {
      this.seatTaken[c.seat] = c.id;
      c.state = 'TO_SEAT';
      c.seatLeft = secToTicks(this.content.customers.seatSec);
      c.target = { ...this.content.map.seatCells[c.seat]! };
    } else {
      this.leave(c, q < 60 ? '嗯…' : '謝謝！', null);
    }
  }

  // ───────────── 顧客更新 ─────────────

  private leave(c: Customer, bubble: string | null, _reason: LossReason | null): void {
    c.state = 'LEAVING';
    c.blockedTicks = 0;
    if (bubble) {
      c.bubble = bubble;
      c.bubbleUntil = this.tick + secToTicks(2);
    }
    const qi = this.queue.indexOf(c.id);
    if (qi >= 0) {
      this.queue.splice(qi, 1);
      this.layoutQueue();
    }
    if (c.holdingRetail) {
      const r = c.product as RetailId;
      c.holdingRetail = false;
      this.reservedRetail[r] = Math.max(0, this.reservedRetail[r] - 1);
      const cap = this.content.stations[SHELF_OF[r]].capacity ?? 3;
      this.shelf[r] = Math.min(cap, this.shelf[r] + 1);
    }
    c.target = { ...this.content.map.exit };
  }

  /** 服務失敗：記原因、滿意度 0（價拒不計）。 */
  private lose(c: Customer, reason: LossReason, bubble: string): void {
    this.metrics.lost[reason]++;
    if (reason !== 'price_rejected') {
      this.metrics.satisfaction.push(0);
      if (c.cand.ad) {
        // 新客第一次來就等到走掉，更容易留負評
        for (let i = 1; i < this.content.shop.newGuestLossWeight; i++) this.metrics.satisfaction.push(0);
        this.metrics.ad!.lost++;
      }
      this.metrics.failWaitTicks.push(c.waitTicks);
    }
    if (reason === 'out_of_stock') {
      this.metrics.stockoutByProduct[c.product] = (this.metrics.stockoutByProduct[c.product] ?? 0) + 1;
    }
    this.emit(reason === 'order_timeout' || reason === 'queue_timeout' ? 'order_abandoned' : 'customer_lost', {
      customerId: c.id,
      reason,
      product: c.product,
      waitTicks: c.waitTicks,
    });
    c.happy = false;
    if (c.orderId) {
      const order = this.orders.find((o) => o.id === c.orderId);
      if (order && (order.status === 'ACCEPTED' || order.status === 'READY')) {
        order.status = 'ABANDONED';
        order.reason = reason;
        if (order.cupSlot !== null) {
          const cup = this.cups[order.cupSlot];
          if (cup) {
            if (cup.cost > 0) this.ledger.record(`waste:${this.day}:cup:${order.id}`, 'WASTE', cup.cost, { note: 'abandoned' });
            if (cup.container === 'CLEAN_CUP') {
              if (this.sink === 0) this.sinkReadyTick = this.tick + secToTicks(this.content.stations.WASH.durationSec ?? 2);
              this.sink++;
            }
          }
          this.cups[order.cupSlot] = null;
          order.cupSlot = null;
        }
      }
    }
    c.seat = null;
    this.leave(c, bubble, reason);
  }

  /** 決定去貨架正前面，還是先站後面一格等前面那位拿完。 */
  private shelfSpot(c: Customer): 'front' | 'line' {
    const shelf = SHELF_OF[c.product as RetailId];
    const first = this.customers.find((o) => o.product === c.product && (o.state === 'AT_SHELF' || o.state === 'TO_SHELF'));
    const front = !first || first === c;
    c.target = { ...(front ? this.content.map.shelfBrowseCells : this.content.map.shelfLineCells)[shelf] };
    return front ? 'front' : 'line';
  }

  private updateCustomers(): void {
    const running = this.patienceRunning;
    if (this.echoes.length) this.echoes = this.echoes.filter((e) => this.tick < e.until);
    this.settleQueue();
    for (const c of [...this.customers]) {
      // 移動
      if (c.state === 'TO_SHELF') this.shelfSpot(c);
      // 已經站在出口就直接出去，不必再讓路
      if (c.state === 'LEAVING' && c.progress === 0 && sameCell(c.cell, this.content.map.exit)) c.yieldGoal = null;
      const res = c.target ? this.traffic.advance(c, [c.target], this.content.customers.walkSpeed / TICKS_PER_SEC, this.tick) : 'arrived';
      const arrived = res === 'arrived';
      const waiting = c.state === 'QUEUED' || c.state === 'TO_PICKUP' || c.state === 'WAIT_PICKUP' || c.state === 'AT_SHELF';
      if (waiting && running) c.waitTicks++;

      switch (c.state) {
        case 'TO_SHELF':
          if (arrived && this.shelfSpot(c) === 'front') c.state = 'AT_SHELF';
          // 貨架前已經站了人在等補貨：排在後面的人一樣會等到不耐煩
          else if (res !== 'moving' && running && --c.shelfWaitLeft <= 0) this.lose(c, 'shelf_empty', '架上沒貨');
          break;
        case 'AT_SHELF': {
          const r = c.product as RetailId;
          if (this.shelf[r] > 0) {
            this.shelf[r]--;
            this.reservedRetail[r]++;
            c.holdingRetail = true;
            this.joinQueue(c);
            break;
          }
          if (this.stock(RETAIL_STOCK[r]) - this.reservedRetail[r] <= 0) {
            this.lose(c, 'out_of_stock', '賣完了');
            break;
          }
          if (!c.bubble) {
            c.bubble = '架上空了…';
            c.bubbleUntil = this.tick + secToTicks(3);
          }
          if (running) c.shelfWaitLeft--;
          if (c.shelfWaitLeft <= 0) this.lose(c, 'shelf_empty', '架上沒貨');
          break;
        }
        case 'QUEUED':
          // 排隊就開始倒數耐心（零售照 GDD 5.2 進結帳即開始；咖啡客也有排隊耐心，
          // 2026-12-23 使用者同意，避免故意晚接單）。收銀接單後咖啡單耐心重新計算。
          if (running && !c.tutorial) {
            c.patienceLeft--;
            if (c.patienceLeft <= 0) this.lose(c, 'queue_timeout', '等太久了');
          }
          break;
        case 'TO_PICKUP':
        case 'WAIT_PICKUP':
          if (c.state === 'TO_PICKUP' && arrived) c.state = 'WAIT_PICKUP';
          if (running && !c.tutorial) {
            c.patienceLeft--;
            if (c.patienceLeft <= 0) this.lose(c, 'order_timeout', '等太久了');
          }
          break;
        case 'TO_SEAT':
          if (arrived) c.state = 'SEATED';
          break;
        case 'SEATED':
          c.seatLeft--;
          if (c.seatLeft <= 0 && c.seat) {
            this.tableDirty[c.seat] = true;
            this.seatTaken[c.seat] = null;
            this.emit('dirty_cup', { table: c.seat });
            c.seat = null;
            this.leave(c, null, null);
          }
          break;
        case 'LEAVING':
          if (arrived) {
            // 人走出去就不佔門口；話還沒說完的留在門口飄一下
            if (c.bubble && this.tick < c.bubbleUntil) this.echoes.push({ cell: { ...c.cell }, text: c.bubble, happy: c.happy, until: c.bubbleUntil });
            this.customers.splice(this.customers.indexOf(c), 1);
          }
          break;
      }
      if (c.bubble && this.tick >= c.bubbleUntil && c.state !== 'AT_SHELF') c.bubble = null;
    }
  }

  // ───────────── 打烊結算 ─────────────

  private finishDay(): void {
    // 未完成的單記為逾時、不收款
    for (const c of [...this.customers]) {
      if (c.state === 'QUEUED' || c.state === 'TO_PICKUP' || c.state === 'WAIT_PICKUP' || c.state === 'AT_SHELF' || c.state === 'TO_SHELF') {
        this.lose(c, c.orderId ? 'order_timeout' : 'closed', '打烊了');
      }
    }
    // 手上、機台、出餐台的半成品報廢
    for (const a of this.actors()) {
      const held = this.heldBy(a);
      if (held && held.kind !== 'GOODS' && held.kind !== 'DIRTY_CUP') this.wasteItem(held, 'closing');
      a.heldItemId = null;
    }
    // 置物檯上沒用完的也一樣報廢（GDD 6.2：未售已加工物日終報廢）
    this.hold.forEach((id, i) => {
      if (id && this.items[id]) this.wasteItem(this.items[id]!, 'closing');
      this.hold[i] = null;
    });
    for (const st of Object.values(this.stations)) {
      if (st.itemId && this.items[st.itemId]) this.wasteItem(this.items[st.itemId]!, 'closing');
      st.itemId = null;
      st.phase = 'EMPTY';
    }
    for (let i = 0; i < this.cups.length; i++) {
      const cup = this.cups[i];
      if (cup && cup.cost > 0) this.ledger.record(`waste:${this.day}:cup-close:${cup.orderId}`, 'WASTE', cup.cost, { note: 'closing' });
      this.cups[i] = null;
    }
    const fixed = fixedCostDue(this.content, this.plan.rescue, this.opening.cash + this.ledger.cashDelta());
    if (fixed > 0) this.ledger.record(`fixed:${this.day}`, 'FIXED', fixed);
    // 日薪按排班全日支付，中途「讓我接手」也一樣（GDD 9.2）
    for (const c of this.clerks) this.ledger.record(`wage:${this.day}:${c.job}`, 'WAGE', c.spec.wage);
    for (const c of this.clerks) this.metrics.staff![c.job] = { tasks: c.tasksDone, busyTicks: c.busyTicks };

    const expired = expireLots(this.game.lots, this.day);
    for (const ex of expired) {
      if (ex.cost > 0) this.ledger.record(`expire:${this.day}:${ex.stockId}`, 'WASTE', ex.cost, { note: 'expired' });
      this.emit('inventory_discarded', { stockId: ex.stockId, qty: ex.qty, cost: ex.cost, reason: 'expired' });
    }

    const sum = summarize(this.ledger);
    const cashStart = this.opening.cash;
    const cashEnd = cashStart + this.ledger.cashDelta();
    const scoreToday = scoreFromSatisfaction(this.metrics.satisfaction);
    const repAfter = nextReputation(this.opening.reputation, scoreToday);

    const next: GameState = structuredClone(this.game);
    next.cash = cashEnd;
    next.reputation = repAfter;
    this.report = buildReport(this.content, {
      day: this.day,
      seed: this.seed,
      rescue: this.plan.rescue,
      lattePrice: this.game.lattePrice,
      cashStart,
      cashEnd,
      summary: sum,
      inventoryValue: inventoryValue(next.lots),
      reputationBefore: this.opening.reputation,
      scoreToday,
      reputationAfter: repAfter,
      metrics: this.metrics,
      expired,
      clerks: this.clerks.map((c) => c.job),
      resting: this.plan.rescue ? [] : planRoster(this.plan).filter((j) => !this.clerks.some((c) => c.job === j)),
      invest: investCost(this.content, this.plan),
      build: this.plan.rescue ? [] : this.plan.build ?? [],
      upgrades: ownedUpgrades(this.opening),
      ...(this.adRun ? { adRun: this.adRun } : {}),
    });
    if (this.adRun) next.ad = adAfterDay(this.content, this.adRun);
    const m = this.metrics;
    const row: DayRow = {
      day: this.day,
      revenue: sum.revenue,
      profit: sum.profit,
      cash: cashEnd,
      star: scoreToday,
      rep: repAfter,
      guests: m.candidates - m.lost.price_rejected,
      lost: guestsLost(m),
      clerks: this.clerks.length,
      invest: this.report.invest ?? 0,
    };
    next.history = [...(next.history ?? []).filter((r) => r.day !== this.day), row];
    // 日報很大，只留最近幾天；更早的看 history
    next.reports = Object.fromEntries(
      Object.entries({ ...next.reports, [this.day]: this.report }).filter(([d]) => Number(d) > this.day - REPORTS_KEPT),
    );
    next.day = this.day + 1;
    this.result = next;
    this.emit('day_finished', { day: this.day, effectiveTicks: this.metrics.effectiveTicks, profit: sum.profit });
    this.phase = 'DONE';
  }

  // ───────────── 工具 ─────────────

  /** 整天結算：眼前收的一筆，代表全天 dayScale 筆。成本在庫存批次的進價裡已經放大過。 */
  private fullDay(amount: Money): Money {
    return amount * this.content.economy.dayScale;
  }

  private countAd(c: Customer, margin: Money): void {
    if (!c.cand.ad) return;
    this.metrics.ad!.served++;
    this.metrics.ad!.margin += margin;
  }

  /** 每個 tick 的忙碌統計，打烊時用來說明瓶頸在哪。 */
  private countTick(): void {
    const m = this.metrics;
    m.effectiveTicks++;
    for (const c of this.clerks) if (c.action || (this.clerkGoal(c) && !c.waiting)) c.busyTicks++;
    const p = this.player;
    const target = p.action?.target ?? p.tasks[0]?.target;
    if (target) {
      const w = this.workKind(target);
      m.playerTicks![w] = (m.playerTicks![w] ?? 0) + 1;
    }
    if (!this.freeHead() && this.ordersNeeding('espresso') - this.lattesCovering() > this.inFlight(['ESPRESSO'])) m.espressoWaitTicks!++;
    if (this.cashierState() === 'pickup_full') m.pickupFullTicks!++;
    for (const t of this.tables) if (this.tableDirty[t]) m.dirtyTicks!++;
  }

  /** 店長這件事算哪一類工作。 */
  private workKind(id: StationId): WorkKind {
    switch (this.content.stations[id].kind) {
      case 'CASHIER':
        return 'CASHIER';
      case 'TABLE':
      case 'WASH':
      case 'STORAGE':
      case 'SHELF':
        return 'FLOOR';
      case 'GRINDER':
        return 'GRIND';
      case 'MILK':
        return 'STEAM';
      case 'ESPRESSO':
        return this.held?.kind === 'GROUNDS' ? 'GRIND' : 'SERVER';
      case 'HOLD':
        return this.held?.kind === 'GROUNDS' ? 'GRIND' : this.held?.kind === 'MILK' ? 'STEAM' : 'SERVER';
      case 'SERVE':
        return this.held?.kind === 'MILK' ? 'STEAM' : 'SERVER';
    }
  }

  private say(text: string, kind: Feedback['kind']): void {
    this.feedback.push({ tick: this.tick, text, kind });
    if (this.feedback.length > 20) this.feedback.shift();
  }

  private emit(type: string, data: Record<string, unknown> = {}): void {
    this.events.push({ tick: this.tick, type, ...data });
  }
}

export const HOLD_NAME: Record<HoldKind, string> = { GROUNDS: '咖啡粉', ESPRESSO: '濃縮', MILK: '奶泡', LATTE: '拿鐵' };

/** 這樣東西放到出餐台算哪一份。 */
function servePart(kind: ItemKind): 'espresso' | 'milk' | 'latte' | null {
  return kind === 'ESPRESSO' ? 'espresso' : kind === 'MILK' ? 'milk' : kind === 'LATTE' ? 'latte' : null;
}

/** 由開店狀態 + 指令紀錄重播一天（P0-11）。 */
export function replayDay(
  content: Content,
  opening: GameState,
  plan: DayPlan,
  log: readonly LoggedCommand[],
  opts: DayOptions = {},
): DaySim {
  const sim = new DaySim(content, opening, plan, opts);
  let i = 0;
  sim.runUntilDone(40000, (s) => {
    while (i < log.length && log[i]!.tick === s.tick) {
      s.enqueue(log[i]!.cmd);
      i++;
    }
  });
  return sim;
}
