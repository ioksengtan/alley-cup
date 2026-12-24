import Phaser from 'phaser';
import type { GameClock } from '../core/game_clock';
import { secToTicks } from '../core/game_clock';
import type { Actor, Clerk, Command, Customer, DaySim } from '../core/simulation';
import { cellOpen } from '../domain/content';
import type { Content } from '../domain/content';
import { findPath } from '../domain/pathfinding';
import type { Cell, ClerkJob, StationId, StationKind, TableId } from '../domain/types';
import { makeProjection, type Projection, type Pt, type ViewMode } from './projection';

// GDD 13.2 色彩；站點底色加深到白字對比 ≥ 4.5:1（GDD 12.1）。
const C = {
  bg: 0xf5e8d6,
  work: 0xe9dfcf,
  floor: 0xddd5c7,
  grout: 0xcabfae,
  wall: 0x8c7a68,
  wallTop: 0xa69280,
  woodDark: 0x6e5136,
  green: 0x547c67,
  brick: 0xa95f51,
  ink: 0x342c26,
  ok: 0x39745c,
  warnRing: 0xc08531,
  bad: 0xa8443a,
  cream: 0xfff8ee,
  inner: 0xe3cfae, // 內場地板
  apron: 0xcfd8c4, // 補貨區
  counter: 0x9a7650,
  clerk: 0x3f6f8c,
};
const SEG_COLOR: Record<string, number> = { OFFICE: 0x4f6480, STUDENT: 0x5d7d45, ELDER: 0x8a6446 };
const STATION_FILL: Record<StationId, number> = {
  GRINDER: 0x55605e,
  ESPRESSO: 0x4a5452,
  MILK: 0x5c6866,
  WASH: 0x4c6b78,
  SERVE: 0x7f5f40,
  CASHIER: 0x4e7562,
  STORAGE: 0x6e5136,
  SHELF_A: 0x7f5f40,
  SHELF_B: 0x7f5f40,
  TABLE_1: 0x8a6a48,
  TABLE_2: 0x8a6a48,
  TABLE_3: 0x8a6a48,
  TABLE_4: 0x8a6a48,
  TABLE_5: 0x8a6a48,
  ESPRESSO_2: 0x4a5452,
  HOLD: 0x8a5a2e,
};
/** 斜俯視時的設備高度（畫布像素，2× 輸出）。低矮設備減少遮擋。 */
const ISO_HEIGHT: Record<StationKind, number> = {
  GRINDER: 52,
  ESPRESSO: 52,
  MILK: 52,
  WASH: 40,
  SERVE: 40,
  CASHIER: 44,
  STORAGE: 60,
  SHELF: 64,
  TABLE: 26,
  HOLD: 44,
};
const COUNTER_H = 36;
/** 置物檯各種東西的底色與字。 */
const HOLD_LOOK: Record<string, { fill: number; text: string; mark: string }> = {
  GROUNDS: { fill: 0x5b3f27, text: '#fff8ee', mark: '粉' },
  ESPRESSO: { fill: 0x2f1d10, text: '#fff8ee', mark: '濃' },
  MILK: { fill: 0xf4efe6, text: '#342c26', mark: '奶' },
  LATTE: { fill: 0xd9b48a, text: '#342c26', mark: '拿' },
};
/** 站點完成閃光長度（tick，20 tick = 1 秒）。 */
const READY_FLASH_TICKS = 12;
const ITEM_LABEL: Record<string, string> = { GROUNDS: '咖啡粉', ESPRESSO: '濃縮', MILK: '奶泡', LATTE: '拿鐵', DIRTY_CUP: '髒杯', GOODS: '貨' };
const CREAM = '#fff8ee';
/** 斜俯視直式時，原店的鏡頭寬（畫布像素）；擴店後放寬到裝得下新的桌子。 */
const ISO_VIEW_W = 832;
/** 店員身上的字：一個字說明他在做什麼。 */
const CLERK_MARK: Record<ClerkJob, string> = { CASHIER: '收銀', SERVER: '出餐', GRIND: '磨豆', STEAM: '奶泡', FLOOR: '外場' };
/** 斜俯視場景字的最小字級（乘上 k 後約 30 畫布像素）。 */
const ISO_MIN_FONT = 23;
const INK = '#342c26';

export interface WorldHooks {
  /** 今天的店（擴店後格局、機器都會變）。 */
  getContent(): Content;
  clock: GameClock;
  getSim(): DaySim | null;
  getView(): ViewMode;
  highlight(): StationId | null;
  onCommand(cmd: Command): void;
  afterFrame(ticksRun: number): void;
}

interface StationGeom {
  id: StationId;
  foot: Pt;
  labelY: number;
  stateY: number;
  /** 動態狀態（倒數環、好了、排隊數）畫的位置；斜俯視時浮在設備上方。 */
  floatY: number;
  lift: number;
  hit: { x0: number; x1: number; y0: number; y1: number; cx: number; cy: number };
}

export class WorldScene extends Phaser.Scene {
  private hooks!: WorldHooks;
  private P: Projection = makeProjection('iso');
  private stat!: Phaser.GameObjects.Graphics;
  private g!: Phaser.GameObjects.Graphics;
  /** 標籤、徽章、泡泡畫在最上層，底下的站名才不會透出來。 */
  private top!: Phaser.GameObjects.Graphics;
  private texts: Phaser.GameObjects.Text[] = [];
  private textCursor = 0;
  private ripples: { x: number; y: number; t: number }[] = [];
  private lastTime = 0;
  private geoms: Record<string, StationGeom> = {};
  /** 鏡頭看到的範圍（斜俯視直式時只框住有東西的那一塊）。 */
  private view = { w: 0, h: 0 };
  private viewKey = '';
  /** 目前畫的店；擴店後換一份，底圖和點擊範圍要重算。 */
  private shop!: Content;
  /** 店變大、鏡頭拉遠時，場景字跟著放大，看起來才不會太小。 */
  private zoomText = 1;
  private camX = 0;
  private camY = 0;
  /** 所有站點、排隊、取餐、入口格涵蓋的畫面中心 x。 */
  private focusX = 0;
  /** 上面那些格子涵蓋多寬。 */
  private spanW = 0;
  private tapFx: { station?: StationId; cell?: Cell; t: number } | null = null;

  constructor() {
    super('world');
  }

  init(data: { hooks: WorldHooks }): void {
    this.hooks = data.hooks;
    this.shop = data.hooks.getContent();
  }

