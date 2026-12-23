import Phaser from 'phaser';
import type { GameClock } from '../core/game_clock';
import { secToTicks } from '../core/game_clock';
import type { Command, Customer, DaySim } from '../core/simulation';
import type { Content } from '../domain/content';
import type { Cell, StationId } from '../domain/types';

/** 邏輯格 → 畫面：格網座標固定，renderer 只負責換算（之後要改斜俯視只動這裡）。 */
export const CELL = 96;
const VIEW = { x0: 0.7, y0: 0.7, w: 8.6, h: 10.6 };
export const GAME_W = Math.round(VIEW.w * CELL);
export const GAME_H = Math.round(VIEW.h * CELL);

const C = {
  bg: 0xf5e8d6,
  work: 0xe6dccb,
  floor: 0xddd5c7,
  grout: 0xcfc4b3,
  wall: 0x8c7a68,
  wood: 0xb18a63,
  woodDark: 0x8e6b49,
  green: 0x547c67,
  brick: 0xa95f51,
  ink: 0x342c26,
  ok: 0x39745c,
  warn: 0xc08531,
  bad: 0xa8443a,
  card: 0xfffaf2,
  steel: 0x9aa3a0,
};

const SEG_COLOR: Record<string, number> = { OFFICE: 0x5b6f8a, STUDENT: 0x6f8f55, ELDER: 0x9a7254 };
const STATION_FILL: Partial<Record<StationId, number>> = {
  GRINDER: 0x7f8c8a,
  ESPRESSO: 0x6c7775,
  MILK: 0x8f9a98,
  WASH: 0x7d9aa6,
  SERVE: C.wood,
  CASHIER: C.green,
  STORAGE: C.woodDark,
  SHELF_A: C.wood,
  SHELF_B: C.wood,
  TABLE_1: 0xc49a6c,
  TABLE_2: 0xc49a6c,
};
const ITEM_LABEL: Record<string, string> = {
  GROUNDS: '咖啡粉',
  ESPRESSO: '濃縮',
  MILK: '奶泡',
  DIRTY_CUP: '髒杯',
  GOODS: '貨',
};

export interface WorldHooks {
  content: Content;
  clock: GameClock;
  getSim(): DaySim | null;
  highlight(): StationId | null;
  onCommand(cmd: Command): void;
  afterFrame(ticksRun: number): void;
}

const px = (x: number) => (x + 0.5 - VIEW.x0) * CELL;
const py = (y: number) => (y + 0.5 - VIEW.y0) * CELL;

export class WorldScene extends Phaser.Scene {
  private hooks!: WorldHooks;
  private g!: Phaser.GameObjects.Graphics;
  private fx!: Phaser.GameObjects.Graphics;
  private texts: Phaser.GameObjects.Text[] = [];
  private textCursor = 0;
  private ripples: { x: number; y: number; t: number }[] = [];
  private lastTime = 0;

  constructor() {
    super('world');
  }

  init(data: { hooks: WorldHooks }): void {
    this.hooks = data.hooks;
  }

