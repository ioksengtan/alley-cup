import Phaser from 'phaser';
import type { GameClock } from '../core/game_clock';
import type { Actor, Person, StudioSim } from '../core/simulation';
import { economy, map } from '../domain/content';
import { gearMove, type GearMove, type Move } from '../domain/gear';
import type { Cell } from '../domain/types';
import { coachLook, drawPerson, lookOf, type Look, type Pose } from './figures';
import * as moves from './moves';
import { makeProjection, type Projection, type Pt } from './projection';

export const C = {
  bg: 0x17343a, rubber: 0x474e54, rubberB: 0x4e565c, seam: 0x3b4247, turf: 0x55ab3f, turfB: 0x5fb648, turfDot: 0x7fcf62, turfDark: 0x3f8f30, line: 0xf4fbef,
  tile: 0xe9e6df, tileB: 0xe2ded5, tileDot: 0xcfcac0, staff: 0xd9c8a9, wallA: 0xfcfbf7, wallB: 0xf0eee8, base: 0xcfd3d2,
  frame: 0x2a3338, blue: 0x2f6fd6, blueL: 0x2459b0, blueR: 0x1c478f, coral: 0xf0563d, yellow: 0xffc93c, teal: 0x2f8a83,
  ink: 0x17343a, cream: 0xfff8ea, dark: 0x2a3338, darkL: 0x1f272b, darkR: 0x171d20, counter: 0xb77b45, counterTop: 0xf6f1e6,
};
/** 換手要走一格，每一組前面留一點時間。 */
const setK = (k: number): number => Math.max(0, Math.min(1, (k - 0.28) / 0.72));
/** 瑜伽墊：三張固定的顏色，臨時的用灰色。 */
const MAT_COLOR = [0x6a5fb5, 0x2f8a83, 0xd9648a];
const TEMP_MAT = 0x7f93a0;
/** 現在有人在用的器材：做什麼、做到哪裡、誰在做。器材照這個跟著動。 */
interface Using { id: Move; q: number; L: Look; rack: number }
/** 核心這一段先撐平板式，最後再做登山者。 */
const PLANK_UNTIL = 0.66;
export interface WorldHooks {
  clock: GameClock;
  getSim(): StudioSim | null;
  /** 器材檢視：現在看哪個動作、播多快（0 是暫停）。有給的時候不演營業。 */
  demo?(): { id: Move; speed: number } | null;
  /** 一開始用哪種鏡頭。 */
  view?(): View;
  onActor(a: Actor): void;
  afterFrame(ticksRun: number): void;
}
const WALL_H = 138;
const E = map.equip;
/** 運動區和休息區的交界、房間最靠大門的那一邊。 */
const GYM_END = map.front - 0.16;
const ROOM_END = map.height - 1.5;
/** 鏡子從深蹲架那一頭開始，到啞鈴架的盡頭為止；再往裡是白牆。 */
const MIRROR = { from: E.DUMBBELLS.y - 0.7, to: map.front - 0.3 };
export type View = 'all' | 'near';
const NEAR_ZOOM = 1.7;
/** 器材檢視拉近的倍數；一拍跟上課一樣長。 */
const DEMO_ZOOM = 3.4;
/** 每個動作鏡頭對準哪裡：從站位往 x、y 移幾格、往上多少。 */
const FOCUS: Record<Move, [number, number, number]> = {
  SQUAT: [0, 0, 56], DUMBBELL: [0, 0, 62], PULLDOWN: [0, -0.3, 66], KETTLEBELL: [0.15, 0, 50], BALL: [0.2, 0, 56], SLED: [0, -0.9, 48], BOX: [0.35, 0, 66], ROPE: [0.85, 0, 38],
  ROLL: [0, 0, 24], STRETCH: [0, 0, 32], CORE: [0, 0, 24], PLANK: [0, 0, 22], YOGABALL: [0, 0, 40], BALLPLANK: [0, 0.1, 40], BENCH: [0, 0, 44], ROW: [0, 0, 44], CURL: [0, 0, 56], HEXBAR: [0, 0, 48], PLATE: [0, 0, 54],
  RINGS: [0, 0.1, 80], TRX: [0, -0.4, 64], BAG: [0, -0.45, 52], BIKE: [0, 0, 52],
};
const DEMO_LOOK = lookOf(33);
const lerp = (a: number, b: number, k: number) => Math.round(a + (b - a) * k);
const mix = (a: number, b: number, k: number) => (lerp((a >> 16) & 255, (b >> 16) & 255, k) << 16) | (lerp((a >> 8) & 255, (b >> 8) & 255, k) << 8) | lerp(a & 255, b & 255, k);
/** 窗外的天色：中午到傍晚到晚上。 */
export function sky(hour: number): [top: number, bottom: number] {
  const keys: [number, number, number][] = [[12, 0x7fc4e8, 0xcdeaf2], [16, 0x86bfe0, 0xf6e3b8], [18, 0xf08a5d, 0xffd08a], [19, 0x6a4c93, 0xf08a7d], [20, 0x2b2d5b, 0x5b4b8a], [22, 0x161a3a, 0x2f3266]];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!, b = keys[i + 1]!;
    if (hour <= b[0]) { const k = Math.max(0, (hour - a[0]) / (b[0] - a[0])); return [mix(a[1], b[1], k), mix(a[2], b[2], k)]; }
  }
  return [keys[5]![1], keys[5]![2]];
}

export class WorldScene extends Phaser.Scene {
  private hooks!: WorldHooks;
  private readonly P: Projection = makeProjection('iso');
  private stat!: Phaser.GameObjects.Graphics;
  private win!: Phaser.GameObjects.Graphics;
  private g!: Phaser.GameObjects.Graphics;
  private top!: Phaser.GameObjects.Graphics;
  private labels: Phaser.GameObjects.Text[] = [];
  private used = 0;
  private lastTime = 0;
  private lastHour = -1;
  private facing = new Map<string, 1 | -1>();
  private hits: { a: Actor; x: number; y: number; r: number; hot: boolean }[] = [];
  /** 站位和實際畫的位置差多少（格）：滑輪架往前站、墊子對到中間，慢慢移過去。 */
  private off = new Map<string, { x: number; y: number }>();
  /** 這一格畫面往目標移多少：跟著營業的速度走，快轉時也來得及。 */
  private glide = 0;
  private lastTick = 0;
  private temp = new Map<number, number>();
  private pops: { x: number; y: number; t: number }[] = [];
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private pinch = 0;
  /** 器材檢視播到第幾秒，換動作就從頭開始。 */
  demoTime = 0;
  private demoId: Move | null = null;
  private using: Using[] = [];

  constructor() { super('world'); }
  init(d: { hooks: WorldHooks }): void { this.hooks = d.hooks; }
  create(): void {
    this.cameras.main.setBackgroundColor(C.bg);
    this.stat = this.add.graphics();
    this.win = this.add.graphics();
    this.g = this.add.graphics();
    this.top = this.add.graphics();
    this.drawStatic();
    this.cameras.main.setBounds(0, 0, this.P.gameW, this.P.gameH);
    this.setView(this.hooks.view?.() ?? 'all');
    this.bindTouch();
  }

