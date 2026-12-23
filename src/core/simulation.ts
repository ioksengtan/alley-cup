import { secToTicks, TICKS_PER_SEC } from './game_clock';
import type { Content } from '../domain/content';
import {
  acceptanceProbability,
  clamp,
  pacePhase,
  expectedCandidates,
  generateCandidates,
  rescueCandidates,
  segmentById,
  type Candidate,
} from '../domain/customers';
import { consumeFEFO, expireLots, inventoryValue, makeLot, stockQty } from '../domain/inventory';
import { Ledger, summarize } from '../domain/ledger';
import { fixedCostDue } from '../domain/daily_plan';
import { findPath, sameCell } from '../domain/pathfinding';
import { buildReport } from '../domain/report';
import { nextReputation, scoreFromSatisfaction } from '../domain/reputation';
import type {
  Cell,
  DayMetrics,
  DayPlan,
  DayReport,
  GameState,
  LossReason,
  Money,
  ProductId,
  RetailId,
  SegmentId,
  StationId,
  StockId,
  Tick,
} from '../domain/types';

// ───────────────────────── 型別 ─────────────────────────

export type ItemKind = 'GROUNDS' | 'ESPRESSO' | 'MILK' | 'DIRTY_CUP' | 'GOODS';

export interface Item {
  id: string;
  kind: ItemKind;
  cost: Money;
  bonusStations: number;
  penalty: number;
  product?: RetailId;
  qty?: number;
}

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

export interface Customer {
  id: string;
  candidateId: string;
  segment: SegmentId;
  product: ProductId;
  state: CustomerState;
  cell: Cell;
  path: Cell[];
  progress: number;
  target: Cell | null;
  patienceLeft: number;
  patienceMax: number;
  waitTicks: number;
  orderId: string | null;
  holdingRetail: boolean;
  seat: 'TABLE_1' | 'TABLE_2' | null;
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
  waitedTicks: number;
}

export type ActionKind =
  | 'START_GRIND'
  | 'START_EXTRACT'
  | 'START_STEAM'
  | 'PICKUP'
  | 'SERVE_ESPRESSO'
  | 'SERVE_MILK'
  | 'CASHIER'
  | 'TAKE_GOODS'
  | 'RETURN_GOODS'
  | 'RESTOCK'
  | 'TAKE_DIRTY'
  | 'DROP_DIRTY'
  | 'DELIVER';

export interface PlayerAction {
  kind: ActionKind;
  target: StationId;
  startTick: Tick;
  endTick: Tick;
}

export interface Player {
  id: 'P1';
  cell: Cell;
  path: Cell[];
  progress: number;
  facing: Cell;
  heldItemId: string | null;
  tasks: Task[];
  action: PlayerAction | null;
  pendingMove: Cell | null;
  waiting: boolean;
  moveGoal: Cell | null;
}

export type Command =
  | { type: 'MOVE'; cell: Cell }
  | { type: 'STEP'; dir: Cell }
  | { type: 'INTERACT'; target: StationId }
  | { type: 'INTERACT_HERE' }
  | { type: 'CANCEL_TASKS' }
  | { type: 'DISCARD' }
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

const TABLES = ['TABLE_1', 'TABLE_2'] as const;
type TableId = (typeof TABLES)[number];
const SHELF_OF: Record<RetailId, 'SHELF_A' | 'SHELF_B'> = { RET01: 'SHELF_A', RET02: 'SHELF_B' };
const RETAIL_STOCK: Record<RetailId, StockId> = { RET01: 'BOTTLED_MILK', RET02: 'COOKIE' };
const PROCESS_STATIONS = ['GRINDER', 'ESPRESSO', 'MILK'] as const;

// ───────────────────────── 單日模擬 ─────────────────────────