  create(): void {
    this.cameras.main.setBackgroundColor(C.bg);
    const stat = this.add.graphics();
    this.drawStatic(stat);
    this.g = this.add.graphics();
    this.fx = this.add.graphics();
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => this.onPointer(p));
  }

  private drawStatic(g: Phaser.GameObjects.Graphics): void {
    const m = this.hooks.content.map;
    for (let y = 0; y < m.height; y++) {
      for (let x = 0; x < m.width; x++) {
        const left = px(x) - CELL / 2;
        const top = py(y) - CELL / 2;
        if (m.walls[y]![x]) {
          g.fillStyle(C.wall, 1);
          g.fillRect(left, top, CELL, CELL);
          continue;
        }
        g.fillStyle(y <= 3 ? C.work : C.floor, 1);
        g.fillRect(left, top, CELL, CELL);
        // 磨石子細點
        g.fillStyle(C.grout, 1);
        for (let i = 0; i < 3; i++) {
          const sx = left + ((x * 37 + y * 17 + i * 29) % 80) + 8;
          const sy = top + ((x * 23 + y * 41 + i * 53) % 80) + 8;
          g.fillCircle(sx, sy, 3);
        }
        g.lineStyle(1, C.grout, 0.6);
        g.strokeRect(left, top, CELL, CELL);
      }
    }
    // 工作區與顧客區分界
    g.lineStyle(4, C.woodDark, 0.5);
    g.lineBetween(px(1) - CELL / 2, py(3) + CELL / 2, px(8) + CELL / 2, py(3) + CELL / 2);
    // 門口
    const d = m.door;
    g.fillStyle(C.brick, 1);
    g.fillRect(px(d.x) - CELL / 2 + 8, py(d.y) + CELL / 2 - 10, CELL - 16, 10);
    // 排隊線
    g.lineStyle(3, C.green, 0.35);
    for (const q of m.queueCells) g.strokeRoundedRect(px(q.x) - 36, py(q.y) - 36, 72, 72, 14);
  }

  override update(time: number, delta: number): void {
    const dt = this.lastTime ? time - this.lastTime : delta;
    this.lastTime = time;
    const sim = this.hooks.getSim();
    let n = 0;
    if (sim && sim.phase !== 'DONE') {
      n = this.hooks.clock.advance(dt);
      for (let i = 0; i < n && (sim.phase as string) !== 'DONE'; i++) sim.step();
    }
    this.render(sim);
    this.hooks.afterFrame(n);
  }

  // ───────── 輸入 ─────────

  private onPointer(p: Phaser.Input.Pointer): void {
    const sim = this.hooks.getSim();
    if (!sim || sim.phase === 'DONE' || this.hooks.clock.isPaused) return;
    const wx = p.worldX / CELL + VIEW.x0 - 0.5;
    const wy = p.worldY / CELL + VIEW.y0 - 0.5;
    this.ripples.push({ x: p.worldX, y: p.worldY, t: this.time.now });

    // 1. 排隊客 → 收銀
    for (const id of sim.queue) {
      const c = sim.customer(id);
      if (!c) continue;
      const pos = this.customerPos(c);
      if (Math.hypot(pos.x - wx, pos.y - wy) < 0.55) return this.hooks.onCommand({ type: 'INTERACT', target: 'CASHIER' });
    }
    // 2. 等餐客 → 出餐台（手上有濃縮/奶泡時）
    const held = sim.held;
    if (held && (held.kind === 'ESPRESSO' || held.kind === 'MILK')) {
      for (const c of sim.customers) {
        if (c.state !== 'WAIT_PICKUP') continue;
        if (Math.hypot(c.cell.x - wx, c.cell.y - wy) < 0.55) return this.hooks.onCommand({ type: 'INTERACT', target: 'SERVE' });
      }
    }
    // 3. 站點（點擊範圍比格子大一圈，取最近）
    let best: StationId | null = null;
    let bestD = Infinity;
    for (const [id, s] of Object.entries(this.hooks.content.map.stations) as [StationId, { cell: Cell }][]) {
      const dx = Math.abs(s.cell.x - wx);
      const dy = Math.abs(s.cell.y - wy);
      if (dx <= 0.78 && dy <= 0.78) {
        const d = Math.hypot(dx, dy);
        if (d < bestD) {
          bestD = d;
          best = id;
        }
      }
    }
    // 點在空地中央就當作移動
    const cell = { x: Math.round(wx), y: Math.round(wy) };
    const onFloorCenter = sim.playerPassable(cell) && Math.hypot(cell.x - wx, cell.y - wy) < 0.32;
    if (best && !(onFloorCenter && bestD > 0.6)) return this.hooks.onCommand({ type: 'INTERACT', target: best });
    if (sim.playerPassable(cell) || (cell.x === sim.player.cell.x && cell.y === sim.player.cell.y)) {
      this.hooks.onCommand({ type: 'MOVE', cell });
    }
  }

  // ───────── 繪製 ─────────

  private text(x: number, y: number, str: string, size: number, color = '#342c26', bold = true, originY = 0.5): Phaser.GameObjects.Text {
    let t = this.texts[this.textCursor];
    if (!t) {
      t = this.add.text(0, 0, '', {
        fontFamily: '-apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif',
      });
      t.setOrigin(0.5, 0.5);
      t.setDepth(10);
      this.texts.push(t);
    }
    this.textCursor++;
    // 只有內容或樣式變了才重畫文字貼圖（每幀重設字型會很耗效能）
    const key = `${size}|${color}|${bold ? 1 : 0}`;
    const d = t as Phaser.GameObjects.Text & { _k?: string; _oy?: number };
    if (d._k !== key) {
      t.setStyle({ fontSize: `${size}px`, color, fontStyle: bold ? 'bold' : 'normal' });
      d._k = key;
    }
    if (t.text !== str) t.setText(str);
    if (d._oy !== originY) {
      t.setOrigin(0.5, originY);
      d._oy = originY;
    }
    if (!t.visible) t.setVisible(true);
    t.setPosition(x, y);
    return t;
  }

  private customerPos(c: Customer): { x: number; y: number } {
    const next = c.path[0];
    if (!next || c.progress === 0) return { x: c.cell.x, y: c.cell.y };
    return { x: c.cell.x + (next.x - c.cell.x) * c.progress, y: c.cell.y + (next.y - c.cell.y) * c.progress };
  }

  private render(sim: DaySim | null): void {
    const g = this.g;
    g.clear();
    this.fx.clear();
    this.textCursor = 0;
    const content = this.hooks.content;
    const now = this.time.now;
    const pulse = 0.5 + 0.5 * Math.sin(now / 180);

    // 站點
    for (const [id, s] of Object.entries(content.map.stations) as [StationId, { cell: Cell }][]) {
      const x = px(s.cell.x);
      const y = py(s.cell.y);
      const spec = content.stations[id];
      g.fillStyle(0x000000, 0.12);
      g.fillRoundedRect(x - 42, y - 38, 88, 86, 14);
      g.fillStyle(STATION_FILL[id] ?? C.wood, 1);
      g.fillRoundedRect(x - 44, y - 44, 88, 86, 14);
      g.lineStyle(3, C.ink, 0.55);
      g.strokeRoundedRect(x - 44, y - 44, 88, 86, 14);
      const label = spec.kind === 'SHELF' ? (spec.product === 'RET01' ? '牛奶架' : '餅乾架') : spec.kind === 'TABLE' ? '桌' : spec.name;
      this.text(x, y - 22, label, 32, '#fff8ee');
      if (sim) this.drawStationState(sim, id, x, y, pulse);
    }

    if (!sim) return this.hideUnusedTexts();

    // 教學/提示高亮
    const hl = this.hooks.highlight();
    if (hl) {
      const s = content.map.stations[hl].cell;
      g.lineStyle(7, C.warn, 0.45 + 0.55 * pulse);
      g.strokeRoundedRect(px(s.x) - 52, py(s.y) - 52, 104, 102, 18);
    }

    // 待辦標記
    sim.player.tasks.forEach((t, i) => {
      const s = content.map.stations[t.target].cell;
      const x = px(s.x) + 38;
      const y = py(s.y) - 40;
      g.fillStyle(C.ink, 1);
      g.fillCircle(x, y, 17);
      this.text(x, y, String(i + 1), 24, '#fff8ee');
    });

    // 路徑預覽
    const p = sim.player;
    g.fillStyle(C.ink, 0.35);
    for (const c of p.path) g.fillCircle(px(c.x), py(c.y), 7);

    // 顧客
    for (const c of sim.customers) this.drawCustomer(sim, c);

    // 店長
    const next = p.path[0];
    const t = next ? p.progress : 0;
    const ppx = px(p.cell.x + (next ? (next.x - p.cell.x) * t : 0));
    const ppy = py(p.cell.y + (next ? (next.y - p.cell.y) * t : 0));
    g.fillStyle(0x000000, 0.18);
    g.fillEllipse(ppx, ppy + 28, 60, 18);
    g.fillStyle(C.ink, 1);
    g.fillCircle(ppx, ppy, 32);
    g.fillStyle(0xfff8ee, 1);
    g.fillCircle(ppx + p.facing.x * 18, ppy + p.facing.y * 18, 7);
    g.fillStyle(C.brick, 1);
    g.fillRect(ppx - 20, ppy + 8, 40, 12); // 圍裙
    this.text(ppx, ppy - 6, '店長', 24, '#fff8ee');
    if (p.action) {
      const frac = (sim.tick - p.action.startTick) / Math.max(1, p.action.endTick - p.action.startTick);
      g.lineStyle(7, C.warn, 1);
      g.beginPath();
      g.arc(ppx, ppy, 40, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, frac));
      g.strokePath();
    } else if (p.waiting) {
      this.text(ppx, ppy + 52, '等待中…', 24, '#342c26');
    }
    const held = sim.held;
    if (held) {
      const label = held.kind === 'GOODS' ? `${held.product === 'RET01' ? '牛奶' : '餅乾'}×${held.qty}` : ITEM_LABEL[held.kind]!;
      const w = 20 + label.length * 27;
      g.fillStyle(held.kind === 'DIRTY_CUP' ? 0x8a8a8a : held.kind === 'MILK' ? 0xf4efe6 : held.kind === 'GOODS' ? C.wood : 0x6b4a2f, 1);
      g.fillRoundedRect(ppx - w / 2, ppy - 84, w, 40, 10);
      g.lineStyle(2, C.ink, 1);
      g.strokeRoundedRect(ppx - w / 2, ppy - 84, w, 40, 10);
      this.text(ppx, ppy - 64, label, 26, held.kind === 'MILK' ? '#342c26' : '#fff8ee');
    }

    // 點擊回饋
    this.ripples = this.ripples.filter((r) => now - r.t < 350);
    for (const r of this.ripples) {
      const k = (now - r.t) / 350;
      this.fx.lineStyle(4, C.ink, 0.5 * (1 - k));
      this.fx.strokeCircle(r.x, r.y, 14 + 30 * k);
    }

    this.hideUnusedTexts();
  }

  private hideUnusedTexts(): void {
    for (let i = this.textCursor; i < this.texts.length; i++) if (this.texts[i]!.visible) this.texts[i]!.setVisible(false);
  }

  private ring(x: number, y: number, r: number, frac: number, color: number, width = 8): void {
    const g = this.g;
    g.lineStyle(width, 0x000000, 0.15);
    g.strokeCircle(x, y, r);
    g.lineStyle(width, color, 1);
    g.beginPath();
    g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0, Math.min(1, frac)), false);
    g.strokePath();
  }

  private badge(x: number, y: number, str: string, fill: number, textColor = '#fff8ee'): void {
    const w = 18 + str.length * 25;
    this.g.fillStyle(fill, 1);
    this.g.fillRoundedRect(x - w / 2, y - 18, w, 36, 10);
    this.text(x, y, str, 24, textColor);
  }

  private drawStationState(sim: DaySim, id: StationId, x: number, y: number, pulse: number): void {
    const content = this.hooks.content;
    const spec = content.stations[id];
    switch (spec.kind) {
      case 'GRINDER':
      case 'ESPRESSO':
      case 'MILK': {
        const st = sim.stations[id];
        if (st.phase === 'PROCESSING') {
          const frac = (sim.tick - st.startTick) / Math.max(1, st.readyTick - st.startTick);
          this.ring(x, y + 12, 22, frac, C.warn);
          this.text(x, y + 12, `${Math.max(0, Math.ceil((st.readyTick - sim.tick) / 20))}`, 26, '#fff8ee');
        } else if (st.phase === 'READY') {
          const late = sim.tick - st.readyTick;
          const good = late <= secToTicks(spec.goodWindowSec ?? 0);
          const wasteAt = spec.wasteAfterSec != null ? secToTicks(spec.wasteAfterSec) : null;
          if (wasteAt) this.ring(x, y + 12, 22, 1 - late / wasteAt, good ? C.ok : C.bad);
          this.badge(x, y + 14, good ? '好了' : wasteAt ? '快壞了' : '好了', good ? C.ok : C.bad);
          this.g.lineStyle(5, good ? C.ok : C.bad, 0.5 + 0.5 * pulse);
          this.g.strokeRoundedRect(x - 46, y - 46, 92, 90, 15);
        } else if (st.phase === 'WASTE') {
          this.badge(x, y + 14, '報廢', C.bad);
        } else {
          const stock = id === 'MILK' ? sim.stock('FRESH_MILK') : id === 'GRINDER' ? sim.stock('BEAN') : null;
          if (stock !== null) this.text(x, y + 14, id === 'MILK' ? `奶 ${stock}` : `豆 ${stock}`, 26, stock <= 2 ? '#ffd2c8' : '#fff8ee', false);
        }
        return;
      }
      case 'SERVE': {
        sim.cups.forEach((cup, i) => {
          const cx = x - 28 + i * 28;
          const cy = y + 14;
          if (!cup) {
            this.g.lineStyle(2, 0xfff8ee, 0.6);
            this.g.strokeCircle(cx, cy, 11);
            return;
          }
          const order = sim.orders.find((o) => o.id === cup.orderId);
          this.g.fillStyle(cup.ready ? C.ok : 0xfff8ee, 1);
          this.g.fillCircle(cx, cy, 13);
          this.text(cx, cy, cup.product === 'DR01' ? '美' : '拿', 18, cup.ready ? '#fff8ee' : '#342c26');
          if (order) this.text(cx, cy + 24, `#${order.seq}`, 16, '#fff8ee', false);
        });
        return;
      }
      case 'SHELF': {
        const r = spec.product!;
        const cap = spec.capacity ?? 3;
        const n = sim.shelf[r];
        this.text(x, y + 16, `${n}/${cap}`, 30, n === 0 ? '#ffd2c8' : '#fff8ee');
        return;
      }
      case 'STORAGE':
        this.text(x, y + 14, `奶${sim.storageAvailable('RET01')} 餅${sim.storageAvailable('RET02')}`, 24, '#fff8ee', false);
        return;
      case 'TABLE': {
        const t = id as 'TABLE_1' | 'TABLE_2';
        if (sim.tableDirty[t]) {
          this.g.fillStyle(0x8a8a8a, 1);
          this.g.fillCircle(x, y + 12, 15);
          this.badge(x, y + 12, '髒杯', 0x6d6d6d);
        }
        return;
      }
      case 'WASH': {
        this.text(x, y + 6, `乾淨${sim.cleanCups}`, 24, '#fff8ee', false);
        if (sim.sink > 0) {
          const frac = 1 - (sim.sinkReadyTick - sim.tick) / secToTicks(content.stations.WASH.durationSec ?? 2);
          this.ring(x, y + 28, 12, frac, 0xfff8ee, 5);
          this.text(x + 30, y + 28, `${sim.sink}`, 20, '#fff8ee');
        }
        return;
      }
      case 'CASHIER':
        if (sim.queue.length > 0) this.badge(x, y + 14, `排 ${sim.queue.length}`, C.ink);
        return;
    }
  }

  private drawCustomer(sim: DaySim, c: Customer): void {
    const g = this.g;
    const pos = this.customerPos(c);
    const x = px(pos.x);
    const y = py(pos.y);
    const color = SEG_COLOR[c.segment] ?? 0x777777;
    const leaving = c.state === 'LEAVING';
    g.fillStyle(0x000000, 0.15);
    g.fillEllipse(x, y + 26, 52, 14);
    g.fillStyle(color, leaving ? 0.55 : 1);
    if (c.segment === 'OFFICE') g.fillRoundedRect(x - 26, y - 26, 52, 52, 10);
    else if (c.segment === 'STUDENT') g.fillTriangle(x, y - 30, x - 29, y + 24, x + 29, y + 24);
    else g.fillCircle(x, y, 27);
    const seg = this.hooks.content.segments.find((s) => s.id === c.segment);
    this.text(x, y + 2, seg?.badge ?? '?', 28, '#fff8ee');

    const waiting = c.state === 'QUEUED' || c.state === 'TO_PICKUP' || c.state === 'WAIT_PICKUP';
    if (waiting && c.patienceMax > 0) {
      const ratio = c.patienceLeft / c.patienceMax;
      this.ring(x, y, 36, ratio, ratio > 0.35 ? C.ok : ratio > 0.15 ? C.warn : C.bad, 6);
    }
    if (c.state === 'SEATED') this.text(x, y - 44, '喝咖啡', 22, '#342c26', false);

    // 想要的品項
    if (!leaving && c.state !== 'SEATED' && c.state !== 'TO_SEAT') {
      const order = c.orderId ? sim.orders.find((o) => o.id === c.orderId) : null;
      const r = this.hooks.content.recipes[c.product];
      const tag = order ? `#${order.seq}${r.short}` : r.short;
      const w = 16 + tag.length * 21;
      g.fillStyle(0xfff8ee, 1);
      g.fillRoundedRect(x - w / 2, y - 66, w, 32, 8);
      g.lineStyle(2, C.ink, 0.8);
      g.strokeRoundedRect(x - w / 2, y - 66, w, 32, 8);
      this.text(x, y - 50, tag, 22);
    }
    if (c.bubble) {
      const w = 18 + c.bubble.length * 23;
      g.fillStyle(c.happy === false ? C.bad : C.ink, 0.92);
      g.fillRoundedRect(x - w / 2, y - 106, w, 34, 10);
      this.text(x, y - 89, c.bubble, 22, '#fff8ee');
    }
  }
}

export function createGame(parent: HTMLElement, hooks: WorldHooks): Phaser.Game {
  const game = new Phaser.Game({
    type: (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ ?? Phaser.AUTO,
    parent,
    width: GAME_W,
    height: GAME_H,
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