  create(): void {
    this.cameras.main.setBackgroundColor(C.bg);
    this.stat = this.add.graphics().setDepth(-2);
    this.g = this.add.graphics();
    this.top = this.add.graphics().setDepth(20);
    this.applyView(this.hooks.getView(), true);
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => this.onPointer(p));
  }

  get projection(): Projection {
    return this.P;
  }

  /**
   * 斜俯視在直式手機上，鏡頭只框住店裡有東西的範圍（約 832 畫布像素寬），
   * 讓格子約 60pt、場景字約 14pt（GDD 12.1 的下限），而且所有站點都在畫面內點得到。
   * 橫向或桌面就看整間店。
   */
  private chooseView(): { w: number; h: number } {
    const P = this.P;
    const ps = this.scale.parentSize;
    const pw = ps?.width || 390;
    const ph = ps?.height || 470;
    if (P.mode !== 'iso' || pw / ph > 1.15) return { w: P.gameW, h: P.gameH };
    const w = Math.min(P.gameW, Math.max(ISO_VIEW_W, this.spanW));
    const h = Math.min(P.gameH, Math.max(560, Math.round((w * ph) / pw)));
    return { w, h };
  }

  private applyView(mode: ViewMode, force = false): void {
    const shop = this.hooks.getContent();
    const modeChanged = force || mode !== this.P.mode || shop !== this.shop;
    if (modeChanged) {
      this.shop = shop;
      this.P = makeProjection(mode, shop.map);
      this.computeGeoms();
    }
    const v = this.chooseView();
    const key = `${mode}:${v.w}x${v.h}`;
    if (!modeChanged && key === this.viewKey) return;
    this.viewKey = key;
    this.view = v;
    this.scale.setGameSize(v.w, v.h);
    const cam = this.cameras.main;
    cam.setSize(v.w, v.h);
    cam.setBounds(0, 0, this.P.gameW, this.P.gameH);
    this.camX = (this.P.gameW - v.w) / 2;
    this.camY = (this.P.gameH - v.h) / 2;
    cam.setScroll(this.camX, this.camY);
    this.zoomText = mode === 'iso' ? Math.min(1.25, Math.max(1, v.w === this.P.gameW ? 1 : v.w / ISO_VIEW_W)) : 1;
    if (!modeChanged) return;
    this.stat.clear();
    if (mode === 'iso') this.drawFloorIso(this.stat);
    else this.drawFloorTop(this.stat);
  }

  private fs(n: number): number {
    return Math.round(n * this.P.k);
  }

  // ───────── 幾何 ─────────

  private computeGeoms(): void {
    const P = this.P;
    const content = this.shop;
    this.geoms = {};
    const m = content.map;
    const xs = [
      ...Object.values(m.stations).flatMap((s) => [s.cell, ...s.access]).map((c) => P.floor(c.x, c.y).x),
      ...[...m.queueCells, ...m.pickupCells, ...Object.values(m.shelfBrowseCells), m.door, m.exit].map((c) => P.floor(c.x, c.y).x),
    ];
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    this.focusX = (x0 + x1) / 2;
    this.spanW = Math.round(x1 - x0 + P.tileW * 1.1);
    for (const [id, s] of Object.entries(content.map.stations) as [StationId, { cell: Cell }][]) {
      const foot = P.floor(s.cell.x, s.cell.y);
      if (P.mode === 'top') {
        const h = P.tileW * 0.8;
        this.geoms[id] = {
          id,
          foot,
          lift: 0,
          labelY: foot.y - 22,
          stateY: foot.y + 14,
          floatY: foot.y + 14,
          hit: { x0: foot.x - h, x1: foot.x + h, y0: foot.y - h, y1: foot.y + h, cx: foot.x, cy: foot.y },
        };
      } else {
        const lift = ISO_HEIGHT[content.stations[id].kind];
        const topC = foot.y - lift;
        this.geoms[id] = {
          id,
          foot,
          lift,
          labelY: topC - 15,
          stateY: topC + 16,
          floatY: topC - P.tileH / 2 - 30,
          hit: {
            x0: foot.x - P.tileW * 0.56,
            x1: foot.x + P.tileW * 0.56,
            y0: topC - P.tileH / 2 - 40,
            y1: foot.y + P.tileH * 0.55,
            cx: foot.x,
            cy: (topC + foot.y) / 2,
          },
        };
      }
    }
  }

  private diamond(cx: number, cy: number, s = 1): Phaser.Math.Vector2[] {
    const w = (this.P.tileW / 2) * s;
    const h = (this.P.tileH / 2) * s;
    return [
      new Phaser.Math.Vector2(cx, cy - h),
      new Phaser.Math.Vector2(cx + w, cy),
      new Phaser.Math.Vector2(cx, cy + h),
      new Phaser.Math.Vector2(cx - w, cy),
    ];
  }

  // ───────── 地面 ─────────

  private drawFloorTop(g: Phaser.GameObjects.Graphics): void {
    const m = this.shop.map;
    const c = this.P.tileW;
    for (let y = 0; y < m.height; y++) {
      for (let x = 0; x < m.width; x++) {
        const f = this.P.floor(x, y);
        const left = f.x - c / 2;
        const top = f.y - c / 2;
        if (m.walls[y]![x]) {
          g.fillStyle(C.wall, 1);
          g.fillRect(left, top, c, c);
          continue;
        }
        g.fillStyle(this.floorColor(x, y), 1);
        g.fillRect(left, top, c, c);
        g.fillStyle(C.grout, 1);
        for (let i = 0; i < 3; i++) g.fillCircle(left + ((x * 37 + y * 17 + i * 29) % 80) + 8, top + ((x * 23 + y * 41 + i * 53) % 80) + 8, 3);
        g.lineStyle(1, C.grout, 0.6);
        g.strokeRect(left, top, c, c);
      }
    }
    for (const [d, color] of [[m.door, C.green], [m.exit, C.brick]] as const) {
      const f = this.P.floor(d.x, d.y);
      g.fillStyle(color, 1);
      g.fillRect(f.x - c / 2 + 8, f.y + c / 2 - 10, c - 16, 10);
    }
    for (const gate of this.zoneCells('GATE')) {
      const f = this.P.floor(gate.x, gate.y);
      g.lineStyle(6, C.woodDark, 0.8);
      g.lineBetween(f.x - c / 2, f.y - c / 2, f.x - c / 2, f.y + c / 2);
      g.lineBetween(f.x + c / 2, f.y - c / 2, f.x + c / 2, f.y + c / 2);
    }
    g.lineStyle(3, C.green, 0.35);
    for (const q of m.queueCells) {
      const f = this.P.floor(q.x, q.y);
      g.strokeRoundedRect(f.x - 36, f.y - 36, 72, 72, 14);
    }
  }

  private drawFloorIso(g: Phaser.GameObjects.Graphics): void {
    const m = this.shop.map;
    const P = this.P;
    // 後方矮牆（低遮擋）：下方或右方是店內的牆
    const open = (x: number, y: number) => m.walls[y]?.[x] === false;
    for (let y = 0; y < m.height; y++) {
      for (let x = 0; x < m.width; x++) if (!open(x, y) && (open(x, y + 1) || open(x + 1, y)) && !open(x - 1, y)) this.isoWall(g, { x, y }, 34);
    }
    for (let y = 1; y < m.height - 1; y++) {
      for (let x = 1; x < m.width - 1; x++) {
        if (m.walls[y]![x]) continue;
        const f = P.floor(x, y);
        g.fillStyle(this.floorColor(x, y), 1);
        g.fillPoints(this.diamond(f.x, f.y), true);
        g.lineStyle(1, C.grout, 0.7);
        g.strokePoints(this.diamond(f.x, f.y), true);
        g.fillStyle(C.grout, 1);
        for (let i = 0; i < 3; i++) {
          const u = (((x * 37 + y * 17 + i * 29) % 70) - 35) / 100;
          const v = (((x * 23 + y * 41 + i * 53) % 70) - 35) / 100;
          const p = P.floor(x + u, y + v);
          g.fillEllipse(p.x, p.y, 6, 3);
        }
      }
    }
    // 前方牆只畫平的邊，不擋視線
    const fl = (x: number, y: number) => P.floor(x, y);
    const bottom = m.height - 1.5;
    g.lineStyle(8, C.wall, 1);
    const edge = (x0: number, y0: number, x1: number, y1: number) => {
      const p0 = fl(x0, y0);
      const p1 = fl(x1, y1);
      g.lineBetween(p0.x, p0.y, p1.x, p1.y);
    };
    for (let y = 0; y < m.height; y++) {
      for (let x = 0; x < m.width; x++) {
        if (!open(x, y)) continue;
        if (!open(x + 1, y)) edge(x + 0.5, y - 0.5, x + 0.5, y + 0.5);
        if (!open(x, y + 1)) edge(x - 0.5, y + 0.5, x + 0.5, y + 0.5);
      }
    }
    for (const [d, color] of [[m.door, C.green], [m.exit, C.brick]] as const) {
      const d0 = fl(d.x - 0.42, bottom);
      const d1 = fl(d.x + 0.42, bottom);
      g.lineStyle(12, color, 1);
      g.lineBetween(d0.x, d0.y, d1.x, d1.y);
    }
    // 內外場出入口：地上畫兩道門框線
    for (const gate of this.zoneCells('GATE')) {
      g.lineStyle(6, C.woodDark, 0.85);
      for (const dx of [-0.46, 0.46]) {
        const p0 = fl(gate.x + dx, gate.y - 0.5);
        const p1 = fl(gate.x + dx, gate.y + 0.5);
        g.lineBetween(p0.x, p0.y, p1.x, p1.y);
      }
    }
    g.lineStyle(3, C.green, 0.4);
    for (const q of m.queueCells) {
      const f = fl(q.x, q.y);
      g.strokePoints(this.diamond(f.x, f.y, 0.7), true);
    }
  }

  private floorColor(x: number, y: number): number {
    const z = this.shop.map.zones[y]![x]!;
    return z === 'INNER' || z === 'GATE' || z === 'COUNTER' ? C.inner : z === 'APRON' ? C.apron : C.floor;
  }

  private zoneCells(zone: string): Cell[] {
    return this.shop.map.zones.flatMap((row, y) => row.flatMap((z, x) => (z === zone ? [{ x, y }] : [])));
  }

  /** 沒有設備的檯面：擋路、只能隔著遞東西。 */
  private counterCells(): Cell[] {
    const taken = Object.values(this.shop.map.stations).map((s) => s.cell);
    return this.zoneCells('COUNTER').filter((c) => !taken.some((t) => t.x === c.x && t.y === c.y));
  }

  private drawCounter(cell: Cell): void {
    const g = this.g;
    const f = this.P.floor(cell.x, cell.y);
    if (this.P.mode === 'top') {
      g.fillStyle(C.counter, 1);
      g.fillRect(f.x - 48, f.y - 36, 96, 72);
      g.lineStyle(3, C.ink, 0.35);
      g.strokeRect(f.x - 48, f.y - 36, 96, 72);
      return;
    }
    const base = this.diamond(f.x, f.y, 0.98);
    const top = base.map((p) => new Phaser.Math.Vector2(p.x, p.y - COUNTER_H));
    g.fillStyle(0xb18a63, 1);
    g.fillPoints([base[3]!, base[2]!, top[2]!, top[3]!], true);
    g.fillStyle(0x6e5136, 1);
    g.fillPoints([base[2]!, base[1]!, top[1]!, top[2]!], true);
    g.fillStyle(C.counter, 1);
    g.fillPoints(top, true);
    g.lineStyle(2, C.ink, 0.3);
    g.strokePoints(top, true);
  }

  private isoWall(g: Phaser.GameObjects.Graphics, cell: Cell, h: number): void {
    const f = this.P.floor(cell.x, cell.y);
    const base = this.diamond(f.x, f.y);
    const top = base.map((p) => new Phaser.Math.Vector2(p.x, p.y - h));
    g.fillStyle(C.wall, 1);
    g.fillPoints([base[3]!, base[2]!, top[2]!, top[3]!], true);
    g.fillStyle(0x7a6a5b, 1);
    g.fillPoints([base[2]!, base[1]!, top[1]!, top[2]!], true);
    g.fillStyle(C.wallTop, 1);
    g.fillPoints(top, true);
  }

  // ───────── 主迴圈 ─────────

  override update(time: number, delta: number): void {
    const dt = this.lastTime ? time - this.lastTime : delta;
    this.lastTime = time;
    this.applyView(this.hooks.getView());
    const sim = this.hooks.getSim();
    let n = 0;
    if (sim && sim.phase !== 'DONE') {
      n = this.hooks.clock.advance(dt);
      for (let i = 0; i < n && (sim.phase as string) !== 'DONE'; i++) sim.step();
    }
    this.followCamera(sim);
    this.render(sim);
    this.hooks.afterFrame(n);
  }

  private followCamera(_sim: DaySim | null): void {
    const cam = this.cameras.main;
    const P = this.P;
    if (this.view.w >= P.gameW && this.view.h >= P.gameH) return;
    let tx = this.focusX - this.view.w / 2;
    let ty = (P.gameH - this.view.h) / 2;
    tx = Math.max(0, Math.min(P.gameW - this.view.w, tx));
    ty = Math.max(0, Math.min(P.gameH - this.view.h, ty));
    this.camX += (tx - this.camX) * 0.12;
    this.camY += (ty - this.camY) * 0.12;
    cam.setScroll(this.camX, this.camY);
  }

  // ───────── 輸入 ─────────

  private moverPos(c: { cell: Cell; path: Cell[]; progress: number }): Pt {
    const next = c.path[0];
    if (!next || c.progress === 0) return { x: c.cell.x, y: c.cell.y };
    return { x: c.cell.x + (next.x - c.cell.x) * c.progress, y: c.cell.y + (next.y - c.cell.y) * c.progress };
  }

  private body(pos: Pt): Pt {
    const f = this.P.floor(pos.x, pos.y);
    return { x: f.x, y: f.y - this.P.figureLift };
  }

  /** 站點的畫布中心（測試用）。 */
  stationCenter(id: StationId): Pt {
    const h = this.geoms[id]!.hit;
    return { x: h.cx, y: h.cy };
  }

  /** 把一次點擊轉成指令（測試也直接呼叫）。 */
  resolveTap(sim: DaySim, sx: number, sy: number): Command | null {
    const P = this.P;
    // 角色點擊半徑：手機上至少約 44 CSS px 直徑（GDD 12.1）
    const r = P.mode === 'top' ? P.tileW * 0.55 : P.tileW * 0.56;
    // 1. 排隊客 → 收銀；等餐客 → 出餐台
    for (const c of sim.customers) {
      if (c.state !== 'QUEUED' && c.state !== 'WAIT_PICKUP') continue;
      const b = this.body(this.moverPos(c));
      if (Math.hypot(b.x - sx, b.y - sy) < r) return { type: 'INTERACT', target: c.state === 'QUEUED' ? 'CASHIER' : 'SERVE' };
    }
    // 2. 站點（點擊範圍比畫出來的大一圈，取最近）
    let best: StationGeom | null = null;
    let bestD = Infinity;
    for (const gm of Object.values(this.geoms)) {
      const h = gm.hit;
      if (sx < h.x0 || sx > h.x1 || sy < h.y0 || sy > h.y1) continue;
      const d = Math.hypot((sx - h.cx) / (h.x1 - h.x0), (sy - h.cy) / (h.y1 - h.y0));
      if (d < bestD) {
        bestD = d;
        best = gm;
      }
    }
    const cf = P.toCell(sx, sy);
    const cell = { x: Math.round(cf.x), y: Math.round(cf.y) };
    const onFloorCenter = cellOpen(this.shop.map, cell, true) && Math.hypot(cell.x - cf.x, cell.y - cf.y) < 0.3;
    if (best && !(onFloorCenter && bestD > 0.32)) return { type: 'INTERACT', target: best.id };
    if (sim.playerPassable(cell) || (cell.x === sim.player.cell.x && cell.y === sim.player.cell.y)) return { type: 'MOVE', cell };
    return null;
  }

  private onPointer(p: Phaser.Input.Pointer): void {
    const sim = this.hooks.getSim();
    if (!sim || sim.phase === 'DONE' || this.hooks.clock.isPaused) return;
    this.ripples.push({ x: p.worldX, y: p.worldY, t: this.time.now });
    const cmd = this.resolveTap(sim, p.worldX, p.worldY);
    if (cmd) {
      this.tapFx =
        cmd.type === 'INTERACT' ? { station: cmd.target, t: this.time.now } : cmd.type === 'MOVE' ? { cell: cmd.cell, t: this.time.now } : null;
      this.hooks.onCommand(cmd);
    }
  }

  // ───────── 繪製工具 ─────────

  private text(x: number, y: number, str: string, size: number, color = INK, bold = true): Phaser.GameObjects.Text {
    let t = this.texts[this.textCursor];
    if (!t) {
      t = this.add.text(0, 0, '', { fontFamily: '-apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif' });
      t.setOrigin(0.5, 0.5);
      t.setDepth(10);
      this.texts.push(t);
    }
    this.textCursor++;
    // 只在內容或樣式改變時重畫文字貼圖（每幀重設字型很耗效能）
    const fsz = Math.round(this.fs(this.P.mode === 'iso' ? Math.max(size, ISO_MIN_FONT) : size) * this.zoomText);
    const key = `${fsz}|${color}|${bold ? 1 : 0}`;
    const d = t as Phaser.GameObjects.Text & { _k?: string };
    if (d._k !== key) {
      t.setStyle({ fontSize: `${fsz}px`, color, fontStyle: bold ? 'bold' : 'normal' });
      d._k = key;
    }
    if (t.text !== str) t.setText(str);
    if (!t.visible) t.setVisible(true);
    if (t.alpha !== 1) t.setAlpha(1);
    if (t.depth !== 10) t.setDepth(10);
    t.setPosition(x, y);
    return t;
  }

  private hideUnusedTexts(): void {
    for (let i = this.textCursor; i < this.texts.length; i++) if (this.texts[i]!.visible) this.texts[i]!.setVisible(false);
  }

  private ring(x: number, y: number, r: number, frac: number, color: number, width = 8): void {
    const g = this.g;
    g.lineStyle(width, 0x000000, 0.18);
    g.strokeCircle(x, y, r);
    g.lineStyle(width, color, 1);
    g.beginPath();
    g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0, Math.min(1, frac)), false);
    g.strokePath();
  }

  private badge(x: number, y: number, str: string, fill: number, textColor = CREAM): void {
    const k = this.P.k;
    const w = (18 + str.length * 25 * this.zoomText) * k;
    const h = 36 * k * this.zoomText;
    this.top.fillStyle(fill, 1);
    this.top.fillRoundedRect(x - w / 2, y - h / 2, w, h, 10);
    this.text(x, y, str, 24, textColor).setDepth(21);
  }

  private tag(x: number, y: number, str: string, fill: number, textColor: string, size = 22, alpha = 1): void {
    const k = this.P.k;
    const w = (16 + str.length * (size - 1) * this.zoomText) * k;
    const h = (size * this.zoomText + 10) * k;
    this.top.fillStyle(fill, alpha);
    this.top.fillRoundedRect(x - w / 2, y - h / 2, w, h, 8);
    this.top.lineStyle(2, C.ink, 0.8 * alpha);
    this.top.strokeRoundedRect(x - w / 2, y - h / 2, w, h, 8);
    this.text(x, y, str, size, textColor).setDepth(21);
  }

  // ───────── 繪製 ─────────

  private render(sim: DaySim | null): void {
    const g = this.g;
    g.clear();
    this.top.clear();
    this.textCursor = 0;
    const content = this.shop;
    const now = this.time.now;
    const pulse = 0.5 + 0.5 * Math.sin(now / 180);
    const P = this.P;

    this.drawZoneNames();
    // 店長要走的路線（含排隊中的待辦），畫在地上
    if (sim) this.drawRoute(sim);

    // 依前後順序畫站點與角色（斜俯視時近的蓋住遠的，依腳底深度排序）
    const draws: { d: number; f: () => void }[] = [];
    for (const [id, s] of Object.entries(content.map.stations) as [StationId, { cell: Cell }][]) {
      draws.push({ d: P.depth(s.cell.x, s.cell.y), f: () => this.drawStation(sim, id, pulse) });
    }
    for (const c of this.counterCells()) draws.push({ d: P.depth(c.x, c.y), f: () => this.drawCounter(c) });
    if (sim) {
      // 一格只會有一個人，不用再錯開
      for (const c of sim.customers) {
        const pos = this.moverPos(c);
        draws.push({ d: P.depth(pos.x, pos.y) + 0.01, f: () => this.drawCustomer(sim, c, pos) });
      }
      for (const a of [...sim.clerks, sim.player]) {
        const pos = this.moverPos(a);
        draws.push({ d: P.depth(pos.x, pos.y) + 0.02, f: () => this.drawActor(sim, a, pos) });
      }
    }
    draws.sort((a, b) => a.d - b.d);
    for (const d of draws) d.f();
    if (P.mode === 'iso') {
      for (const c of this.zoneCells('GATE')) {
        const f = P.floor(c.x, c.y);
        this.tag(f.x - 26, f.y - 58, '出入口', C.woodDark, CREAM, 20);
      }
      if (sim) this.drawServeCups(sim);
    }
    if (sim) for (const e of sim.echoes) this.bubble(this.body(e.cell), e.text, e.happy);

    if (!sim) return this.hideUnusedTexts();

    // 教學高亮
    const hl = this.hooks.highlight();
    if (hl) {
      const gm = this.geoms[hl]!;
      g.lineStyle(7, C.warnRing, 0.45 + 0.55 * pulse);
      if (P.mode === 'iso') {
        g.strokePoints(this.diamond(gm.foot.x, gm.foot.y, 1.12), true);
        g.strokePoints(this.diamond(gm.foot.x, gm.foot.y - gm.lift, 1.12), true);
      } else {
        g.strokeRoundedRect(gm.foot.x - 52, gm.foot.y - 52, 104, 102, 18);
      }
    }
    // 待辦編號
    sim.player.tasks.forEach((t, i) => {
      const gm = this.geoms[t.target]!;
      const x = gm.foot.x + (P.mode === 'iso' ? P.tileW * (t.target === 'CASHIER' ? -0.38 : 0.38) : 38);
      const y = P.mode === 'iso' ? gm.labelY - 4 : gm.foot.y - 40;
      g.fillStyle(C.ink, 1);
      g.fillCircle(x, y, 17 * P.k);
      this.text(x, y, String(i + 1), 24, CREAM);
    });
    // 點擊回饋：被點的站點亮框
    this.drawTapFx();
    this.ripples = this.ripples.filter((r) => now - r.t < 350);
    for (const r of this.ripples) {
      const kk = (now - r.t) / 350;
      g.lineStyle(4, C.ink, 0.5 * (1 - kk));
      g.strokeCircle(r.x, r.y, (14 + 30 * kk) * P.k);
    }
    this.hideUnusedTexts();
  }

  /** 斜俯視：出餐台上的杯子浮在檯面上方，最後畫，客人站在前面也看得到。 */
  private drawServeCups(sim: DaySim): void {
    const g = this.g;
    const k = this.P.k;
    const gm = this.geoms.SERVE!;
    const cups = sim.cups.filter((c) => c !== null);
    if (cups.length === 0) return;
    const gap = 34 * k;
    const w = gap * cups.length + 10;
    const cy = gm.foot.y - gm.lift - 46;
    const left = gm.foot.x + 6 - w;
    g.fillStyle(C.cream, 0.92);
    g.fillRoundedRect(left, cy - 25, w, 50, 14);
    g.lineStyle(2, C.ink, 0.6);
    g.strokeRoundedRect(left, cy - 25, w, 50, 14);
    cups.forEach((cup, i) => {
      const cx = left + 5 + gap * (i + 0.5);
      g.fillStyle(cup.ready ? C.ok : C.floor, 1);
      g.fillCircle(cx, cy, 15 * k);
      this.text(cx, cy, cup.product === 'DR01' ? '美' : '拿', 18, cup.ready ? CREAM : INK);
    });
  }

  /** 地上的區域名稱，一眼看出內場、外場和出入口。 */
  private drawZoneNames(): void {
    const at = (x: number, y: number, str: string, size: number) => {
      const f = this.P.floor(x, y);
      this.text(f.x, f.y, str, size, INK).setAlpha(0.62).setDepth(-1);
    };
    const m = this.shop.map;
    at(7, 2, '內場', 34);
    if (m.width > 10) at(2.7, 9.5, '外場', 34);
    else at(6, 8.5, '外場', 34);
    if (this.P.mode === 'top') for (const gate of this.zoneCells('GATE')) at(gate.x, gate.y, '出入', 24);
    at(m.door.x, m.door.y, '進', 22);
    at(m.exit.x, m.exit.y, '出', 22);
  }

  /** 目前路徑 + 後面待辦要走的路，串成一條線。 */
  routeCells(sim: DaySim): Cell[] {
    const p = sim.player;
    const m = this.shop.map;
    const cells: Cell[] = [{ ...p.cell }, ...p.path];
    let from = cells[cells.length - 1]!;
    const tasks = p.path.length > 0 && p.tasks.length > 0 ? p.tasks.slice(1) : p.tasks;
    for (const t of tasks) {
      const access = m.stations[t.target].access;
      if (access.some((a) => a.x === from.x && a.y === from.y)) continue;
      const path = findPath(from, access, (c) => sim.playerPassable(c) || (c.x === from.x && c.y === from.y), m.width, m.height);
      if (!path || path.length === 0) continue;
      cells.push(...path);
      from = path[path.length - 1]!;
    }
    return cells;
  }

  private drawRoute(sim: DaySim): void {
    const cells = this.routeCells(sim);
    if (cells.length < 2) return;
    const g = this.g;
    const P = this.P;
    const pts = cells.map((c) => P.floor(c.x, c.y));
    g.lineStyle(8 * P.k, C.ink, 0.22);
    g.beginPath();
    g.moveTo(pts[0]!.x, pts[0]!.y);
    for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
    g.strokePath();
    g.fillStyle(C.ink, 0.45);
    for (const p of pts.slice(1)) {
      if (P.mode === 'iso') g.fillEllipse(p.x, p.y, 18, 9);
      else g.fillCircle(p.x, p.y, 7);
    }
    const end = pts[pts.length - 1]!;
    g.lineStyle(4, C.ink, 0.7);
    if (P.mode === 'iso') g.strokePoints(this.diamond(end.x, end.y, 0.55), true);
    else g.strokeCircle(end.x, end.y, 16);
  }

  private drawTapFx(): void {
    const fx = this.tapFx;
    if (!fx) return;
    const age = this.time.now - fx.t;
    if (age > 700) {
      this.tapFx = null;
      return;
    }
    const a = 1 - age / 700;
    const g = this.g;
    const P = this.P;
    g.lineStyle(6, C.ink, 0.85 * a);
    if (fx.station) {
      const gm = this.geoms[fx.station]!;
      if (P.mode === 'iso') {
        g.strokePoints(this.diamond(gm.foot.x, gm.foot.y, 1.05), true);
        g.strokePoints(this.diamond(gm.foot.x, gm.foot.y - gm.lift, 1.05), true);
      } else {
        g.strokeRoundedRect(gm.foot.x - 50, gm.foot.y - 50, 100, 98, 16);
      }
    } else if (fx.cell) {
      const f = P.floor(fx.cell.x, fx.cell.y);
      if (P.mode === 'iso') g.strokePoints(this.diamond(f.x, f.y, 0.9), true);
      else g.strokeRect(f.x - 44, f.y - 44, 88, 88);
    }
  }

  private drawStation(sim: DaySim | null, id: StationId, pulse: number): void {
    const g = this.g;
    const P = this.P;
    const gm = this.geoms[id]!;
    const spec = this.shop.stations[id];
    const fill = STATION_FILL[id];
    const { foot } = gm;
    if (P.mode === 'top') {
      g.fillStyle(0x000000, 0.12);
      g.fillRoundedRect(foot.x - 40, foot.y - 36, 88, 86, 14); // 左上光源 → 影子往右下
      g.fillStyle(fill, 1);
      g.fillRoundedRect(foot.x - 44, foot.y - 44, 88, 86, 14);
      g.lineStyle(3, C.ink, 0.55);
      g.strokeRoundedRect(foot.x - 44, foot.y - 44, 88, 86, 14);
    } else {
      const base = this.diamond(foot.x, foot.y, 0.86);
      const top = base.map((p) => new Phaser.Math.Vector2(p.x, p.y - gm.lift));
      g.fillStyle(0x000000, 0.14);
      g.fillPoints(this.diamond(foot.x + 12, foot.y + 6, 0.9), true);
      const col = Phaser.Display.Color.IntegerToColor(fill);
      const lighter = Phaser.Display.Color.GetColor(Math.min(255, col.red + 26), Math.min(255, col.green + 26), Math.min(255, col.blue + 26));
      const darker = Phaser.Display.Color.GetColor(Math.round(col.red * 0.72), Math.round(col.green * 0.72), Math.round(col.blue * 0.72));
      g.fillStyle(lighter, 1); // 左面受光
      g.fillPoints([base[3]!, base[2]!, top[2]!, top[3]!], true);
      g.fillStyle(darker, 1); // 右面背光
      g.fillPoints([base[2]!, base[1]!, top[1]!, top[2]!], true);
      g.fillStyle(fill, 1);
      g.fillPoints(top, true);
      g.lineStyle(2, C.ink, 0.5);
      g.strokePoints(top, true);
      g.lineBetween(base[3]!.x, base[3]!.y, top[3]!.x, top[3]!.y);
      g.lineBetween(base[2]!.x, base[2]!.y, top[2]!.x, top[2]!.y);
      g.lineBetween(base[1]!.x, base[1]!.y, top[1]!.x, top[1]!.y);
      g.lineBetween(base[3]!.x, base[3]!.y, base[2]!.x, base[2]!.y);
      g.lineBetween(base[2]!.x, base[2]!.y, base[1]!.x, base[1]!.y);
    }
    const label = spec.kind === 'SHELF' ? (spec.product === 'RET01' ? '牛奶架' : '餅乾架') : spec.kind === 'TABLE' ? '桌' : spec.name;
    // 斜俯視設備排得近，名稱用兩個字才不會疊到隔壁
    const short: Partial<Record<StationId, string>> = { SHELF_A: '牛奶', SHELF_B: '餅乾', ESPRESSO: '義式', ESPRESSO_2: '義式2' };
    if (P.mode === 'iso') this.text(foot.x + (id === 'SERVE' ? 16 : 0), gm.labelY, short[id] ?? label, 22, CREAM); // 出餐往右讓開取餐客人的單號
    else this.text(foot.x, gm.labelY, this.shop.stations.ESPRESSO_2 && spec.kind === 'ESPRESSO' ? short[id]! : label, 32, CREAM);
    if (sim) this.drawStationState(sim, id, foot.x, gm.stateY, gm.floatY, pulse);
  }

  /** 站點狀態，以 (x, y) 為中心。 */
  private drawStationState(sim: DaySim, id: StationId, x: number, y: number, fy: number, pulse: number): void {
    const content = this.shop;
    const spec = content.stations[id];
    const k = this.P.k;
    const iso = this.P.mode === 'iso';
    switch (spec.kind) {
      case 'GRINDER':
      case 'ESPRESSO':
      case 'MILK': {
        const st = sim.stations[id];
        if (st.phase === 'PROCESSING') {
          const frac = (sim.tick - st.startTick) / Math.max(1, st.readyTick - st.startTick);
          if (iso) {
            this.g.fillStyle(C.ink, 0.85);
            this.g.fillCircle(x, fy, 24 * k);
          }
          this.ring(x, fy, 22 * k, frac, C.warnRing);
          this.text(x, fy, `${Math.max(0, Math.ceil((st.readyTick - sim.tick) / 20))}`, 26, CREAM);
        } else if (st.phase === 'READY') {
          const late = sim.tick - st.readyTick;
          const good = late <= secToTicks(spec.goodWindowSec ?? 0);
          const wasteAt = spec.wasteAfterSec != null ? secToTicks(spec.wasteAfterSec) : null;
          if (wasteAt && !iso) this.ring(x, fy, 26 * k, 1 - late / wasteAt, good ? C.ok : C.bad);
          if (late < READY_FLASH_TICKS) {
            // 完成瞬間閃一下：白光放大淡出（0.6 秒），讓玩家眼角就看得到
            const p = late / READY_FLASH_TICKS;
            this.g.fillStyle(0xffffff, 0.6 * (1 - p));
            this.g.fillCircle(x, fy, (26 + 46 * p) * k);
            this.g.lineStyle(7, C.ok, 1 - p);
            this.g.strokeCircle(x, fy, (30 + 56 * p) * k);
          }
          this.badge(x, fy, good ? '好了' : wasteAt ? '快壞了' : '好了', good ? C.ok : C.bad);
          this.g.lineStyle(5, good ? C.ok : C.bad, 0.5 + 0.5 * pulse);
          const gm = this.geoms[id]!;
          if (iso) this.g.strokePoints(this.diamond(gm.foot.x, gm.foot.y - gm.lift, 0.95), true);
          else this.g.strokeRoundedRect(gm.foot.x - 46, gm.foot.y - 46, 92, 90, 15);
        } else if (st.phase === 'WASTE') {
          this.badge(x, fy, '報廢', C.bad);
        } else {
          const stock = id === 'MILK' ? sim.stock('FRESH_MILK') : id === 'GRINDER' ? sim.stock('BEAN') : null;
          // 斜俯視往左一點，不碰到隔壁設備的名稱
          if (stock !== null) this.text(iso ? x - 16 : x, y, id === 'MILK' ? `奶${stock}` : `豆${stock}`, iso ? 20 : 26, stock <= 2 ? '#ffd2c8' : CREAM, false);
        }
        return;
      }
      case 'SERVE': {
        if (iso) return; // 杯子最後才畫，見 drawServeCups
        const gap = (sim.cups.length > 3 ? 22 : 28) * k;
        sim.cups.forEach((cup, i) => {
          const cx = x + (i - (sim.cups.length - 1) / 2) * gap;
          if (!cup) {
            this.g.lineStyle(2, C.cream, 0.6);
            this.g.strokeCircle(cx, y, 11 * k);
            return;
          }
          const order = sim.orders.find((o) => o.id === cup.orderId);
          this.g.fillStyle(cup.ready ? C.ok : C.cream, 1);
          this.g.fillCircle(cx, y, 12 * k);
          this.text(cx, y, cup.product === 'DR01' ? '美' : '拿', 16, cup.ready ? CREAM : INK);
          if (order) this.text(cx, y + 24 * k, `#${order.seq}`, 16, CREAM, false);
        });
        return;
      }
      case 'HOLD': {
        // 每格一樣東西；外圈是保鮮倒數，變紅代表已經扣分、快報廢
        const many = sim.hold.length > 3;
        const gap = (iso ? 33 : many ? 22 : 29) * k;
        const rad = (iso ? 15 : many ? 10 : 13) * k;
        const half = ((sim.hold.length - 1) / 2) * gap;
        const yy = iso ? y - 63 : y;
        if (iso) x += 50; // 往右浮在旁邊，不蓋到奶泡機的提示
        if (iso && sim.hold.some((h) => h)) {
          this.g.fillStyle(C.cream, 0.92);
          this.g.fillRoundedRect(x - half - rad - 9, yy - rad - 9, (half + rad + 9) * 2, (rad + 9) * 2, 14);
          this.g.lineStyle(2, C.ink, 0.6);
          this.g.strokeRoundedRect(x - half - rad - 9, yy - rad - 9, (half + rad + 9) * 2, (rad + 9) * 2, 14);
        } else if (iso) {
          this.text(x - 50, y, '空', 20, CREAM, false);
          return;
        }
        sim.hold.forEach((_, i) => {
          const cx = x - half + i * gap;
          const it = sim.holdItem(i);
          if (!it) {
            this.g.lineStyle(2, iso ? C.ink : C.cream, 0.5);
            this.g.strokeCircle(cx, yy, rad);
            return;
          }
          const look = HOLD_LOOK[it.kind]!;
          this.g.fillStyle(look.fill, 1);
          this.g.fillCircle(cx, yy, rad);
          this.ring(cx, yy, rad + 2, sim.holdFreshness(i), it.stale ? C.bad : C.ok, 5);
          this.text(cx, yy, look.mark, iso ? 18 : 17, look.text);
        });
        return;
      }
      case 'SHELF': {
        const r = spec.product!;
        const cap = spec.capacity ?? 3;
        const n = sim.shelf[r];
        this.text(x, y, `${n}/${cap}`, iso ? 20 : 30, n === 0 ? '#ffd2c8' : CREAM);
        return;
      }
      case 'STORAGE':
        if (iso) this.tag(x, fy, `奶${sim.storageAvailable('RET01')} 餅${sim.storageAvailable('RET02')}`, C.woodDark, CREAM, 20);
        else this.text(x, y, `奶${sim.storageAvailable('RET01')} 餅${sim.storageAvailable('RET02')}`, 24, CREAM, false);
        return;
      case 'TABLE': {
        const t = id as TableId;
        if (sim.tableDirty[t]) this.badge(x, fy, '髒杯', 0x5a5a5a);
        return;
      }
      case 'WASH': {
        this.text(x, y - (iso ? 0 : 8), `${iso ? '杯' : '乾淨'}${sim.cleanCups}`, iso ? 20 : 24, CREAM, false);
        if (sim.sink > 0) {
          const frac = 1 - (sim.sinkReadyTick - sim.tick) / secToTicks(content.stations.WASH.durationSec ?? 2);
          const ry = iso ? fy : y + 24 * k;
          this.ring(x, ry, 12 * k, frac, iso ? C.ink : C.cream, 5);
          this.text(x + 30 * k, ry, `${sim.sink}`, 20, iso ? INK : CREAM);
        }
        return;
      }
      case 'CASHIER':
        // 斜俯視時放在店外右下角的空白處，不蓋住人和標籤
        if (sim.queue.length > 0) this.badge(iso ? x + (this.shop.map.width > 10 ? 104 : 62) : x, iso ? y + (this.shop.map.width > 10 ? 30 : 108) : fy, `排 ${sim.queue.length}`, C.ink);
        return;
    }
  }

  /**
   * GDD 13.1 低遮擋：角色擋到後面的設備時半透明，讓設備狀態保持可見。
   */
  private occludes(pos: Pt): boolean {
    if (this.P.mode !== 'iso') return false;
    const P = this.P;
    const b = this.body(pos);
    const foot = P.floor(pos.x, pos.y);
    const s = 30 * P.k;
    const myDepth = P.depth(pos.x, pos.y);
    for (const [id, st] of Object.entries(this.shop.map.stations) as [StationId, { cell: Cell }][]) {
      if (P.depth(st.cell.x, st.cell.y) >= myDepth) continue;
      const gm = this.geoms[id]!;
      const x0 = gm.foot.x - P.tileW * 0.43;
      const x1 = gm.foot.x + P.tileW * 0.43;
      const y0 = gm.foot.y - gm.lift - P.tileH * 0.6;
      const y1 = gm.foot.y + P.tileH * 0.2;
      if (b.x + s > x0 && b.x - s < x1 && foot.y > y0 && b.y - s < y1) return true;
    }
    return false;
  }

  private shadow(foot: Pt, w: number, h: number): void {
    this.g.fillStyle(0x000000, 0.18);
    this.g.fillEllipse(foot.x + 6, foot.y + 4, w, h);
  }

  /** 斜俯視取餐區四個人排成菱形，標籤朝外放，才不會互相蓋住。 */
  private tagOffset(c: Customer): Pt {
    const k = this.P.k;
    const cells = this.shop.map.pickupCells;
    // 斜俯視排隊的人放在右下方，不蓋到收銀的名稱、工作編號和前一個人
    if (this.P.mode === 'iso' && c.state === 'QUEUED') return { x: 56, y: 34 };
    if (this.P.mode !== 'iso' || c.state !== 'WAIT_PICKUP') return { x: 0, y: -(this.P.mode === 'iso' ? 60 : 52 * k) };
    const pts = cells.map((q) => this.P.floor(q.x, q.y));
    const mid = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
    const f = this.P.floor(c.cell.x, c.cell.y);
    if (cells.length > 4) {
      // 擴店後等餐位分前後兩排：後排標籤往上，前排往下，中間走道留給人走
      const back = c.cell.y === Math.min(...cells.map((q) => q.y));
      return { x: 0, y: back ? -60 : 64 };
    }
    if (f.x < mid.x - 10) return { x: -88, y: 0 };
    if (f.x > mid.x + 10) return { x: 88, y: 0 };
    return { x: 0, y: f.y < mid.y ? -60 : 64 };
  }

  private bubble(b: Pt, str: string, happy: boolean | null): void {
    const k = this.P.k;
    const w = (18 + str.length * 23) * k;
    this.top.fillStyle(happy === false ? C.bad : C.ink, 0.92);
    this.top.fillRoundedRect(b.x - w / 2, b.y - 106 * k, w, 34 * k, 10);
    this.text(b.x, b.y - 89 * k, str, 22, CREAM).setDepth(21);
  }

  private drawCustomer(sim: DaySim, c: Customer, pos: Pt): void {
    const g = this.g;
    const P = this.P;
    const k = P.k;
    const foot = P.floor(pos.x, pos.y);
    const b = this.body(pos);
    const color = SEG_COLOR[c.segment] ?? 0x777777;
    const leaving = c.state === 'LEAVING';
    const alpha = leaving ? 0.5 : this.occludes(pos) ? 0.45 : 1;
    this.shadow(P.mode === 'iso' ? foot : { x: foot.x, y: foot.y + 26 }, 52 * k, 16 * k);
    if (P.mode === 'iso') {
      g.lineStyle(4, C.ink, 0.5 * alpha);
      g.lineBetween(b.x - 7, b.y + 20, foot.x - 7, foot.y);
      g.lineBetween(b.x + 7, b.y + 20, foot.x + 7, foot.y);
    }
    g.fillStyle(color, alpha);
    // 斜俯視相鄰兩格只差約 70 像素，身體和耐心圈要小於這個寬度，站在一起才不會看起來疊到
    const s = P.mode === 'iso' ? 25 : 26;
    if (c.segment === 'OFFICE') g.fillRoundedRect(b.x - s, b.y - s, s * 2, s * 2, 10);
    else if (c.segment === 'STUDENT') g.fillTriangle(b.x, b.y - s * 1.15, b.x - s * 1.1, b.y + s * 0.92, b.x + s * 1.1, b.y + s * 0.92);
    else g.fillCircle(b.x, b.y, s * 1.04);
    const seg = this.shop.segments.find((x) => x.id === c.segment);
    this.text(b.x, b.y + 2, seg?.badge ?? '?', 28, CREAM);

    const waiting = c.state === 'QUEUED' || c.state === 'TO_PICKUP' || c.state === 'WAIT_PICKUP';
    if (waiting && c.patienceMax > 0) {
      // 教學客人不會不耐煩（灰圈）
      const counting = !c.tutorial && sim.patienceRunning;
      const ratio = counting ? c.patienceLeft / c.patienceMax : 1;
      this.ring(b.x, b.y, P.mode === 'iso' ? 34 : 36, ratio, !counting ? 0x9b9b9b : ratio > 0.35 ? C.ok : ratio > 0.15 ? C.warnRing : C.bad, 6);
    }
    if (c.state === 'SEATED') this.text(b.x, b.y - 44 * k, '喝咖啡', 22, INK, false);
    // 斜俯視走去取餐區的路上先不掛單號，走到定位再顯示，才不會跟別人的疊在一起（單號在上方訂單列一直看得到）
    const walkingToPickup = P.mode === 'iso' && c.state === 'TO_PICKUP';
    if (!leaving && !walkingToPickup && c.state !== 'SEATED' && c.state !== 'TO_SEAT') {
      const order = c.orderId ? sim.orders.find((o) => o.id === c.orderId) : null;
      const r = this.shop.recipes[c.product];
      const at = this.tagOffset(c);
      this.tag(b.x + at.x, b.y + at.y, order ? `#${order.seq}${r.short}` : r.short, C.cream, INK, 22, alpha < 1 ? 0.85 : 1);
    }
    if (c.bubble) this.bubble(b, c.bubble, c.happy);
  }

  private drawActor(sim: DaySim, p: Actor, pos: Pt): void {
    const isPlayer = p === sim.player;
    const g = this.g;
    const P = this.P;
    const k = P.k;
    const foot = P.floor(pos.x, pos.y);
    const b = this.body(pos);
    this.shadow(P.mode === 'iso' ? foot : { x: foot.x, y: foot.y + 28 }, 60 * k, 18 * k);
    if (P.mode === 'iso') {
      g.lineStyle(5, C.ink, 0.6);
      g.lineBetween(b.x - 9, b.y + 28, foot.x - 9, foot.y);
      g.lineBetween(b.x + 9, b.y + 28, foot.x + 9, foot.y);
    }
    const r = P.mode === 'iso' ? 33 : 32;
    const alpha = this.occludes(pos) ? 0.6 : 1;
    g.fillStyle(isPlayer ? C.ink : C.clerk, alpha);
    g.fillCircle(b.x, b.y, r);
    // 面向：斜俯視時把格方向換成畫面方向
    const fdir = P.mode === 'iso' ? { x: p.facing.x - p.facing.y, y: (p.facing.x + p.facing.y) / 2 } : p.facing;
    const flen = Math.hypot(fdir.x, fdir.y) || 1;
    g.fillStyle(C.cream, 1);
    g.fillCircle(b.x + (fdir.x / flen) * 18 * k, b.y + (fdir.y / flen) * 18 * k, 7 * k);
    g.fillStyle(isPlayer ? C.brick : C.cream, 1);
    g.fillRect(b.x - 20 * k, b.y + 8 * k, 40 * k, 12 * k); // 圍裙
    this.text(b.x, b.y - 6 * k, isPlayer ? '店長' : CLERK_MARK[(p as Clerk).job], 24, CREAM);
    if (p.action) {
      const frac = (sim.tick - p.action.startTick) / Math.max(1, p.action.endTick - p.action.startTick);
      g.lineStyle(7, C.warnRing, 1);
      g.beginPath();
      g.arc(b.x, b.y, r + 8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, frac));
      g.strokePath();
    } else if (p.waiting && isPlayer) {
      this.text(b.x, b.y + 52 * k, '等待中…', 24, INK);
    }
    const held = sim.heldBy(p);
    if (held) {
      const label = held.kind === 'GOODS' ? `${held.product === 'RET01' ? '牛奶' : '餅乾'}×${held.qty}` : ITEM_LABEL[held.kind]!;
      const fill = held.kind === 'DIRTY_CUP' ? 0x5a5a5a : held.kind === 'MILK' ? 0xf4efe6 : held.kind === 'LATTE' ? 0xd9b48a : held.kind === 'GOODS' ? C.woodDark : 0x5b3f27;
      this.tag(b.x, b.y - 64 * k, label, fill, held.kind === 'MILK' || held.kind === 'LATTE' ? INK : CREAM, 26);
    }
  }
}

export function createGame(parent: HTMLElement, hooks: WorldHooks): Phaser.Game {
  const P = makeProjection(hooks.getView(), hooks.getContent().map);
  const game = new Phaser.Game({
    type: (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ ?? Phaser.AUTO,
    parent,
    width: P.gameW,
    height: P.gameH,
    backgroundColor: '#f5e8d6',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    input: { activePointers: 2 },
    render: { antialias: true, roundPixels: false },
    banner: false,
    audio: { noAudio: true },
    scene: [],
  });
  game.scene.add('world', WorldScene, true, { hooks });
  return game;
}