/**
 * 純邏輯的一天營業。不依賴 Phaser、DOM 或畫面幀率，可在測試中直接跑。
 * 同一份開店狀態 + 同一串指令（含 tick）重播，結果相同。
 */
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

  shelf: Record<RetailId, number> = { RET01: 0, RET02: 0 };
  reservedRetail: Record<RetailId, number> = { RET01: 0, RET02: 0 };
  cleanCups: number;
  tableDirty: Record<TableId, boolean> = { TABLE_1: false, TABLE_2: false };
  seatTaken: Record<TableId, string | null> = { TABLE_1: null, TABLE_2: null };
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

  constructor(content: Content, opening: GameState, plan: DayPlan, opts: DayOptions = {}) {
    this.content = content;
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

    this.candidates = plan.rescue
      ? rescueCandidates(content, e.rescue.customers, e.serviceSec)
      : generateCandidates(content, this.seed, expectedCandidates(content, opening.reputation), e.serviceSec);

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

    this.player = {
      id: 'P1',
      cell: { ...content.map.spawn },
      path: [],
      progress: 0,
      facing: { x: 0, y: 1 },
      heldItemId: null,
      tasks: [],
      action: null,
      pendingMove: null,
      waiting: false,
      moveGoal: null,
    };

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
    return this.player.heldItemId ? this.items[this.player.heldItemId] ?? null : null;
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
    return this.ledger.sum('SALE') + this.ledger.sum('TIP');
  }

  stock(id: StockId): number {
    return stockQty(this.game.lots, id);
  }

  storageAvailable(r: RetailId): number {
    const held = this.held;
    const carried = held && held.kind === 'GOODS' && held.product === r ? held.qty ?? 0 : 0;
    return Math.max(0, this.stock(RETAIL_STOCK[r]) - this.shelf[r] - this.reservedRetail[r] - carried);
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
    // 4. 玩家行動、移動
    this.updatePlayer();
    // 5. 站點計時
    this.updateStations();
    // 6. 交付：GDD 3.2 由玩家點出餐台或客人交餐（見 DELIVER 動作）
    // 7. 顧客（移動、耐心、離開）
    this.updateCustomers();
    // 8. 統計
    if (this.phase === 'SERVICE' || this.phase === 'CLOSE') this.metrics.effectiveTicks++;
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
        if (!p.action) this.stopPathAtNextCell();
        return;
      case 'DISCARD':
        this.discardHeld();
        return;
      case 'MOVE': {
        p.tasks = [];
        p.waiting = false;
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
        p.facing = { ...cmd.dir };
        const from = p.progress > 0 && p.path[0] ? p.path[0] : p.cell;
        const to = { x: from.x + cmd.dir.x, y: from.y + cmd.dir.y };
        if (!this.playerPassable(to)) {
          p.path = p.progress > 0 && p.path[0] ? [p.path[0]] : [];
          return;
        }
        p.path = p.progress > 0 && p.path[0] ? [p.path[0], to] : [to];
        return;
      }
      case 'INTERACT': {
        if (p.tasks.length >= 3) {
          this.say('待辦已滿（最多 3 件），先完成或取消', 'warn');
          return;
        }
        // 正在照「點地板」走路時點站點：不必走完原路，直接改去站點
        if (p.tasks.length === 0 && !p.action && p.moveGoal) this.stopPathAtNextCell();
        p.tasks.push({ target: cmd.target, waitedTicks: 0 });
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
    if (t.spawned < script.length && !tutorialCustomersLeft && !this.tutorialNeedsRestock) {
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
      !this.tableDirty.TABLE_1 &&
      !this.tableDirty.TABLE_2 &&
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
      this.nextCandidate++;
      this.spawnCustomer(cand, false);
    }
  }

  priceOf(product: ProductId): Money {
    if (product === 'DR02') return this.game.lattePrice;
    return this.content.recipes[product].basePrice;
  }

  private spawnCustomer(cand: Candidate, tutorial: boolean): void {
    const seg = segmentById(this.content, cand.segment);
    const c: Customer = {
      id: `${cand.id}`,
      candidateId: cand.id,
      segment: cand.segment,
      product: cand.product,
      state: 'LEAVING',
      cell: { ...this.content.map.door },
      path: [],
      progress: 0,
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

    if (recipe.kind === 'RETAIL') {
      const r = c.product as RetailId;
      if (this.stock(RETAIL_STOCK[r]) - this.reservedRetail[r] <= 0) {
        this.lose(c, 'out_of_stock', `${recipe.name}賣完了`);
        return;
      }
      c.state = 'TO_SHELF';
      this.walkTo(c, this.content.map.shelfBrowseCells[SHELF_OF[r]]);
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
      const target = cells[Math.min(i, cells.length - 1)]!;
      if (!c.target || !sameCell(c.target, target)) this.walkTo(c, target);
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
    add(this.player.heldItemId);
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

  beansFree(): number {
    return this.stock('BEAN') + this.inFlight(['GROUNDS', 'ESPRESSO']) - this.ordersNeeding('espresso');
  }
  milkFree(): number {
    return this.stock('FRESH_MILK') + this.inFlight(['MILK']) - this.ordersNeeding('milk');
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
    if (this.beansFree() <= 0) return false;
    if (product === 'DR02' && this.milkFree() <= 0) return false;
    return this.takeoutCupsFree() > 0 || this.cleanCupsFree() > 0;
  }

  private freeTable(): TableId | null {
    for (const t of TABLES) {
      const reserved = this.orders.some((o) => o.status !== 'DELIVERED' && o.status !== 'ABANDONED' && this.customer(o.customerId)?.seat === t);
      if (!this.tableDirty[t] && !this.seatTaken[t] && !reserved) return t;
    }
    return null;
  }

  // ───────────── 收銀 ─────────────

  /** 收銀台處理隊首：零售結帳，或飲料接單。 */
  private processCashier(): void {
    const id = this.queue[0];
    if (!id) {
      this.say('沒有排隊的客人', 'info');
      return;
    }
    const c = this.customer(id)!;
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
      this.ledger.record(eventId, 'SALE', recipe.basePrice, { orderId: c.id });
      this.ledger.record(`cogs:${this.day}:${c.id}`, 'COGS', used.cost, { orderId: c.id });
      this.metrics.retailSold++;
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
    this.walkTo(c, this.freePickupCell(c));
    this.emit('order_accepted', { orderId: order.id, customerId: c.id, product: order.product, service, price: order.price });
    this.say(`接單 #${order.seq} ${recipe.name}${service === 'DINE_IN' ? '（內用）' : '（外帶）'}`, 'info');
  }

  private freePickupCell(c: Customer): Cell {
    const taken = this.customers
      .filter((o) => o !== c && (o.state === 'TO_PICKUP' || o.state === 'WAIT_PICKUP') && o.target)
      .map((o) => o.target!);
    return (
      this.content.map.pickupCells.find((p) => !taken.some((t) => sameCell(t, p))) ??
      this.content.map.pickupCells[0]!
    );
  }

  // ───────────── 玩家 ─────────────

  playerPassable(cell: Cell): boolean {
    const m = this.content.map;
    if (cell.x < 0 || cell.y < 0 || cell.x >= m.width || cell.y >= m.height) return false;
    if (m.walls[cell.y]?.[cell.x]) return false;
    for (const s of Object.values(m.stations)) if (sameCell(s.cell, cell)) return false;
    // 已站定的排隊客不能穿過
    for (const id of this.queue) {
      const c = this.customer(id);
      if (c && c.path.length === 0 && sameCell(c.cell, cell)) return false;
    }
    return true;
  }

  private customerPassable(cell: Cell): boolean {
    const m = this.content.map;
    if (cell.x < 0 || cell.y < 0 || cell.x >= m.width || cell.y >= m.height) return false;
    if (m.walls[cell.y]?.[cell.x]) return false;
    for (const s of Object.values(m.stations)) if (sameCell(s.cell, cell)) return false;
    return true;
  }

  private planMoveTo(goal: Cell): boolean {
    const p = this.player;
    const from = p.progress > 0 && p.path[0] ? p.path[0] : p.cell;
    const path = findPath(from, [goal], (c) => this.playerPassable(c) || sameCell(c, p.cell), this.content.map.width, this.content.map.height);
    if (!path) {
      this.say('走不過去', 'warn');
      p.moveGoal = null;
      this.emit('command_rejected', { command: 'MOVE', reason: 'no_path' });
      return false;
    }
    p.path = p.progress > 0 && p.path[0] ? [p.path[0], ...path] : path;
    p.moveGoal = { ...goal };
    return true;
  }

  private stopPathAtNextCell(): void {
    const p = this.player;
    p.path = p.progress > 0 && p.path[0] ? [p.path[0]] : [];
    p.moveGoal = null;
  }

  private updatePlayer(): void {
    const p = this.player;
    // 動作進行中
    if (p.action) {
      if (this.tick >= p.action.endTick) {
        const a = p.action;
        p.action = null;
        this.completeAction(a);
        p.tasks.shift();
        if (p.pendingMove) {
          const goal = p.pendingMove;
          p.pendingMove = null;
          this.planMoveTo(goal);
        }
      }
      return;
    }
    // 走路
    if (p.path.length > 0) {
      this.advancePlayerMove();
      return;
    }
    // 任務
    const task = p.tasks[0];
    if (!task) return;
    const access = this.content.map.stations[task.target].access;
    if (!access.some((a) => sameCell(a, p.cell))) {
      const path = findPath(p.cell, access, (c) => this.playerPassable(c), this.content.map.width, this.content.map.height);
      if (!path) {
        this.say(`走不到${this.content.stations[task.target].name}`, 'warn');
        this.emit('command_rejected', { command: 'INTERACT', target: task.target, reason: 'no_path' });
        p.tasks.shift();
        return;
      }
      p.path = path;
      p.moveGoal = path[path.length - 1] ?? null;
      this.advancePlayerMove();
      return;
    }
    // 到站：面向站點
    const sc = this.content.map.stations[task.target].cell;
    p.facing = { x: Math.sign(sc.x - p.cell.x), y: Math.sign(sc.y - p.cell.y) };
    const outcome = this.tryStartAction(task);
    if (outcome === 'wait') {
      p.waiting = true;
      task.waitedTicks++;
      if (this.patienceRunning) this.metrics.stationWaitTicks++;
      if (task.waitedTicks > secToTicks(15)) {
        p.waiting = false;
        this.say(`在${this.content.stations[task.target].name}等太久，先跳過這件`, 'warn');
        p.tasks.shift();
      }
      return;
    }
    p.waiting = false;
    if (outcome === 'fail') p.tasks.shift();
    if (outcome === 'instant') p.tasks.shift();
  }

  private advancePlayerMove(): void {
    const p = this.player;
    const next = p.path[0];
    if (!next) return;
    if (p.progress === 0 && !this.playerPassable(next)) {
      // 被擋住：重算路線
      const goal = p.moveGoal;
      const task = p.tasks[0];
      const goals = task ? this.content.map.stations[task.target].access : goal ? [goal] : [];
      const path = goals.length
        ? findPath(p.cell, goals, (c) => this.playerPassable(c), this.content.map.width, this.content.map.height)
        : null;
      if (!path || path.length === 0) {
        p.path = [];
        if (goals.length) this.say('路被擋住了', 'warn');
        return;
      }
      p.path = path;
    }
    const target = p.path[0]!;
    p.facing = { x: Math.sign(target.x - p.cell.x), y: Math.sign(target.y - p.cell.y) };
    p.progress += this.content.economy.playerSpeed / TICKS_PER_SEC;
    if (this.patienceRunning) this.metrics.walkTicks++;
    if (p.progress >= 1 - 1e-9) {
      p.cell = p.path.shift()!;
      p.progress = 0;
    }
  }

  private newItem(kind: ItemKind, cost: Money, extra: Partial<Item> = {}): Item {
    const it: Item = { id: `I${++this.idSeq}`, kind, cost, bonusStations: 0, penalty: 0, ...extra };
    this.items[it.id] = it;
    return it;
  }

  private startAction(kind: ActionKind, target: StationId): 'started' {
    const spec = this.content.stations[target];
    const sec = kind === 'DELIVER' ? spec.deliverSec ?? 0.5 : spec.startSec;
    this.player.action = { kind, target, startTick: this.tick, endTick: this.tick + Math.max(1, secToTicks(sec)) };
    return 'started';
  }

  /** 驗證並開始動作。回傳 started / wait / fail / instant。 */
  private tryStartAction(task: Task): 'started' | 'wait' | 'fail' | 'instant' {
    const id = task.target;
    const st = this.stations[id];
    const held = this.held;
    const spec = this.content.stations[id];
    const fail = (msg: string, reason: string): 'fail' => {
      this.say(msg, 'warn');
      this.emit('command_rejected', { command: 'INTERACT', target: id, reason });
      return 'fail';
    };
    switch (spec.kind) {
      case 'GRINDER':
      case 'MILK':
      case 'ESPRESSO': {
        if (st.phase === 'READY') {
          if (held) return fail('先放下手上的東西，才能拿', 'hands_full');
          return this.startAction('PICKUP', id);
        }
        if (st.phase === 'PROCESSING' || st.phase === 'WASTE') {
          if (held) return fail(`${spec.name}還在忙`, 'station_busy');
          return 'wait';
        }
        // EMPTY
        if (spec.kind === 'ESPRESSO') {
          if (!held) return fail('先到磨豆機磨豆', 'need_grounds');
          if (held.kind !== 'GROUNDS') return fail('義式機要放咖啡粉', 'wrong_item');
          return this.startAction('START_EXTRACT', id);
        }
        if (held) return fail('手上已經有東西了', 'hands_full');
        if (spec.kind === 'GRINDER') {
          if (this.stock('BEAN') <= 0) return fail('咖啡豆用完了', 'out_of_stock');
          return this.startAction('START_GRIND', id);
        }
        if (this.stock('FRESH_MILK') <= 0) return fail('鮮奶用完了', 'out_of_stock');
        return this.startAction('START_STEAM', id);
      }
      case 'SERVE': {
        if (!held) {
          if (this.deliverableSlot() !== null) return this.startAction('DELIVER', id);
          if (this.cups.some((c) => c?.ready)) return 'wait'; // 客人還在走過來
          return fail('把濃縮或奶泡拿來這裡出餐', 'need_item');
        }
        if (held.kind === 'ESPRESSO' || held.kind === 'MILK') {
          const part = held.kind === 'ESPRESSO' ? 'espresso' : 'milk';
          const t = this.findCupTarget(part);
          if (t === 'no_order') return fail(part === 'espresso' ? '目前沒有需要濃縮的訂單，先到收銀接單' : '目前沒有拿鐵單需要奶泡', 'no_order');
          if (t === 'full') return fail('出餐台滿了', 'serve_full');
          return this.startAction(part === 'espresso' ? 'SERVE_ESPRESSO' : 'SERVE_MILK', id);
        }
        return fail('出餐台只收濃縮或奶泡', 'wrong_item');
      }
      case 'CASHIER':
        if (this.queue.length === 0) return fail('沒有排隊的客人', 'no_customer');
        return this.startAction('CASHIER', id);
      case 'STORAGE': {
        if (held && held.kind === 'GOODS') return this.startAction('RETURN_GOODS', id);
        if (held) return fail('手上已經有東西了', 'hands_full');
        const pick = this.pickRestockProduct();
        if (!pick) {
          const anyStock = (['RET01', 'RET02'] as RetailId[]).some((r) => this.storageAvailable(r) > 0);
          return fail(anyStock ? '貨架都是滿的' : '倉庫沒有零售貨了', 'nothing_to_take');
        }
        return this.startAction('TAKE_GOODS', id);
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
        return this.startAction('RESTOCK', id);
      }
      case 'TABLE': {
        const t = id as TableId;
        if (!this.tableDirty[t]) return fail('桌上沒有髒杯', 'no_dirty');
        if (held) return fail('手上已經有東西了', 'hands_full');
        return this.startAction('TAKE_DIRTY', id);
      }
      case 'WASH': {
        if (!held) return fail('把桌上的髒杯拿來洗', 'need_dirty');
        if (held.kind !== 'DIRTY_CUP') return fail('洗杯台只收髒杯', 'wrong_item');
        return this.startAction('DROP_DIRTY', id);
      }
    }
  }

  private pickRestockProduct(): RetailId | null {
    let best: RetailId | null = null;
    let bestDeficit = 0;
    for (const r of ['RET01', 'RET02'] as RetailId[]) {
      const cap = this.content.stations[SHELF_OF[r]].capacity ?? 3;
      const deficit = cap - this.shelf[r];
      if (deficit > bestDeficit && this.storageAvailable(r) > 0) {
        best = r;
        bestDeficit = deficit;
      }
    }
    return best;
  }

  private findCupTarget(part: 'espresso' | 'milk'): number | 'no_order' | 'full' {
    // 已在出餐台、缺這一份的杯子，耐心少的先
    const open = this.openDrinkOrders()
      .filter((o) => part === 'espresso' || o.product === 'DR02')
      .sort((a, b) => this.patienceOf(a) - this.patienceOf(b) || a.seq - b.seq);
    for (const o of open) {
      if (o.cupSlot === null) continue;
      const cup = this.cups[o.cupSlot];
      if (cup && (part === 'espresso' ? !cup.hasEspresso : !cup.hasMilk)) return o.cupSlot;
    }
    const noCup = open.find((o) => o.cupSlot === null);
    if (!noCup) return 'no_order';
    const free = this.cups.findIndex((c) => c === null);
    if (free < 0) return 'full';
    return -1 - free; // 負數代表要在 free 槽開新杯
  }

  private patienceOf(o: Order): number {
    return this.customer(o.customerId)?.patienceLeft ?? 0;
  }

  private completeAction(a: PlayerAction): void {
    const p = this.player;
    const st = this.stations[a.target];
    const spec = this.content.stations[a.target];
    switch (a.kind) {
      case 'START_GRIND': {
        const used = consumeFEFO(this.game.lots, 'BEAN', 1);
        if (!used.ok) return this.say('咖啡豆用完了', 'warn');
        const it = this.newItem('GROUNDS', used.cost);
        this.startStation(st, it.id, spec.durationSec ?? 1);
        this.emit('inventory_used', { stockId: 'BEAN', qty: 1, cost: used.cost, reason: 'grind' });
        return;
      }
      case 'START_STEAM': {
        const used = consumeFEFO(this.game.lots, 'FRESH_MILK', 1);
        if (!used.ok) return this.say('鮮奶用完了', 'warn');
        const it = this.newItem('MILK', used.cost);
        this.startStation(st, it.id, spec.durationSec ?? 1);
        this.emit('inventory_used', { stockId: 'FRESH_MILK', qty: 1, cost: used.cost, reason: 'steam' });
        return;
      }
      case 'START_EXTRACT': {
        const held = this.held;
        if (!held || held.kind !== 'GROUNDS' || st.phase !== 'EMPTY') return;
        held.kind = 'ESPRESSO';
        p.heldItemId = null;
        this.startStation(st, held.id, spec.durationSec ?? 1);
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
      case 'SERVE_MILK': {
        const held = this.held;
        const part = a.kind === 'SERVE_ESPRESSO' ? 'espresso' : 'milk';
        if (!held || held.kind !== (part === 'espresso' ? 'ESPRESSO' : 'MILK')) return;
        const t = this.findCupTarget(part);
        if (t === 'no_order' || t === 'full') return this.say('剛剛那張單已經沒了', 'warn');
        let slot = t;
        if (t < 0) {
          slot = -1 - t;
          const order = this.openDrinkOrders()
            .filter((o) => (part === 'espresso' || o.product === 'DR02') && o.cupSlot === null)
            .sort((x, y) => this.patienceOf(x) - this.patienceOf(y) || x.seq - y.seq)[0]!;
          let containerCost = 0;
          if (order.service === 'TAKEOUT') {
            const used = consumeFEFO(this.game.lots, 'TAKEOUT_CUP', 1);
            if (!used.ok) return this.say('外帶杯用完了', 'warn');
            containerCost = used.cost;
          } else {
            if (this.cleanCups <= 0) return this.say('沒有乾淨的杯子', 'warn');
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
        if (part === 'espresso') cup.hasEspresso = true;
        else cup.hasMilk = true;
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
      case 'DELIVER': {
        const slot = this.deliverableSlot();
        if (slot !== null) this.deliverSlot(slot);
        return;
      }
      case 'TAKE_GOODS': {
        const r = this.pickRestockProduct();
        if (!r) return;
        const carry = this.content.stations.STORAGE.carryMax ?? 3;
        const cap = this.content.stations[SHELF_OF[r]].capacity ?? 3;
        const qty = Math.min(carry, this.storageAvailable(r), cap - this.shelf[r]);
        if (qty <= 0) return;
        const it = this.newItem('GOODS', 0, { product: r, qty });
        p.heldItemId = it.id;
        return;
      }
      case 'RETURN_GOODS': {
        const held = this.held;
        if (held && held.kind === 'GOODS') {
          delete this.items[held.id];
          p.heldItemId = null;
        }
        return;
      }
      case 'RESTOCK': {
        const held = this.held;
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
        const held = this.held;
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
    for (const id of PROCESS_STATIONS) {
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
    this.ledger.record(saleId, 'SALE', order.price, { orderId: order.id });
    if (tip > 0) this.ledger.record(`tip:${this.day}:${order.id}`, 'TIP', tip, { orderId: order.id });
    this.ledger.record(`cogs:${this.day}:${order.id}`, 'COGS', cup.cost, { orderId: order.id });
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
    this.say(`+${order.price}${tip > 0 ? `（小費 ${tip}）` : ''} ${name}${q < 60 ? '・品質不佳' : ''}`, 'good');
    c.happy = q >= 60;
    if (order.service === 'DINE_IN' && c.seat) {
      this.seatTaken[c.seat] = c.id;
      c.state = 'TO_SEAT';
      c.seatLeft = secToTicks(this.content.customers.seatSec);
      this.walkTo(c, this.content.map.seatCells[c.seat]);
    } else {
      this.leave(c, q < 60 ? '嗯…' : '謝謝！', null);
    }
  }

  // ───────────── 顧客更新 ─────────────

  private walkTo(c: Customer, target: Cell): void {
    c.target = { ...target };
    const from = c.progress > 0 && c.path[0] ? c.path[0] : c.cell;
    const path = findPath(from, [target], (x) => this.customerPassable(x), this.content.map.width, this.content.map.height);
    c.path = path ? (c.progress > 0 && c.path[0] ? [c.path[0], ...path] : path) : [];
  }

  private leave(c: Customer, bubble: string | null, _reason: LossReason | null): void {
    c.state = 'LEAVING';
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
    this.walkTo(c, this.content.map.door);
  }

  /** 服務失敗：記原因、滿意度 0（價拒不計）。 */
  private lose(c: Customer, reason: LossReason, bubble: string): void {
    this.metrics.lost[reason]++;
    if (reason !== 'price_rejected') {
      this.metrics.satisfaction.push(0);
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

  private updateCustomers(): void {
    const running = this.patienceRunning;
    for (const c of [...this.customers]) {
      // 移動
      if (c.path.length > 0) {
        c.progress += this.content.customers.walkSpeed / TICKS_PER_SEC;
        if (c.progress >= 1 - 1e-9) {
          c.cell = c.path.shift()!;
          c.progress = 0;
        }
      }
      const arrived = c.path.length === 0;
      const waiting = c.state === 'QUEUED' || c.state === 'TO_PICKUP' || c.state === 'WAIT_PICKUP' || c.state === 'AT_SHELF';
      if (waiting && running) c.waitTicks++;

      switch (c.state) {
        case 'TO_SHELF':
          if (arrived) {
            c.state = 'AT_SHELF';
            c.shelfWaitLeft = secToTicks(this.content.customers.shelfWaitSec);
          }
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
          if (arrived && sameCell(c.cell, this.content.map.door) && this.tick >= c.bubbleUntil) {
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
    const held = this.held;
    if (held && held.kind !== 'GOODS' && held.kind !== 'DIRTY_CUP') this.wasteItem(held, 'closing');
    this.player.heldItemId = null;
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
    });
    next.reports = { ...next.reports, [this.day]: this.report };
    next.day = this.day + 1;
    this.result = next;
    this.emit('day_finished', { day: this.day, effectiveTicks: this.metrics.effectiveTicks, profit: sum.profit });
    this.phase = 'DONE';
  }

  // ───────────── 工具 ─────────────

  private say(text: string, kind: Feedback['kind']): void {
    this.feedback.push({ tick: this.tick, text, kind });
    if (this.feedback.length > 20) this.feedback.shift();
  }

  private emit(type: string, data: Record<string, unknown> = {}): void {
    this.events.push({ tick: this.tick, type, ...data });
  }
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