  // ───────── 鏡頭：看全場、拉近、拖曳、兩指縮放 ─────────
  private view: View = 'all';
  /** 拉近時對準上課的地方：所有課程站位的中間。 */
  private static readonly HOME: Cell = ((): Cell => {
    const all = Object.values(map.spots).map((x) => x.member);
    const mid = (v: number[]): number => (Math.min(...v) + Math.max(...v)) / 2;
    return { x: mid(all.map((c) => c.x)), y: mid(all.map((c) => c.y)) + 1 };
  })();
  setView(v: View): void {
    this.view = v;
    const cam = this.cameras?.main;
    if (!cam) return;
    const m = this.demoId && gearMove(this.demoId);
    if (m && v === 'near') {
      const [fx, fy, up] = FOCUS[m.id];
      const q = this.P.floor(m.x + fx, m.y + fy);
      cam.removeBounds();
      cam.setZoom(DEMO_ZOOM);
      cam.centerOn(q.x, q.y - up);
      return;
    }
    cam.setBounds(0, 0, this.P.gameW, this.P.gameH);
    cam.setZoom(v === 'near' ? NEAR_ZOOM : 1);
    const p = this.P.floor(WorldScene.HOME.x, WorldScene.HOME.y);
    if (v === 'near') cam.centerOn(p.x, p.y - 40); else cam.centerOn(this.P.gameW / 2, this.P.gameH / 2);
  }
  private zoomTo(z: number): void { this.cameras.main.setZoom(Math.max(1, Math.min(this.demoId ? 5 : 2.6, z))); }
  private bindTouch(): void {
    const cam = this.cameras.main;
    this.input.addPointer(1);
    const two = (): [Phaser.Input.Pointer, Phaser.Input.Pointer] | null => { const a = this.input.pointer1, b = this.input.pointer2; return a?.isDown && b?.isDown ? [a, b] : null; };
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => { this.drag = { x: p.x, y: p.y, moved: !!two() }; this.pinch = 0; });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const t = two();
      if (t) {
        const d = Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y);
        if (this.pinch) this.zoomTo(cam.zoom * (d / this.pinch));
        this.pinch = d;
        if (this.drag) this.drag.moved = true;
        return;
      }
      if (!p.isDown || !this.drag) return;
      const dx = p.x - this.drag.x, dy = p.y - this.drag.y;
      // 手指稍微滑一下還是算點，不會變成拖曳
      if (!this.drag.moved && Math.hypot(dx, dy) < 36) return;
      if (!this.drag.moved) { this.drag = { x: p.x, y: p.y, moved: true }; return; }
      cam.setScroll(cam.scrollX - dx / cam.zoom, cam.scrollY - dy / cam.zoom);
      this.drag.x = p.x; this.drag.y = p.y;
    });
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => {
      const tap = this.drag && !this.drag.moved;
      this.pinch = 0;
      if (two()) return;
      this.drag = null;
      if (!tap) return;
      const w = cam.getWorldPoint(p.x, p.y);
      const a = this.actorAt(w.x, w.y);
      if (a) { this.pops.push({ x: w.x, y: w.y, t: this.time.now }); this.hooks.onActor(a); }
    });
    this.input.on('wheel', (_p: unknown, _o: unknown, _dx: number, dy: number) => this.zoomTo(cam.zoom * (dy > 0 ? 0.9 : 1.1)));
  }
  /** 泡泡和字在看全場時要放大一點，手機上才看得到、點得到。 */
  private get big(): number { return Math.max(0.85, Math.min(1.45, 1.45 / this.cameras.main.zoom)); }

  /** 泡泡優先，再來才是最近的人。 */
  actorAt(x: number, y: number): Actor | null {
    const near = this.hits.map((h) => ({ h, d: Math.hypot(h.x - x, h.y - y) })).filter((n) => n.d <= n.h.r).sort((a, b) => Number(b.h.hot) - Number(a.h.hot) || a.d - b.d);
    return near[0]?.h.a ?? null;
  }
  get hotspots(): { a: Actor; x: number; y: number }[] { return this.hits.filter((h) => h.hot); }

  private quad(g: Phaser.GameObjects.Graphics, pts: Pt[], fill: number, alpha = 1): void {
    g.fillStyle(fill, alpha).fillPoints(pts.map((p) => new Phaser.Geom.Point(p.x, p.y)), true);
  }
  private tile(g: Phaser.GameObjects.Graphics, x: number, y: number, fill: number, k = 0.5): void {
    const f = this.P.floor;
    this.quad(g, [f(x - k, y - k), f(x + k, y - k), f(x + k, y + k), f(x - k, y + k)], fill);
  }
  /** 方塊：底面是格子的一部分，h 是高度。 */
  private box(g: Phaser.GameObjects.Graphics, x0: number, y0: number, x1: number, y1: number, h: number, top: number, left: number, right: number, z = 0): void {
    const f = (x: number, y: number, up: number): Pt => { const p = this.P.floor(x, y); return { x: p.x, y: p.y - up }; };
    this.quad(g, [f(x0, y1, z), f(x1, y1, z), f(x1, y1, z + h), f(x0, y1, z + h)], left);
    this.quad(g, [f(x1, y0, z), f(x1, y1, z), f(x1, y1, z + h), f(x1, y0, z + h)], right);
    this.quad(g, [f(x0, y0, z + h), f(x1, y0, z + h), f(x1, y1, z + h), f(x0, y1, z + h)], top);
  }
  /** 一張瑜伽墊，沿著場地長邊放。 */
  private mat(g: Phaser.GameObjects.Graphics, i: number, c: number, alpha = 1): void {
    const { x, y } = map.mats.list[i]!;
    const f = this.P.floor, w = 0.285, h = 0.92;
    this.quad(g, [f(x - w, y + h), f(x + w, y + h), f(x + w, y - h), f(x - w, y - h)].map((p) => ({ x: p.x, y: p.y + 3 })), 0x10232a, 0.3 * alpha);
    this.quad(g, [f(x - w, y - h), f(x + w, y - h), f(x + w, y + h), f(x - w, y + h)], c, alpha);
    this.quad(g, [f(x - w + 0.05, y - h + 0.06), f(x + w - 0.05, y - h + 0.06), f(x + w - 0.05, y - h + 0.1), f(x - w + 0.05, y - h + 0.1)], 0xffffff, 0.45 * alpha);
    this.quad(g, [f(x - w + 0.05, y + h - 0.1), f(x + w - 0.05, y + h - 0.1), f(x + w - 0.05, y + h - 0.06), f(x - w + 0.05, y + h - 0.06)], 0xffffff, 0.45 * alpha);
  }
  private wallQuad(side: 'y' | 'x', a: number, b: number, z0: number, z1: number): Pt[] {
    const f = (v: number, z: number): Pt => { const p = side === 'y' ? this.P.floor(v, 0.5) : this.P.floor(0.5, v); return { x: p.x, y: p.y - z }; };
    return [f(a, z0), f(b, z0), f(b, z1), f(a, z1)];
  }

  private drawStatic(): void {
    const g = this.stat;
    const f = this.P.floor;
    // 二樓樓板的厚度
    const thick = 16;
    const c1 = f(0.5, ROOM_END), c2 = f(8.5, ROOM_END), c3 = f(8.5, 0.5);
    this.quad(g, [c1, c2, { x: c2.x, y: c2.y + thick }, { x: c1.x, y: c1.y + thick }], 0x0f262b);
    this.quad(g, [c2, c3, { x: c3.x, y: c3.y + thick }, { x: c2.x, y: c2.y + thick }], 0x0b1f24);
    // 運動區是橡膠地墊，靠大門這頭是櫃檯和休息區
    for (let y = 1; y < map.height - 1; y++) for (let x = 1; x <= 8; x++) {
      const odd = (x + y) % 2 === 1;
      const front = y >= map.front;
      const staff = front && x <= 2;
      if (!front && x > 4) continue;
      this.tile(g, x, y, staff ? C.staff : front ? (odd ? C.tile : C.tileB) : odd ? C.rubber : C.rubberB);
      const p = f(x, y);
      if (front && !staff) for (const [dx, dy] of [[-28, 2], [8, -14], [22, 7], [-6, 13]] as const) g.fillStyle(C.tileDot, 0.8).fillEllipse(p.x + dx, p.y + dy, 7, 3.5);
    }
    // 草皮：一整條到底，中間有白線
    this.quad(g, [f(4.5, 0.5), f(8.5, 0.5), f(8.5, GYM_END), f(4.5, GYM_END)], C.turf);
    for (let i = 0; i < 4; i++) if (i % 2) this.quad(g, [f(4.5 + i, 0.5), f(5.5 + i, 0.5), f(5.5 + i, GYM_END), f(4.5 + i, GYM_END)], C.turfB);
    let h = 7;
    const rnd = (): number => { h = (h * 73 + 41) % 1009; return h / 1009; };
    for (let i = 0; i < 760; i++) { const p = f(4.56 + rnd() * 3.88, 0.56 + ((rnd() + i / 7) % 1) * (GYM_END - 0.62)); g.lineStyle(2, i % 3 ? C.turfDot : C.turfDark, 0.55).lineBetween(p.x, p.y, p.x + (i % 2 ? 2 : -2), p.y - 6); }
    this.quad(g, [f(4.46, 0.5), f(4.56, 0.5), f(4.56, GYM_END), f(4.46, GYM_END)], C.line);
    for (let y = 2.5; y < map.front - 1; y += 2) for (const x of [4.9, 5.9, 6.9, 7.9]) this.quad(g, [f(x - 0.18, y - 0.03), f(x + 0.18, y - 0.03), f(x + 0.18, y + 0.03), f(x - 0.18, y + 0.03)], C.line, 0.6);
    // 21 號：三張瑜伽墊
    map.mats.list.slice(0, map.mats.fixed).forEach((_, i) => this.mat(g, i, MAT_COLOR[i % 3]!));
    // 後牆：白牆、鏡子
    this.quad(g, this.wallQuad('y', 0.5, 8.5, 0, WALL_H), C.wallA);
    this.quad(g, this.wallQuad('x', 0.5, ROOM_END, 0, WALL_H), C.wallB);
    this.quad(g, this.wallQuad('y', 0.5, 8.5, 0, 8), C.base);
    this.quad(g, this.wallQuad('x', 0.5, ROOM_END, 0, 8), 0xc2c7c6);
    const [m0, m1] = [MIRROR.from, MIRROR.to];
    this.quad(g, this.wallQuad('x', m0 - 0.06, m1 + 0.06, 14, 124), 0x9fb0b3);
    this.quad(g, this.wallQuad('x', m0, m1, 18, 120), 0xd2e0e1);
    this.quad(g, this.wallQuad('x', m0, m1, 18, 46), 0x7f8b90, 0.55); // 鏡子裡的地墊和草皮
    this.quad(g, this.wallQuad('x', m0, m1, 46, 62), 0x8fca7c, 0.6);
    for (let v = m0 + 0.5; v < m1 - 0.6; v += 1.62) this.quad(g, this.wallQuad('x', v, v + 0.3, 18, 120).map((p, i) => (i > 1 ? { x: p.x + 30, y: p.y - 15 } : p)), 0xf2f8f7, 0.6);
    const panes = Math.round((m1 - m0) / 1.65);
    for (let i = 1; i < panes; i++) { const v = m0 + ((m1 - m0) * i) / panes; this.quad(g, this.wallQuad('x', v - 0.02, v + 0.02, 18, 120), 0x9fb0b3); }
    // 櫃檯後面的布告欄
    const b0 = map.front + 1.1;
    this.quad(g, this.wallQuad('x', b0, b0 + 1.8, 52, 112), 0xb77b45);
    this.quad(g, this.wallQuad('x', b0 + 0.2, b0 + 0.8, 60, 104), 0xfff8ea);
    this.quad(g, this.wallQuad('x', b0 + 1, b0 + 1.5, 74, 104), 0xffc93c);
    // 門口的進出標示
    this.tile(g, map.doorIn.x, map.doorIn.y, 0xbfe0c8, 0.44);
    this.tile(g, map.doorOut.x, map.doorOut.y, 0xf6c9b8, 0.44);
    for (const [c, s] of [[map.doorIn, '進'], [map.doorOut, '出']] as const) {
      const p = f(c.x, c.y + 0.02);
      this.add.text(p.x, p.y, s, { fontFamily: FONT, fontSize: '34px', fontStyle: '700', color: '#17343a' }).setOrigin(0.5).setAlpha(0.8);
    }
  }
  /** 底牆的大窗：滑輪架那一角是白牆，再來是一整片窗，最外側一扇窄窗。白天是樹，天黑後是對面的燈。 */
  private drawWindows(hour: number): void {
    const g = this.win.clear();
    const [t, b] = sky(hour);
    const night = Math.max(0, Math.min(1, (hour - 17.5) / 2));
    for (const [a, z] of [[2.5, 4.55], [4.7, 6.75], [7.2, 8.25]] as const) {
      this.quad(g, this.wallQuad('y', a - 0.06, z + 0.06, 12, 126), C.frame);
      const n = 7;
      for (let i = 0; i < n; i++) this.quad(g, this.wallQuad('y', a, z, 16 + (i * 106) / n, 16 + ((i + 1) * 106) / n + 0.6), mix(b, t, i / (n - 1)));
      // 對面的房子和路樹
      const h = [44, 58, 36][Math.round(a) % 3]!;
      this.quad(g, this.wallQuad('y', a + (z - a) * 0.52, z, 16, 16 + h), mix(0xc9d3cb, 0x1d2042, night));
      if (night > 0.3) for (const [k, up] of [[0.6, 26], [0.78, 40], [0.86, 24]] as const) this.quad(g, this.wallQuad('y', a + (z - a) * k, a + (z - a) * (k + 0.07), 16 + Math.min(up, h - 12), 24 + Math.min(up, h - 12)), 0xffd76a, night);
      for (const [k, up, r, c] of [[0.13, 34, 21, 0x5f9f58], [0.3, 46, 24, 0x74b266], [0.47, 30, 19, 0x4f8d4f]] as const) {
        const p = this.P.floor(a + (z - a) * k, 0.5);
        g.fillStyle(mix(c, 0x20304a, night * 0.85), 1).fillCircle(p.x, p.y - 16 - up, r);
      }
      this.quad(g, this.wallQuad('y', a, z, 16, 30), mix(0x6fa862, 0x1c2a40, night * 0.85));
      for (const k of z - a > 1.5 ? [1 / 3, 2 / 3] : []) this.quad(g, this.wallQuad('y', a + (z - a) * k - 0.025, a + (z - a) * k + 0.025, 16, 122), C.frame);
      this.quad(g, this.wallQuad('y', a, z, 92, 95), C.frame);
      // 蓋掉超出窗框的樹
      this.quad(g, this.wallQuad('y', a - 0.06, a, 12, 126), C.frame);
    }
  }

  private label(x: number, y: number, s: string, size: number, color: string): void {
    let t = this.labels[this.used];
    if (!t) { t = this.add.text(0, 0, '', { fontFamily: FONT, fontStyle: '700' }).setOrigin(0.5); this.labels.push(t); }
    this.used++;
    if (t.text !== s) t.setText(s);
    if (t.style.fontSize !== `${size}px`) t.setFontSize(size);
    if (t.style.color !== color) t.setColor(color);
    t.setPosition(x, y).setVisible(true);
  }

  override update(time: number): void {
    const dt = this.lastTime ? time - this.lastTime : 16;
    this.lastTime = time;
    const demo = this.hooks.demo?.() ?? null;
    const sim = demo ? null : this.hooks.getSim();
    let n = 0;
    if ((demo?.id ?? null) !== this.demoId) { this.demoId = demo?.id ?? null; this.demoTime = 0; this.setView(this.view); }
    if (demo) this.demoTime += Math.min(dt, 100) / 1000 * demo.speed;
    if (sim && sim.phase !== 'DONE') {
      n = this.hooks.clock.advance(dt);
      for (let i = 0; i < n && (sim.phase as string) !== 'DONE'; i++) sim.step();
    }
    this.draw(sim, time / 1000, demo?.id);
    this.hooks.afterFrame(n);
  }

  draw(sim: StudioSim | null, t: number, demoId?: Move): void {
    const demo = demoId ? gearMove(demoId) ?? null : null;
    const hour = sim ? sim.hour : 12;
    if (Math.abs(hour - this.lastHour) > 0.04) { this.drawWindows(hour); this.lastHour = hour; }
    const g = this.g.clear();
    this.top.clear();
    this.used = 0;
    this.hits = [];
    const f = this.P.floor;
    const items: { d: number; draw: () => void }[] = [];
    const put = (x: number, y: number, draw: () => void) => items.push({ d: x + y, draw });

    const at = (x: number, y: number, z: number): Pt => { const p = f(x, y); return { x: p.x, y: p.y - z }; };
    const bar = (p: Pt, q: Pt, w: number, c: number): void => { g.lineStyle(w, c, 1).lineBetween(p.x, p.y, q.x, q.y); };

    // 先排人：誰站定了在做、做到哪裡，器材才知道要怎麼跟著動
    this.using = [];
    if (sim) { const n = sim.tick - this.lastTick; this.glide = n < 0 ? 1 : 1 - 0.7 ** n; this.lastTick = sim.tick; }
    if (sim) for (const a of [...sim.coaches, ...sim.people] as Actor[]) this.placeActor(sim, a, t, put, g);
    if (demo) this.placeDemo(demo, put, g);
    const use = (id: Move): Using | undefined => this.using.find((u) => u.id === id);
    // 臨時鋪的墊子：慢慢出現、下課慢慢收掉
    const need = new Set(sim?.tempMats());
    for (const i of new Set([...need, ...this.temp.keys()])) {
      const a = (this.temp.get(i) ?? 0) + ((need.has(i) ? 1 : 0) - (this.temp.get(i) ?? 0)) * 0.15;
      if (a < 0.03 && !need.has(i)) { this.temp.delete(i); continue; }
      this.temp.set(i, a);
      this.mat(g, i, TEMP_MAT, a);
    }
    const B = (x0: number, y0: number, x1: number, y1: number, h: number, c: readonly [number, number, number], z = 0): void => this.box(g, x0, y0, x1, y1, h, c[0], c[1], c[2], z);
    const STEEL = [0x4a565c, C.darkL, C.darkR] as const, BLUE = [0x6c9bea, C.blueL, C.blueR] as const, RED = [C.coral, 0xc8432d, 0xb03a26] as const;
    const disc = (p: Pt, w: number, h: number, c: number): void => { g.fillStyle(0x1a2125, 1).fillEllipse(p.x + 3, p.y - 2, w, h); g.fillStyle(c, 1).fillEllipse(p.x, p.y, w, h); g.fillStyle(0xe8eef0, 1).fillEllipse(p.x, p.y, w * 0.3, h * 0.26); };

    // 深蹲架：沿鏡子牆排成一列，面向場內。前面兩根高柱，後面兩根矮柱掛槓片
    const lifting = this.using.filter((u) => u.id === 'SQUAT').map((u) => u.rack);
    [E.RACK_0, E.RACK_1].forEach(({ x: rx, y: ry }, ix) => put(rx, ry - 0.1, () => {
      const lo = ry - 0.62, hi = ry + 0.62, back = rx - 0.26, front = rx + 0.24;
      for (const a of [lo, hi]) B(back - 0.08, a - 0.06, front + 0.62, a + 0.06, 6, STEEL); // 地上的黑色腳
      const post = (d: number, a: number, h: number): void => B(d - 0.055, a - 0.055, d + 0.055, a + 0.055, h, BLUE);
      post(back, lo, 98); post(back, hi, 98);
      for (const a of [lo, hi]) B(back, a - 0.03, front, a + 0.03, 6, STEEL, 88);
      // 後柱外側收著槓片：小紅、綠、黃、藍、紅
      for (const a of [lo, hi]) for (const [z, c, r] of [[80, 0xe04b3a, 0.55], [60, 0x2f9e5b, 1], [37, 0xffc93c, 1], [15, 0x3f6fdd, 1]] as const) disc(at(back, a + (a === hi ? 0.14 : -0.02), z), 20 * r, 33 * r, c);
      post(front, lo, 132);
      bar(at(front, lo, 124), at(front, hi, 124), 5, 0x39444a); // 引體向上的橫桿
      post(front, hi, 132);
      for (const a of [lo, hi]) B(front + 0.05, a - 0.035, front + 0.5, a + 0.035, 6, STEEL, 34); // 保護臂
      if (!lifting.includes(ix)) {
        const p = at(front + 0.12, ry - 1, 76), q = at(front + 0.12, ry + 1, 76);
        bar(p, q, 6, 0xd7dee0);
      }
    }));
    // 啞鈴架：接在深蹲架後面，沿著牆，兩層
    const D = E.DUMBBELLS;
    put(D.x, D.y + 1, () => {
      const y0 = D.y - 0.42, y1 = D.y + 2.42;
      for (const y of [y0, y1 - 0.08]) B(D.x - 0.36, y, D.x + 0.3, y + 0.08, 46, STEEL);
      B(D.x - 0.36, y0, D.x - 0.06, y1, 6, STEEL, 40);
      B(D.x - 0.04, y0, D.x + 0.3, y1, 6, STEEL, 16);
      for (const [d, z] of [[-0.2, 54], [0.14, 30]] as const) for (let i = 0; i < 10; i++) {
        const p = at(D.x + d, y0 + 0.2 + i * 0.27, z);
        g.fillStyle(0x0f1416, 1).fillEllipse(p.x + 5, p.y - 3, 12, 14); g.fillStyle(0x3b464b, 1).fillEllipse(p.x - 3, p.y + 1, 12, 14); g.fillStyle([C.yellow, C.coral, C.blue][i % 3]!, 1).fillEllipse(p.x - 3, p.y + 1, 5, 6);
      }
    });
    // 臥推椅
    for (const b of [E.BENCH_0, E.BENCH_1]) put(b.x, b.y, () => {
      B(b.x - 0.34, b.y - 0.18, b.x - 0.28, b.y + 0.18, 14, STEEL); B(b.x + 0.3, b.y - 0.18, b.x + 0.36, b.y + 0.18, 14, STEEL);
      B(b.x - 0.46, b.y - 0.14, b.x + 0.46, b.y + 0.14, 8, [0x323c42, 0x20282c, 0x171d20], moves.BENCH_H - 8);
    });
    // 飲水機：靠牆，前面留一格站人
    const Q = E.COOLER;
    put(Q.x - 0.1, Q.y, () => {
      B(Q.x - 0.42, Q.y - 0.24, Q.x + 0.06, Q.y + 0.24, 78, [0xffffff, 0xe6e9e8, 0xd6dbda]);
      const face = (y0: number, y1: number, z0: number, z1: number, c: number): void => this.quad(g, [at(Q.x + 0.06, Q.y + y0, z0), at(Q.x + 0.06, Q.y + y1, z0), at(Q.x + 0.06, Q.y + y1, z1), at(Q.x + 0.06, Q.y + y0, z1)], c);
      face(-0.17, 0.17, 38, 60, 0x2a3338); face(-0.17, 0.17, 64, 72, 0x9fd0ea);
      for (const [y, c] of [[-0.09, 0x3f86dd], [0.09, 0xe04b3a]] as const) bar(at(Q.x + 0.09, Q.y + y, 57), at(Q.x + 0.09, Q.y + y, 51), 4, c);
      B(Q.x + 0.06, Q.y - 0.17, Q.x + 0.16, Q.y + 0.17, 4, STEEL, 34);
    });
    // 進門區的置物櫃：背靠運動區的矮牆，門朝休息區
    const K = E.LOCKER;
    put(K.x + 0.4, K.y + 0.1, () => {
      const x0 = K.x - 0.42, x1 = K.x + 1.42, y1 = K.y + 0.2;
      B(x0, K.y - 0.2, x1, y1, 74, [0xffffff, 0xe6e9e8, 0xd6dbda]);
      const w = (x1 - x0) / 6;
      for (let c = 1; c < 6; c++) bar(at(x0 + c * w, y1, 3), at(x0 + c * w, y1, 72), 2, 0xb4bdbd);
      bar(at(x0, y1, 38), at(x1, y1, 38), 2, 0xb4bdbd);
      for (let c = 0; c < 6; c++) for (const z of [20, 55]) { const p = at(x0 + (c + 0.78) * w, y1, z); g.fillStyle([C.coral, C.yellow, C.blue][(c + (z > 30 ? 1 : 0)) % 3]!, 1).fillEllipse(p.x, p.y, 5, 6); }
    });
    // 最裡面的角落：滑輪架
    const { x: px, y: py } = E.PULLEY;
    put(px, py - 0.1, () => {
      for (const [x, y] of [[-0.32, -0.3], [0.36, -0.3], [-0.32, 0.36], [0.36, 0.36]] as const) B(px + x - 0.05, py + y - 0.05, px + x + 0.05, py + y + 0.05, 122, STEEL);
      B(px - 0.37, py + 0.31, px + 0.41, py + 0.41, 9, STEEL, 116); B(px + 0.31, py - 0.35, px + 0.41, py + 0.41, 9, STEEL, 116);
      // 下拉時上面三片配重跟著升起來
      const w = use('PULLDOWN'), upBy = w ? 24 * moves.pullDown(w.q) : 0;
      bar(at(px, py - 0.08, 60), at(px, py - 0.08, 116), 3, 0x9aa6aa);
      for (let i = 0; i < 6; i++) B(px - 0.18, py - 0.2, px + 0.2, py + 0.05, 8, [0x7b878c, 0x56636a, 0x465259], 8 + i * 10 + (i > 2 ? upBy : 0));
      B(px - 0.04, py + 0.36, px + 0.04, map.spots.PULLDOWN!.at.y - 0.08, 7, STEEL, 118); // 往前伸的橫臂，鋼索從這裡垂下來
    });
    const T = map.spots.PULLDOWN!.at, tp = f(T.x, T.y);
    put(T.x, T.y - 0.04, () => { moves.pullSeat(g, tp.x, tp.y); if (!use('PULLDOWN')) moves.pullIdle(g, tp.x, tp.y); });
    put(T.x, T.y + 0.06, () => moves.pullPad(g, tp.x, tp.y));
    // 底牆前面：吊環和懸吊帶、沙包、腳踏車、瑜伽球、滾筒
    const R = E.RINGS;
    put(R.x, R.y, () => {
      for (const x of [R.x - 0.4, R.x + 0.4]) B(x - 0.04, 0.55, x + 0.04, R.y + 0.12, 6, STEEL, 130);
      B(R.x - 0.44, R.y + 0.04, R.x + 0.44, R.y + 0.12, 6, STEEL, 130);
      const r0 = map.spots.RINGS!.at;
      if (!use('RINGS')) for (const dx of [-0.27, 0.27]) { const a = at(r0.x + dx, r0.y, moves.HANG), b = at(r0.x + dx, r0.y, moves.RING_Z); bar(a, { x: b.x, y: b.y - 7 }, 3, 0x20282c); g.lineStyle(4.5, 0xc99a62, 1).strokeCircle(b.x, b.y, 9); }
      if (use('TRX')) return;
      // 有人用吊環時，懸吊帶收短一點才不會打到人
      const a = at(R.x + 0.28, R.y + 0.08, 130), len = use('RINGS') ? 34 : 88; for (const s2 of [-7, 7]) { bar(a, { x: a.x + s2, y: a.y + len }, 4, C.yellow); bar({ x: a.x + s2 - 5, y: a.y + len + 3 }, { x: a.x + s2 + 5, y: a.y + len + 3 }, 5, 0x20282c); }
    });
    const S = E.BAG;
    put(S.x, S.y, () => {
      const p = at(S.x, S.y, 0);
      g.fillStyle(0x10232a, 0.3).fillEllipse(p.x, p.y, 54, 26); g.fillStyle(0x2a3338, 1).fillEllipse(p.x, p.y - 5, 44, 21);
      const hit = use('BAG'); if (hit) { const k = moves.bagSway(hit.q); p.x += k; p.y -= k / 2; }
      g.fillStyle(0x1b2226, 1).fillRoundedRect(p.x - 15, p.y - 98, 30, 84, 13); g.fillStyle(0x3b464b, 1).fillRoundedRect(p.x - 11, p.y - 94, 7, 74, 4);
      g.fillStyle(0xe8eef0, 1).fillRect(p.x - 15, p.y - 40, 30, 5);
    });
    const V = E.BIKE;
    put(V.x, V.y, () => { const p = f(V.x, V.y); const u = use('BIKE'); moves.bike(g, p.x, p.y, u?.q ?? 0, u?.L); });
    const O = E.BALLS;
    put(O.x, O.y, () => {
      const s = f(O.x + 0.36, O.y - 0.4), b0 = map.spots.YOGABALL!.at, b = f(b0.x, b0.y);
      moves.yogaBall(g, s.x, s.y, 14);
      if (!use('YOGABALL') && !use('BALLPLANK')) moves.yogaBall(g, b.x, b.y, moves.BALL_R); // 有人用的時候跟人一起畫
    });
    const F = E.ROLLERS;
    // 滾筒兩支：熱身時被拿去墊子上用，架子上就少一支
    const rolling = this.using.filter((u) => u.id === 'ROLL').length;
    put(F.x, F.y, () => { for (const [dx, c, c2] of ([[-0.24, 0xe04b3a, 0xf0806f], [0.1, 0x2459b0, 0x5a8ae0]] as const).slice(Math.min(2, rolling))) { const p = at(F.x + dx, F.y - 0.24, 0); g.fillStyle(c, 1).fillRoundedRect(p.x - 9, p.y - 62, 18, 64, 8); g.fillStyle(c2, 1).fillEllipse(p.x, p.y - 58, 16, 8); } });
    // 地墊和草皮的交界：壺鈴架、六角槓、槓片車排成一線
    const W = E.KETTLEBELLS;
    put(W.x, W.y, () => {
      B(W.x - 0.06, W.y - 0.46, W.x + 0.32, W.y + 0.46, 14, STEEL);
      [[0.13, -0.32, C.coral, 14], [0.13, 0, C.yellow, 14], [0.13, 0.32, C.blue, 14], [-0.28, -0.18, 0x20343a, 0], [-0.28, 0.2, 0x20343a, 0]].sort((a, b) => a[0]! + a[1]! - b[0]! - b[1]!).forEach(([dx, dy, c, z]) => { const p = at(W.x + dx!, W.y + dy!, z!); g.lineStyle(4, 0x20343a, 1).strokeCircle(p.x, p.y - 18, 6); g.fillStyle(c!, 1).fillCircle(p.x, p.y - 8, 10); });
    });
    const P = E.PLATES;
    put(P.x + 0.1, P.y, () => {
      B(P.x + 0.02, P.y - 0.62, P.x + 0.36, P.y + 0.62, 7, STEEL);
      for (let i = use('PLATE') ? 1 : 0; i < 5; i++) { const r = 20 - i * 2.2, p = at(P.x + 0.2, P.y - 0.46 + i * 0.23, 8 + r); g.fillStyle(0x0f1416, 1).fillEllipse(p.x + 5, p.y - 3, r * 1.45, r * 2); g.fillStyle(0x2a3338, 1).fillEllipse(p.x, p.y, r * 1.45, r * 2); g.fillStyle(0x93a0a4, 1).fillEllipse(p.x, p.y, r * 0.42, r * 0.56); }
    });
    const H = E.HEXBAR;
    // 有人站在槓中間時，遠的那半畫在人後面、近的那半畫在人前面
    const hexer = use('HEXBAR'), hexUp = hexer ? moves.hexUp(hexer.q) : 0;
    const hexHalf = (near: boolean): void => {
      const y = H.y, x = H.x + 0.28, z = moves.HEX_Z + hexUp;
      const far = at(x, y - 0.62, z), nearP = at(x, y + 0.62, z);
      const hex = [at(x, y - 0.44, z), at(x + 0.32, y - 0.22, z), at(x + 0.32, y + 0.22, z), at(x, y + 0.44, z), at(x - 0.32, y + 0.22, z), at(x - 0.32, y - 0.22, z)];
      if (!near) {
        disc({ x: far.x, y: far.y }, 31, 46, 0x2a3338);
        for (const i of [3, 4, 5]) bar(hex[i]!, hex[(i + 1) % 6]!, 5, 0xe8eef0);
        bar(far, hex[0]!, 5, 0xd7dee0);
        return;
      }
      for (const i of [0, 1, 2]) bar(hex[i]!, hex[i + 1]!, 5, 0xe8eef0);
      bar(hex[3]!, nearP, 5, 0xd7dee0);
      disc({ x: nearP.x, y: nearP.y }, 31, 46, 0x2a3338);
      g.fillStyle(C.blue, 1).fillEllipse(nearP.x, nearP.y, 9, 13);
    };
    put(H.x, H.y, () => hexHalf(false)); put(H.x + 0.6, H.y, () => hexHalf(true));
    // 推雪橇：停在交界旁邊，沿著草皮往裡推
    const sledder = use('SLED'), sx = E.SLED.x, sy = E.SLED.y + (sledder ? moves.sledAt(sledder.q) : 0);
    put(sx, sy, () => {
      for (const d of [-0.24, 0.14]) B(sx + d, sy - 0.38, sx + d + 0.1, sy + 0.4, 9, RED);
      B(sx - 0.2, sy - 0.2, sx + 0.2, sy, 12, STEEL);
      const p = at(sx, sy - 0.12, 20); g.fillStyle(0x20282c, 1).fillEllipse(p.x, p.y + 4, 44, 22); g.fillStyle(0x3f86dd, 1).fillEllipse(p.x, p.y, 44, 22); g.fillStyle(0xe8eef0, 1).fillEllipse(p.x, p.y, 10, 5);
      for (const d of [-0.23, 0.15]) B(sx + d, sy + 0.26, sx + d + 0.08, sy + 0.34, 80, STEEL);
    });
    // 跳箱：沿草皮外側排成一直線，越往裡越高
    const J = E.BOXES;
    [[0x39444a, 0x2a3338, 0x20282c, 58], [0xf0563d, 0xc8432d, 0xb03a26, 51], [0x4f8fea, 0x2f6fd6, 0x2459b0, 43], [0x4fc07a, 0x2f9e5b, 0x268249, 35], [0x4a565c, 0x39444a, 0x2a3338, moves.BOX_TOP]].forEach(([a, b, c, h], i) => {
      const y0 = J.y - 0.46 + i * 0.79;
      put(J.x + 0.1, y0 + 0.39, () => { B(J.x - 0.36, y0, J.x + 0.4, y0 + 0.75, h!, [a!, b!, c!]); this.quad(g, [at(J.x - 0.28, y0 + 0.08, h!), at(J.x + 0.32, y0 + 0.08, h!), at(J.x + 0.32, y0 + 0.67, h!), at(J.x - 0.28, y0 + 0.67, h!)], 0xffffff, 0.1); });
    });
    // 玻璃矮牆：運動區和休息區的交界
    const f0 = map.front;
    for (const x of [2, 6]) put(x - 0.1, f0, () => {
      this.quad(g, [at(x - 0.5, f0, 4), at(x + 0.5, f0, 4), at(x + 0.5, f0, 40), at(x - 0.5, f0, 40)], 0xd6ecee, 0.42);
      this.box(g, x - 0.5, f0 - 0.05, x + 0.5, f0 + 0.05, 5, 0x6b7a80, 0x4a565c, 0x3b464b);
      bar(at(x - 0.5, f0, 41), at(x + 0.5, f0, 41), 5, 0xf4f7f6);
    });
    // 櫃檯
    put(2, f0 + 2, () => {
      this.box(g, 1.72, f0 + 0.55, 2.28, f0 + 3.42, 44, C.counterTop, C.counter, 0x9a6435);
      this.box(g, 1.85, f0 + 1.2, 2.1, f0 + 1.7, 26, 0x2b4148, 0x20343a, 0x1a2c31, 44);
      this.box(g, 1.85, f0 + 2.6, 2.15, f0 + 2.9, 12, C.yellow, 0xd9a520, 0xc4941a, 44);
    });
    // 長椅
    for (const y of [f0 + 1, f0 + 3]) put(5.78, y - 0.4, () => this.box(g, 5.58, y - 0.3, 8.42, y + 0.16, 20, 0xe0ad72, 0xb77b45, 0x9a6435));
    // 盆栽：放在櫃檯前端
    put(2.05, f0 + 3.2, () => { this.box(g, 1.86, f0 + 3.02, 2.14, f0 + 3.3, 16, 0xffffff, 0xe4e2dc, 0xd2cfc7, 44); const p = f(2, f0 + 3.16); for (const [dx, dy, r] of [[-8, -72, 10], [8, -74, 11], [0, -86, 12]] as const) g.fillStyle(dx > 0 ? 0x3f8f5f : 0x58a873, 1).fillCircle(p.x + dx, p.y + dy, r); });

    // 這個項目的器材：沒有人在做的時候球、壺鈴、啞鈴和戰繩放在地上
    if (sim && sim.setNow > 0) for (const b of sim.engine.sheet.bookings) {
      if (b.slot !== sim.slot) continue;
      const { item, member: m } = sim.planOf(b)[sim.stage]!;
      const idle = !sim.people.some((p) => p.booking === b && p.state === 'CLASS' && sim.setOf(p)?.working);
      if (!idle || !sim.people.some((p) => p.booking === b)) continue;
      const q = at(m.x + 0.36, m.y + 0.2, 0);
      if (item === 'BALL') put(m.x + 0.36, m.y + 0.2, () => { g.fillStyle(0x10232a, 0.3).fillEllipse(q.x, q.y + 2, 30, 13); moves.medBall(g, [q.x, q.y - 11]); });
      if (item === 'KETTLEBELL') put(m.x + 0.36, m.y + 0.2, () => moves.kettlebell(g, [q.x, q.y - 26]));
      if (item === 'DUMBBELL' || item === 'CURL') put(m.x + 0.36, m.y + 0.2, () => { for (const d of [-8, 8]) { const y = q.y - 7 + d * 0.6; g.lineStyle(5, 0xd7dee0, 1).lineBetween(q.x - 11, y, q.x + 11, y); g.fillStyle(0x2f6fd6, 1).fillRoundedRect(q.x - 17, y - 7, 9, 14, 3).fillRoundedRect(q.x + 8, y - 7, 9, 14, 3); } });
      if (item === 'ROPE') put(m.x - 0.4, m.y, () => { const w = f(m.x, m.y); for (const n of [-13, 13]) moves.ropeLine(g, moves.axis(w.x, w.y, 'E'), n, null); });
    }
    items.sort((a, b) => a.d - b.d).forEach((i) => i.draw());

    this.pops = this.pops.filter((p) => this.time.now - p.t < 350);
    for (const p of this.pops) { const k = (this.time.now - p.t) / 350; this.top.lineStyle(6 * (1 - k), C.cream, 1 - k).strokeCircle(p.x, p.y, 20 + 50 * k); }
    for (let i = this.used; i < this.labels.length; i++) this.labels[i]!.setVisible(false);
  }

  private placeActor(sim: StudioSim, a: Actor, t: number, put: (x: number, y: number, d: () => void) => void, g: Phaser.GameObjects.Graphics): void {
    const f = this.P.floor;
    const next = a.progress > 0 ? a.path[0] : undefined;
    const x = next ? a.cell.x + (next.x - a.cell.x) * a.progress : a.cell.x;
    const y = next ? a.cell.y + (next.y - a.cell.y) * a.progress : a.cell.y;
    const p = f(x, y);
    if (next) { const q = f(next.x, next.y), o = f(a.cell.x, a.cell.y); if (q.x !== o.x) this.facing.set(a.id, q.x > o.x ? 1 : -1); }
    let dir: 1 | -1 = this.facing.get(a.id) ?? 1;
    let pose: Pose = next ? 'walk' : 'stand';
    let lift = 0;
    let ox = 0, oy = 0; // 離站位多遠（格）
    let move: Move | null = null, q = 0; // 在做哪個動作、做到哪裡
    const phase = a.index * 0.7;
    let beat = t + phase;
    let badge: { text: string; on: boolean } | null = null;
    if (!next && a.role === 'COACH' && a.inPlace && a.booking) { pose = 'coach'; const s = sim.planOf(a.booking)[Math.min(5, a.booking.slot > sim.slot ? 0 : sim.stage)]!; const m = s.mat === undefined ? s.member : map.mats.list[s.mat]!; dir = m.x - m.y <= s.coach.x - s.coach.y ? -1 : 1; }
    if (a.role !== 'COACH') {
      if (!next && a.state === 'SEAT') { pose = 'sit'; lift = 18; dir = a.cell.y === map.front + 1 ? -1 : 1; }
      const st = sim.stationOf(a);
      const info = sim.setOf(a);
      if (!next && a.state === 'CLASS' && sim.stage < 6) {
        dir = 1;
        const sec = sim.tick / 20 + phase;
        if (st.mat !== undefined) {
          const m = map.mats.list[st.mat]!;
          ox = m.x - a.cell.x; oy = m.y - a.cell.y;
          move = st.item === 'CORE' ? (sim.stageProgress < PLANK_UNTIL ? 'PLANK' : 'CORE') : sim.rollingNow(a) ? 'ROLL' : 'STRETCH';
          q = (sec / moves.MOVES[move].sec) % 1;
        } else if (info?.working) {
          const to = st.at ?? st.member;
          ox = to.x - a.cell.x; oy = to.y - a.cell.y;
          if (st.item === 'LUNGE' || st.item === 'WARM' || st.item === 'CORE') { pose = 'lunge'; beat = (setK(info.progress) * Math.PI * 2) / 3.2; }
          else { move = st.item; const m = moves.MOVES[move]; q = m.loop ? (sec / m.sec) % 1 : setK(info.progress); }
        } else if (info) {
          pose = 'rest';
          if (st.item === 'PULLDOWN') ox = 0.5; // 休息時站在椅子旁邊
        }
      }
      if (info && sim.turnNow >= 0) badge = info.working ? { text: `${info.set}`, on: true } : { text: '休', on: false };
    }
    const look = a.role === 'COACH' ? coachLook(a.index) : lookOf(a.look);
    // 慢慢移過去，不要瞬間跳
    const o = this.off.get(a.id) ?? { x: 0, y: 0 };
    o.x += (ox - o.x) * this.glide; o.y += (oy - o.y) * this.glide;
    if (Math.abs(o.x) + Math.abs(o.y) > 0.01) this.off.set(a.id, o); else { this.off.delete(a.id); o.x = o.y = 0; }
    // 還沒走到器材上就先用走的
    if (move && Math.hypot(ox - o.x, oy - o.y) > 0.1) { move = null; pose = 'walk'; }
    const gx = x + o.x, gy = y + o.y;
    { const c = f(gx, gy + (move === 'SLED' ? moves.sledAt(q) : 0)); p.x = c.x; p.y = c.y; }
    if (move) {
      const spot = sim.stationOf(a as Person);
      this.placeMove(move, spot.mat === undefined ? spot.at ?? spot.member : { x: gx, y: gy }, q, look, a.role === 'COACH' ? 0 : sim.rackOf(a.booking), put, g);
    } else put(gx + 0.02, gy, () => drawPerson(g, p.x, p.y - lift, look, pose, beat, dir));

    const b = sim.bubbleOf(a);
    const head = p.y - lift - (move === 'BOX' ? moves.boxRise(q) : 0) - 100;
    if (b) {
      const bob = Math.sin(t * 5) * 4;
      const u = this.big;
      const by = head - 26 * u + bob;
      const col = b === 'TIP' ? C.yellow : b === 'GREET' ? C.coral : C.blue;
      const tg = this.top;
      tg.fillStyle(C.ink, 0.25).fillCircle(p.x + 2, by + 4, 31 * u);
      tg.fillStyle(C.cream, 1).fillCircle(p.x, by, 31 * u).fillTriangle(p.x - 10 * u, by + 26 * u, p.x + 10 * u, by + 26 * u, p.x, by + 42 * u);
      tg.fillStyle(col, 1).fillCircle(p.x, by, 25 * u);
      this.label(p.x, by, b === 'TIP' ? '!' : b === 'GREET' ? '新' : '累', Math.round(34 * u), b === 'TIP' ? '#17343a' : '#ffffff');
      this.hits.push({ a, x: p.x, y: by + 10, r: 82 * u, hot: true });
    }
    if (badge && !b) { // 頭上的圓牌：在做的人寫第幾組，休息的人寫「休」
      const u = this.big, r = 20 * u, by = head - 24 * u, tg = this.top;
      tg.fillStyle(C.ink, 0.25).fillCircle(p.x + 1, by + 3, r + 3);
      tg.fillStyle(badge.on ? C.cream : C.ink, 1).fillCircle(p.x, by, r + 3);
      tg.fillStyle(badge.on ? C.coral : 0xdfe6e4, 1).fillCircle(p.x, by, r);
      this.label(p.x, by, badge.text, Math.round((badge.on ? 30 : 25) * u), badge.on ? '#ffffff' : '#17343a');
    }
    this.hits.push({ a, x: p.x, y: p.y - 45, r: 60 * this.big, hot: false });
  }

  /** 器材檢視：一位學員在器材的位置，用真人的速度重複做同一個動作。 */
  private placeDemo(m: GearMove, put: (x: number, y: number, d: () => void) => void, g: Phaser.GameObjects.Graphics): void {
    this.placeMove(m.id, m, (this.demoTime / moves.MOVES[m.id].sec) % 1, DEMO_LOOK, 0, put, g);
  }
  /** 一個人在 c 這個位置做一個動作，上課和器材檢視都走這裡。 */
  private placeMove(id: Move, c: Cell, q: number, L: Look, rack: number, put: (x: number, y: number, d: () => void) => void, g: Phaser.GameObjects.Graphics): void {
    this.using.push({ id, q, L, rack });
    if (id === 'BIKE') return; // 人跟車一起畫，踏板和把手才會一前一後
    const y = c.y + (id === 'SLED' ? moves.sledAt(q) : 0), p = this.P.floor(c.x, y);
    const up = id === 'BOX' ? E.BOXES.x + 0.13 - c.x : ['ROLL', 'STRETCH', 'PLANK', 'CORE'].includes(id) ? 0.3 : 0.03; // 跳箱的人畫在箱子前面
    put(c.x + up, y, () => moves.drawMove(g, p.x, p.y, L, id, q));
  }
}
const FONT = '-apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';

export function createGame(parent: HTMLElement, hooks: WorldHooks): Phaser.Game {
  const P = makeProjection('iso');
  const game = new Phaser.Game({
    type: (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ ?? Phaser.AUTO,
    parent, width: P.gameW, height: P.gameH, backgroundColor: '#17343a',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    input: { activePointers: 2 }, render: { antialias: true, roundPixels: false }, banner: false, audio: { noAudio: true }, scene: [],
  });
  game.scene.add('world', WorldScene, true, { hooks });
  return game;
}
