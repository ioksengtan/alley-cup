import type Phaser from 'phaser';
import type { Move } from '../domain/gear';
import { limb, shade, type Look } from './figures';

/**
 * 每個器材動作的骨架和畫法，上課和器材檢視共用。
 * 每個動作給臀、肩、手、腳的立體位置，膝蓋和手肘照固定長度算，再投影到畫面上，手腳就不會忽長忽短。
 * 座標是「身體的」：dx 往前、h 離地高度、w 左右（正的靠近畫面）；場地一格是 64。
 */
type G = Phaser.GameObjects.Graphics;
type V = readonly [number, number];
type P3 = readonly [dx: number, h: number, w: number];
export type Facing = 'N' | 'E' | 'S' | 'W';
const DIR: Record<Facing, { f: V; n: V }> = {
  N: { f: [1, -0.5], n: [1, 0.5] }, // 朝大窗，看到的是背側
  E: { f: [1, 0.5], n: [-1, 0.5] }, // 朝草皮外側
  S: { f: [-1, 0.5], n: [1, 0.5] }, // 朝大門
  W: { f: [-1, -0.5], n: [-1, 0.5] }, // 朝鏡子牆
};
export type At = ((dx: number, h: number, w?: number) => V) & { d: Facing };
export const axis = (x: number, y: number, d: Facing): At => {
  const { f, n } = DIR[d];
  return Object.assign((dx: number, h: number, w = 0): V => [x + dx * f[0] + w * n[0], y + dx * f[1] + w * n[1] - h], { d });
};
export const seg = (g: G, a: V, b: V, w: number, c: number): void => limb(g, a[0], a[1], b[0], b[1], w, c);
const line = (g: G, a: V, b: V, w: number, c: number): void => { g.lineStyle(w, c, 1).lineBetween(a[0], a[1], b[0], b[1]); };
const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
const mix3 = (a: P3, b: P3, k: number): P3 => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
const clamp = (v: number): number => Math.max(0, Math.min(1, v));
/** 慢慢起步、慢慢停。 */
const ease = (v: number): number => 0.5 - 0.5 * Math.cos(Math.PI * clamp(v));
/** 一下動作：a 之前從 0 到 1，停到 b，再到 c 回到 0，剩下的時間站穩。 */
const rep = (q: number, a: number, b: number, c: number): number => (q < b ? ease(q / a) : 1 - ease((q - b) / (c - b)));
const wave = (q: number): number => 0.5 - 0.5 * Math.cos(q * Math.PI * 2);

/** 檢查用：手腳被拉得比實際長多少，1 是剛好伸直。 */
export const strain = new Map<string, number>();
let label = '';
/** 兩節手腳中間的關節。pole 是往哪邊彎。 */
function joint(a: P3, b: P3, l1: number, l2: number, pole: P3, part: string): P3 {
  const v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const, full = Math.hypot(...v) || 0.01;
  strain.set(`${label} ${part}`, Math.max(strain.get(`${label} ${part}`) ?? 0, full / (l1 + l2)));
  const d = Math.min(full, l1 + l2 - 0.01), u = [v[0] / full, v[1] / full, v[2] / full] as const;
  const k = Math.max(-l1, Math.min(l1, (l1 * l1 - l2 * l2 + d * d) / (2 * d))), r = Math.sqrt(Math.max(0, l1 * l1 - k * k));
  const dot = pole[0] * u[0] + pole[1] * u[1] + pole[2] * u[2], o = [pole[0] - u[0] * dot, pole[1] - u[1] * dot, pole[2] - u[2] * dot] as const, m = Math.hypot(...o) || 1;
  const s = full > l1 + l2 ? full / (l1 + l2) : 1; // 拉太長時平均分給兩節
  return [a[0] + u[0] * k * s + (o[0] / m) * r, a[1] + u[1] * k * s + (o[1] / m) * r, a[2] + u[2] * k * s + (o[2] / m) * r];
}

const THIGH = 15, SHIN = 14, UPPER = 17, FORE = 16;
/** 腳：腳踝的位置，pitch 是腳尖抬高的角度（弧度）。 */
type Foot = readonly [dx: number, h: number, w?: number, pitch?: number];
export interface Rig {
  hip: V; sh: V;
  /** 近、遠兩隻。w 沒寫就用站的寬度。 */
  foot: readonly [Foot, Foot];
  hand: readonly [P3, P3];
  knee?: P3; elbow?: P3;
  /** 近的肩膀比遠的往前多少（轉身）。 */
  twist?: number;
  /** 頭相對肩膀的方向，預設在身體的延長線上。 */
  neck?: V;
  /** 頭往後仰的弧度，躺平是 π/2；負的是低頭。face 是臉朝前（1）或朝後（-1）。 */
  tilt?: number; face?: 1 | -1;
  wide?: number; hips?: number; stance?: number;
  shadow?: number;
  /** 畫在身體後面、和畫在身體與近手之間的東西。 */
  behind?: () => void; held?: () => void;
  thigh?: number; shin?: number;
  /** 褲頭露出多少（0–1），趴著的時候少一點。 */
  waist?: number;
}

/** 把幾個圓包成一塊（身體用）。 */
function blob(g: G, cs: readonly (readonly [V, number])[], c: number): void {
  const pts: [number, number][] = [];
  for (const [p, r] of cs) for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; pts.push([p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r]); }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: V, a: V, b: V): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]): [number, number][] => { const h: [number, number][] = []; for (const p of list) { while (h.length > 1 && cross(h[h.length - 2]!, h[h.length - 1]!, p) <= 0) h.pop(); h.push(p); } h.pop(); return h; };
  const hull = [...half(pts), ...half([...pts].reverse())];
  g.fillStyle(c, 1).fillPoints(hull.map(([x, y]) => ({ x, y })) as Phaser.Geom.Point[], true);
}

export function rig(g: G, at: At, L: Look, r: Rig): void {
  const w = r.wide ?? 10, hw = r.hips ?? 6, st = r.stance ?? hw + 3, tw = r.twist ?? 0;
  const pt = (p: P3): V => at(p[0], p[1], p[2]);
  const side = (i: 0 | 1): 1 | -1 => (i ? -1 : 1);
  const dark: Look = { ...L, pants: shade(L.pants, 0.8), shirt: shade(L.shirt, 0.8), skin: shade(L.skin, 0.88) };
  const hipAt = (i: 0 | 1): P3 => [r.hip[0], r.hip[1], side(i) * hw], shAt = (i: 0 | 1): P3 => [r.sh[0] + side(i) * tw, r.sh[1], side(i) * w];
  const leg = (i: 0 | 1, c: Look): void => {
    const [dx, h, fw, pitch = 0] = r.foot[i], s = side(i), a = hipAt(i), b: P3 = [dx, h, fw ?? s * st];
    const kp = r.knee ?? [1, 0.2, 0.3], k = joint(a, b, r.thigh ?? THIGH, r.shin ?? SHIN, [kp[0], kp[1], kp[2] * s], i ? '遠腳' : '近腳');
    seg(g, pt(a), pt(k), 13.5, c.pants); seg(g, pt(k), pt(b), 11, c.pants);
    const co = Math.cos(pitch), si = Math.sin(pitch), toe: P3 = [b[0] + co * 9 - si * 1, b[1] + si * 9 - 1 * co, b[2]], heel: P3 = [b[0] - co * 2 + si * 1, b[1] - si * 2 - 1 * co, b[2]];
    seg(g, pt(heel), pt(toe), 9.5, i ? 0xd8d3c6 : 0xf8f4ea);
  };
  const arm = (i: 0 | 1, c: Look): void => {
    const s = side(i), a = shAt(i), b = r.hand[i], ep = r.elbow ?? [-1, -0.7, 0.6], k = joint(a, b, UPPER, FORE, [ep[0], ep[1], ep[2] * s], i ? '遠手' : '近手');
    seg(g, pt(a), pt(k), 10.5, shade(c.shirt, 0.93)); seg(g, pt(k), pt(b), 8.5, c.skin); const h = pt(b); g.fillStyle(c.skin, 1).fillCircle(h[0], h[1], 5.6);
  };
  if (r.shadow !== 0) { const p = at((r.hip[0] + r.sh[0]) / 2, 0), s = r.shadow ?? 58; g.fillStyle(0x10232a, 0.28).fillEllipse(p[0], p[1], s, s * 0.42); }
  leg(1, dark); arm(1, dark);
  r.behind?.();
  // 骨盆和上身：兩邊肩膀、兩邊臀部包起來，轉身和前傾才看得出來
  const lift = (p: P3, k: number): V => pt([mix(p[0], (r.hip[0] + r.sh[0]) / 2, k), mix(p[1], (r.hip[1] + r.sh[1]) / 2, k), p[2]]);
  blob(g, [[pt(hipAt(1)), 8.8], [pt(hipAt(0)), 9.5]], L.pants);
  blob(g, [[lift(hipAt(1), r.waist ?? 0.22), r.waist === undefined ? 8.8 : 9.6], [lift(hipAt(0), r.waist ?? 0.3), 8.6], [pt(shAt(1)), 8.5], [pt(shAt(0)), 8.5]], L.shirt);
  leg(0, L);
  const nk = r.neck ?? [(r.sh[0] - r.hip[0]) * 0.3, 21];
  const hd = at(r.sh[0] + nk[0], r.sh[1] + nk[1]), s0 = at(r.sh[0] + nk[0] * 0.2, r.sh[1] + nk[1] * 0.2);
  seg(g, s0, hd, 10, shade(L.skin, 0.9));
  const fwd = Math.sign(DIR[at.d].f[0]) * (r.face ?? 1);
  head(g, hd[0], hd[1], L, fwd, r.tilt ?? 0, (at.d === 'N' || at.d === 'W') && (r.face ?? 1) === 1);
  r.held?.();
  arm(0, L);
}

/** 頭。dir 是臉朝右（1）或左（-1），tilt 是往後仰的弧度，away 是背對畫面（只看得到側臉）。 */
export function head(g: G, hx: number, hy: number, L: Look, dir: number, tilt = 0, away = false): void {
  const c = Math.cos(tilt), n = Math.sin(tilt);
  // 先當成臉朝右、往後仰是逆時針，最後再左右翻
  const q = (x: number, y: number): V => [hx + dir * (x * c + y * n), hy - x * n + y * c];
  const dot = (x: number, y: number, r: number, col: number): void => { const [a, b] = q(x, y); g.fillStyle(col, 1).fillCircle(a, b, r); };
  if (L.style === 1) dot(-16, 0, 8.5, L.hair);
  if (L.style === 2) { dot(-9, 6, 13, L.hair); dot(-12, -2, 11, L.hair); }
  g.fillStyle(L.skin, 1).fillCircle(hx, hy, 17);
  const top = -Math.PI / 2 - dir * tilt; // 頭頂的方向
  g.fillStyle(L.hair, 1).slice(q(0, -1)[0], q(0, -1)[1], 18.5, top - Math.PI / 2, top + Math.PI / 2, false).fillPath();
  if (away) { dot(-6, 0, 12.8, L.hair); dot(5, 4, 3.6, shade(L.skin, 0.92)); } else dot(-9, -3, 9, L.hair);
  if (L.style === 3) dot(-2, -20, 8, L.hair);
  if (!away) dot(5, 2, 2.4, 0x2b2321);
  dot(away ? 13.5 : 12, 2, away ? 2.1 : 2.4, 0x2b2321);
}

const dumbbell = (g: G, at: At, p: P3): void => {
  // 手柄沿著身體左右的方向
  const e = (w: number): V => at(p[0], p[1], p[2] + w);
  line(g, e(-12), e(12), 5, 0xd7dee0);
  for (const w of [-10, 10]) { line(g, e(w - 3.6), e(w + 3.6), 16, 0x1c478f); line(g, e(w - 3.6), e(w + 2), 13, 0x2f6fd6); }
};

/** 深蹲：槓在背上，屁股往後坐下去再站起來，槓一直在腳掌正上方。 */
function squat(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.44, 0.48, 0.86);
  const hip: V = [mix(0, -14, k), mix(32, 17.5, k)], sh: V = [mix(3, 9, k), mix(66, 44.5, k)], b: V = [sh[0] - 8, sh[1] + 2];
  const disc = (w: number): void => { const [px, py] = at(b[0], b[1], w); g.fillStyle(0x20282c, 1).fillEllipse(px + 4, py - 3, 24, 48); g.fillStyle(0x2f9e5b, 1).fillEllipse(px, py, 24, 48); g.fillStyle(0xffc93c, 1).fillEllipse(px - 5, py + 2.5, 19, 34); g.fillStyle(0xe8eef0, 1).fillEllipse(px - 7, py + 3.5, 7, 9); };
  disc(-58); line(g, at(b[0], b[1], -66), at(b[0], b[1], 0), 6, 0xd7dee0);
  rig(g, at, L, {
    hip, sh, foot: [[2, 4], [2, 4]], stance: 14, hips: 7, wide: 11, knee: [1, 0.2, 0.55],
    hand: [[b[0], b[1], 25], [b[0], b[1], -25]], elbow: [-0.7, -1, 0.1], neck: [4, 20.5],
  });
  line(g, at(b[0], b[1], 20), at(b[0], b[1], 66), 6, 0xd7dee0);
  { const h = at(b[0], b[1], 25); g.fillStyle(L.skin, 1).fillCircle(h[0], h[1], 5.6); }
  disc(56);
}

/** 啞鈴推舉：從肩膀旁邊推到頭上，兩手微微往中間靠。 */
function press(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.4, 0.46, 0.88), h = mix(68, 95, k), w = mix(26, 20, k);
  dumbbell(g, at, [3, h + 1, -w]);
  rig(g, at, L, { hip: [0, 32], sh: [-1, 65.5], foot: [[1, 4], [1, 4]], stance: 11, wide: 11, hand: [[3, h, w], [3, h, -w]], elbow: [0.35, -1, 0.7], neck: [1, 21] });
  dumbbell(g, at, [3, h + 1, w]);
  const p = at(3, h, w); g.fillStyle(L.skin, 1).fillCircle(p[0], p[1], 5);
}

/** 滑輪架的椅子：人面對滑輪架坐著，大腿壓在墊子下面。站位和 PULL_AT 對齊。 */
export function pullSeat(g: G, x: number, y: number): void {
  const at = axis(x, y, 'N');
  line(g, at(-2, 0), at(-2, 15), 8, 0x2a3338);
  blob(g, [[at(-12, 15, -8), 5], [at(-12, 15, 8), 5], [at(9, 15, -8), 5], [at(9, 15, 8), 5]], 0x20282c);
  blob(g, [[at(-12, 18, -8), 5], [at(-12, 18, 8), 5], [at(9, 18, -8), 5], [at(9, 18, 8), 5]], 0x3b464b);
}
/** 壓住大腿的墊子，畫在人的前面。 */
export function pullPad(g: G, x: number, y: number): void {
  const at = axis(x, y, 'N');
  line(g, at(19, 0), at(19, 37), 6, 0x2a3338); line(g, at(19, 37), at(11, 38), 6, 0x2a3338);
  seg(g, at(11, 39, -14), at(11, 39, 14), 10, 0x20282c); const e = at(11, 39, 15); g.fillStyle(0x59676d, 1).fillEllipse(e[0], e[1], 6, 9);
}
/** 滑輪下拉的橫桿和鋼索；沒有人用時停在上面。 */
function pullBar(g: G, at: At, h: number, dx: number, part: 'far' | 'near' | 'all'): void {
  const c = at(dx, h + 1);
  if (part !== 'near') { line(g, at(9, 121), c, 2.5, 0x59676d); line(g, at(dx, h, -27), at(dx, h, part === 'all' ? 27 : 8), 5.5, 0xf0563d); line(g, at(dx, h, -27), at(dx - 1, h - 5, -32), 5.5, 0xf0563d); }
  if (part !== 'far') { line(g, at(dx, h, part === 'all' ? 0 : 8), at(dx, h, 27), 5.5, 0xf0563d); line(g, at(dx, h, 27), at(dx - 1, h - 5, 32), 5.5, 0xf0563d); }
}
export const pullIdle = (g: G, x: number, y: number): void => pullBar(g, axis(x, y, 'N'), 92, 9, 'all');
/** 滑輪下拉到哪裡（0–1），配重跟著升降。 */
export const pullDown = (q: number): number => rep(q, 0.38, 0.45, 0.9);
function pulldown(g: G, at: At, L: Look, q: number): void {
  const k = pullDown(q), h = mix(87, 63, k), dx = mix(9, 7, k);
  pullBar(g, at, h, dx, 'far');
  rig(g, at, L, {
    hip: [-3, 27], sh: [mix(-3, -8, k), 60.5], foot: [[13, 4], [13, 4]], stance: 9, knee: [0.6, 1, 0.1], wide: 11, shadow: 0,
    hand: [[dx, h, 22], [dx, h, -22]], elbow: [-0.35, -1, 0.7], neck: [mix(2, 1, k), 21], tilt: mix(0.18, 0.05, k),
  });
  pullBar(g, at, h, dx, 'near');
  const p = at(dx, h, 22); g.fillStyle(L.skin, 1).fillCircle(p[0], p[1], 5.6);
}

/** 壺鈴。[x, y] 是握把，dir 是壺身垂向哪邊。 */
export function kettlebell(g: G, [x, y]: V, dir: V = [0, 1]): void {
  const l = Math.hypot(dir[0], dir[1]) || 1, ux = dir[0] / l, uy = dir[1] / l;
  g.lineStyle(4.5, 0x20343a, 1).strokeCircle(x + ux * 4, y + uy * 4, 6.5);
  g.fillStyle(0x20343a, 1).fillCircle(x + ux * 16, y + uy * 16, 11.5);
  g.fillStyle(0x3d5760, 1).fillCircle(x + ux * 16 - 3, y + uy * 16 - 4, 3);
}
/** 壺鈴擺盪：屁股往後推、壺鈴擺到兩腿間，再夾臀站直把它甩到胸前。手一直是直的。 */
function swing(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.4, 0.46, 0.92), a = mix(-2.12, -0.08, k);
  const sh: V = [mix(13, -2, k), mix(50, 66, k)], hd: V = [sh[0] + Math.cos(a) * 31, sh[1] + Math.sin(a) * 31];
  const p = at(hd[0], hd[1]), far = at(hd[0] + Math.cos(a) * 10, hd[1] + Math.sin(a) * 10);
  const bell = (): void => kettlebell(g, p, [far[0] - p[0], far[1] - p[1]]);
  const low = hd[0] < 6; // 擺到腿後面時，壺鈴被近的那隻腳擋住
  rig(g, at, L, {
    hip: [mix(-12, 2, k), mix(26, 32, k)], sh, foot: [[1, 4], [1, 4]], stance: 15, hips: 7, knee: [1, 0.1, 0.4],
    hand: [[hd[0], hd[1], 3], [hd[0], hd[1], -3]], elbow: [0, -1, 1], neck: [mix(9, 1, k), mix(18, 21, k)], tilt: mix(-0.3, 0, k),
    ...(low ? { behind: bell } : { held: bell }),
  });
}

export function medBall(g: G, [x, y]: V, squash = 0): void {
  g.fillStyle(0x20343a, 1).fillEllipse(x, y + squash * 3, 29 + squash * 7, 29 - squash * 8);
  g.lineStyle(3.5, 0xffc93c, 1).beginPath().arc(x, y + squash * 3, 8.5, -2.4, 0.4, false).strokePath();
}
/** 藥球砸地：蹲下抱球、踮腳舉過頭、整個人往下砸，球彈一下再接起來。 */
function slam(g: G, at: At, L: Look, q: number): void {
  const k = q < 0.46 ? ease(q / 0.4) : 1 - clamp((q - 0.46) / 0.16) ** 1.6; // 0 蹲低、1 舉到最高
  const hip: V = [mix(-14, 2, k), mix(19, 34, k)], sh: V = [mix(10, -1, k), mix(43, 68, k)];
  const a = mix(-1.12, 1.42, k), len = mix(27, 32, k), hd: V = [sh[0] + Math.cos(a) * len, sh[1] + Math.sin(a) * len];
  // 手放開以後，球比手先到地上，彈起來一點再停住
  const FREE = 0.55, HIT = 0.61, top = { dx: 27, h: 62 };
  let b: V = [hd[0] + Math.cos(a) * 6, Math.max(14, hd[1] + Math.sin(a) * 6)], sq = 0;
  if (q >= FREE && q < HIT) { const u = (q - FREE) / (HIT - FREE); b = [mix(top.dx, 24, u), mix(top.h, 14, u * u)]; }
  else if (q >= HIT) { const u = clamp((q - HIT) / 0.22); b = [mix(24, 21, u), 14 + 13 * 4 * u * (1 - u)]; sq = Math.max(0, 1 - (q - HIT) / 0.03); }
  const s = at(b[0], 0), big = 1 - Math.min(0.55, b[1] / 160);
  g.fillStyle(0x10232a, 0.26).fillEllipse(s[0], s[1], 34 * big, 15 * big);
  const heel = -0.45 * clamp((k - 0.7) / 0.3);
  rig(g, at, L, {
    hip, sh, foot: [[1, 4 - heel * 6, undefined, heel], [1, 4 - heel * 6, undefined, heel]], stance: 14, hips: 7, wide: 11, knee: [1, 0.2, 0.5],
    hand: [[hd[0], hd[1], 11], [hd[0], hd[1], -11]], elbow: [-0.2, -0.6, 1], neck: [mix(8, 0, k), mix(18.5, 21, k)], tilt: mix(-0.35, 0.22, k),
    held: () => medBall(g, at(b[0], b[1]), sq),
  });
}

/** 走路的腳：dist 是走了多遠，腳踩在地上時不會滑。L 是一步多長、mid 是腳在身體前後的中間點。 */
function stepFoot(dist: number, half: number, step: number, mid: number, up: number): Foot {
  const u = (((dist / (2 * step) + half) % 1) + 1) % 1;
  if (u < 0.5) return [mid + step / 2 - step * (u / 0.5), 4, undefined, u > 0.36 ? -0.9 * ((u - 0.36) / 0.14) : 0];
  const v = (u - 0.5) / 0.5;
  return [mid - step / 2 + step * ease(v), 4 + Math.sin(v * Math.PI) * up, undefined, -0.9 * (1 - v)];
}
/** 推雪橇每一組推多遠（格）；頭尾都停在原位。前半推出去，後半倒退拉回來。 */
export const SLED_RUN = 1.7;
export const sledAt = (q: number): number => -SLED_RUN * rep(q, 0.48, 0.52, 0.98);
/** 推雪橇：身體往前壓、手臂打直，兩腳輪流往後蹬；拉回來時站高一點、倒退走。 */
function push(g: G, at: At, L: Look, q: number): void {
  const dist = -sledAt(q) * 64, m = ease((q - 0.44) / 0.12) * (1 - ease((q - 0.9) / 0.1)); // 0 往前推、1 往後拉
  const step = mix(30, 22, m), mid = mix(-13, 3, m), bob = Math.abs(Math.sin((dist / (2 * step)) * Math.PI * 2)) * 1.5;
  rig(g, at, L, {
    hip: [mix(-11, 3, m), mix(26, 30.5, m) + bob], sh: [mix(13, 12, m), mix(50, 63, m) + bob], foot: [stepFoot(dist, 0, step, mid, 8), stepFoot(dist, 0.5, step, mid, 8)], stance: 7,
    hand: [[44, 58, 11], [44, 58, -13]], elbow: [-0.2, -1, 0.5], neck: [mix(12, 4, m), mix(17, 21, m)], tilt: mix(-0.05, 0, m),
  });
}

/** 跳箱：在箱子前面多遠起跳、箱子多高。 */
export const BOX_FROM = 46, BOX_TOP = 28;
/** 這一刻腳底離地多高，頭上的牌子跟著走。 */
export function boxRise(q: number): number { return q < 0.3 ? 0 : q < 0.46 ? hopH((q - 0.3) / 0.16) : q < 0.7 ? BOX_TOP : BOX_TOP * (1 - ease((q - 0.7) / 0.2)); }
const hopH = (u: number): number => BOX_TOP * u + 4 * 17 * u * (1 - u);
/** 跳箱：下蹲擺手、跳起收腿、落在箱子上屈膝緩衝，站直，再一腳一腳往後踩下來。 */
function boxJump(g: G, at: At, L: Look, q: number): void {
  const stand: V[] = [[0, 32], [0, 66]], deep: V[] = [[-13, 19], [9, 45]], tall: V[] = [[4, 34], [7, 68]];
  let base = 0, up = 0, crouch = 0, reach = 0, air = 0; // crouch 0–1，reach 是手往前上擺多少（-1 往後）
  let foot: [Foot, Foot] = [[0, 4], [0, 4]];
  if (q < 0.2) { crouch = ease((q - 0.03) / 0.15); reach = -crouch; }
  else if (q < 0.3) { const u = ease((q - 0.2) / 0.1); crouch = 1 - u; reach = -1 + 2 * u; const p = -0.9 * u; foot = [[0, 4 + 5 * u, undefined, p], [0, 4 + 5 * u, undefined, p]]; }
  else if (q < 0.46) { const u = (q - 0.3) / 0.16; base = BOX_FROM * u; up = hopH(u); air = Math.sin(u * Math.PI); crouch = 0.75 * ease((u - 0.15) / 0.85); reach = 1; }
  else if (q < 0.7) { base = BOX_FROM; up = BOX_TOP; const u = q - 0.46; crouch = u < 0.05 ? 0.75 + 0.2 * ease(u / 0.05) : 0.95 * (1 - ease((u - 0.05) / 0.14)); reach = 1 - ease(u / 0.17); }
  else {
    // 先近的腳往後踩到地上，再把遠的腳收下來
    const a = ease((q - 0.7) / 0.13), b = ease((q - 0.81) / 0.13), m = (a + b) / 2;
    base = BOX_FROM * (1 - m); up = 0;
    const down = (v: number): Foot => [BOX_FROM * (1 - v) - base, 4 + BOX_TOP * (1 - v) + Math.sin(v * Math.PI) * 7, undefined, -0.5 * Math.sin(v * Math.PI)];
    foot = [down(a), down(b)];
    const hipH = mix(BOX_TOP + 32, 32, ease((q - 0.7) / 0.2));
    rig(g, shift(at, base), L, { hip: [-2 * Math.sin(m * Math.PI), hipH], sh: [3 * Math.sin(m * Math.PI), hipH + 34], foot, stance: 9, thigh: 16, shin: 15.2, hand: [[6, hipH + 3, 17], [6, hipH + 3, -17]], neck: [2, 20.5], tilt: -0.25 * Math.sin(m * Math.PI), shadow: 46 });
    return;
  }
  const pick = (i: 0 | 1): V => { const lo = deep[i]!, hi = reach > 0 && q < 0.3 ? tall[i]! : stand[i]!; return [mix(hi[0], lo[0], crouch), mix(hi[1], lo[1], crouch) + up]; };
  const hip = pick(0), sh = pick(1);
  if (air) foot = [[-4 * air, 4 + up + 9 * air, undefined, -0.35 * air], [-6 * air, 4 + up + 9 * air, undefined, -0.35 * air]];
  else if (up) foot = [[0, 4 + up], [0, 4 + up]];
  const back: P3 = [sh[0] - 25, sh[1] - 17, 15], side: P3 = [sh[0] + 5, sh[1] - 31, 16], fore: P3 = [sh[0] + 26, sh[1] + 10, 12];
  const h = reach < 0 ? mix3(side, back, -reach) : mix3(side, fore, reach);
  if (air) { const p = at(base, base > BOX_FROM * 0.45 ? BOX_TOP : 0); g.fillStyle(0x10232a, 0.22).fillEllipse(p[0], p[1], 40, 17); }
  rig(g, shift(at, base), L, { hip, sh, foot, stance: 10, knee: [1, 0.4, 0.35], hand: [h, [h[0], h[1], -h[2]]], elbow: [-1, -0.5, 0.5], neck: [mix(2, 7, crouch), mix(21, 19, crouch)], tilt: mix(0, -0.2, crouch), shadow: air || up ? 0 : 54 });
}
const shift = (at: At, d: number): At => Object.assign((dx: number, h: number, w = 0): V => at(dx + d, h, w), { d: at.d });

/** 戰繩的一條：從手上一路波浪到固定的那頭。t 是 null 時是放在地上。 */
export function ropeLine(g: G, at: At, w: number, q: number | null, hand?: V, ph = 0): void {
  const END = 118;
  g.lineStyle(6, 0x20282c, 1);
  const [x0, h0] = hand ?? [16, 0];
  let a = at(x0, h0 + 1, w);
  for (let i = 1; i <= 26; i++) {
    const k = i / 26, ww = w * (1 - k * 0.72), dx = x0 + (END - x0) * k;
    const h = q === null ? 3 : 3 + h0 * (1 - Math.min(1, k * 2.1)) ** 1.7 + (0.5 + 0.5 * Math.sin(q * Math.PI * 2 + ph - k * 13)) * 19 * (1 - k) ** 0.8 * Math.min(1, k * 4.5);
    const b = at(dx, h, ww + (q === null ? Math.sin(i * 1.1 + w) * 2.5 : 0));
    g.lineBetween(a[0], a[1], b[0], b[1]);
    g.fillStyle(0x20282c, 1).fillCircle(b[0], b[1], 3);
    a = b;
  }
  const e = at(END + 2, 3); g.fillStyle(0xf0563d, 1).fillEllipse(e[0], e[1], 13, 9);
}
/** 甩戰繩：半蹲站穩，兩手一上一下，身體跟著微微起伏。 */
function rope(g: G, at: At, L: Look, q: number): void {
  const s = Math.sin(q * Math.PI * 2), y = Math.abs(s) * 1.2;
  const n: P3 = [27, 43 + 13 * s, 12], f: P3 = [27, 43 - 13 * s, -12];
  ropeLine(g, at, -12, q, [f[0], f[1]], Math.PI);
  rig(g, at, L, { hip: [-10, 23.5 + y], sh: [8, 53 + y], foot: [[0, 4], [0, 4]], stance: 15, hips: 7, wide: 11, twist: 2.5 * s, knee: [1, 0.2, 0.5], hand: [n, f], elbow: [-0.6, -1, 0.5], neck: [6, 20] });
  ropeLine(g, at, 12, q, [n[0], n[1]], 0);
  const h = at(...n); g.fillStyle(L.skin, 1).fillCircle(h[0], h[1], 5.6);
}

/** 核心：登山者。手撐直、身體一直線，兩膝輪流收到胸口。 */
function plank(g: G, at: At, L: Look, q: number): void {
  const v = Math.sin(q * Math.PI * 2);
  const foot = (s: number): Foot => { const f = clamp(s) ** 0.75; return [mix(-38, -7, f), 5 + 5 * f + 5 * Math.sin(f * Math.PI), undefined, mix(-1.15, -0.5, f)]; };
  const b = Math.abs(v) * 2;
  rig(g, at, L, {
    hip: [-13, 21 + b], sh: [19, 35 + b * 0.4], foot: [foot(v), foot(-v)], thigh: 16, shin: 15.5, stance: 8, hips: 7, wide: 11, knee: [1, -0.5, 0.25],
    hand: [[22, 3, 13], [22, 3, -13]], elbow: [-1, 0, 0.3], neck: [18, 11], tilt: -0.55, shadow: 0,
  });
}
/** 平板式：前臂撐地，肩膀在手肘正上方，頭到腳跟一直線。撐住時只有呼吸的起伏，後段開始微微發抖。 */
function forearmPlank(g: G, at: At, L: Look, q: number): void {
  const b = Math.sin(q * Math.PI * 4) * 0.9, s = Math.sin(q * Math.PI * 34) * 0.35 * q;
  rig(g, at, L, {
    hip: [-13, 16.5 + b + s], sh: [20, 23.5 + b * 0.5 + s], foot: [[-41, 7, undefined, -1.35], [-41, 7, undefined, -1.35]], stance: 6, hips: 7, wide: 11, knee: [0, -1, 0],
    hand: [[36, 5, 8], [36, 5, -8]], elbow: [-0.2, -1, 0.05], neck: [20, 5 + b * 0.4], tilt: -1.05, shadow: 0,
  });
}
/** 瑜伽球平板式：前臂撐在球上、腳尖踩地，身體一直線；球被壓扁一點，跟著微微晃。 */
function ballPlank(g: G, at: At, L: Look, q: number): void {
  const b = Math.sin(q * Math.PI * 4) * 0.8, s = Math.sin(q * Math.PI * 6 + 1) * 1.1; // 球前後滾一點點
  const c = at(26 + s, 0), el: V = [18 + s * 0.6, 55 + b];
  rig(g, at, L, {
    hip: [-13 + s * 0.4, 35 + b], sh: [el[0], el[1]], foot: [[-37, 9, undefined, -1.1], [-37, 9, undefined, -1.1]], thigh: 18, shin: 17.5, waist: 0.02, stance: 7, hips: 7, wide: 11, knee: [0, -1, 0],
    hand: [[33 + s, 42 + b * 0.3, 6], [33 + s, 42 + b * 0.3, -6]], elbow: [-0.3, -1, 0.1], neck: [15, 14], tilt: -0.65, shadow: 0,
    behind: () => yogaBall(g, c[0], c[1], BALL_R, 1.6 - b * 0.4),
  });
}
/** 拉筋：坐在墊子上、腿伸直，從臀部往前折，兩手去摸腳尖，停一下再坐直。 */
function stretch(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.4, 0.68, 0.96);
  const sh: V = [mix(-21, 3, k), mix(45, 33, k)], hd = mix3([-2, 20, 11], [15, 17, 9], k);
  rig(g, at, L, {
    hip: [-19, 11], sh, foot: [[15, 7, undefined, 1.35], [15, 7, undefined, 1.35]], thigh: 17.5, shin: 17, stance: 8, hips: 7, wide: 11, knee: [0, 1, 0],
    hand: [hd, [hd[0], hd[1], -hd[2]]], elbow: [-0.4, -0.3, 1], neck: [mix(1, 12, k), mix(21, 15, k)], tilt: mix(0, -0.6, k), shadow: 0,
  });
}
/** 滾筒放鬆背部：上背躺在滾筒上、屁股離地，兩腳踩著把身體前後推，滾筒跟著滾。 */
function roll(g: G, at: At, L: Look, q: number, hue: readonly [number, number]): void {
  const m = Math.sin(q * Math.PI * 2) * 10, c = 11 + m / 2, R = 8.5;
  // 滾筒：橫放在背下面，兩端露出來；端面的記號會轉
  const cap = at(c, R, 24);
  seg(g, at(c, R, -14), cap, R * 2, hue[0]);
  g.fillStyle(hue[1], 1).fillEllipse(cap[0] + 2, cap[1] + 1, 13, 17); g.fillStyle(0x20282c, 1).fillEllipse(cap[0] + 2, cap[1] + 1, 6, 8);
  const a = -m / 2 / R, t = [cap[0] + 2 + Math.cos(a) * 4.7, cap[1] + 1 - Math.sin(a) * 6.4] as const; g.fillStyle(0xffffff, 1).fillCircle(t[0], t[1], 2);
  const sh: V = [19 + m, 28], hip: V = [-14 + m, 21];
  rig(g, at, L, {
    hip, sh, foot: [[-32, 4], [-32, 4]], stance: 8, hips: 6, wide: 9, thigh: 17, shin: 16.5, knee: [-0.25, 1, 0.1],
    hand: [[sh[0] + 15, 40, 9], [sh[0] + 15, 40, -9]], elbow: [-0.3, 1, 0.9], neck: [21, 5], tilt: 1.25, face: -1, shadow: 0,
  });
}

/** 臥推椅的高度（椅面離地）。 */
export const BENCH_H = 22;
/** 啞鈴臥推：躺在椅子上、腳踩地，兩手從胸口兩側往上推到胸口正上方。 */
function bench(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.4, 0.46, 0.9), h = mix(40, 59, k), w = mix(26, 18, k), dx = mix(4, 3, k);
  dumbbell(g, at, [dx, h + 1, -w]);
  rig(g, at, L, {
    hip: [21, BENCH_H + 8], sh: [-12, BENCH_H + 9.5], foot: [[32, 4], [32, 4]], stance: 13, hips: 7, wide: 11, knee: [1, 0.7, 0.3],
    hand: [[dx, h, w], [dx, h, -w]], elbow: [0.1, -0.8, 1], neck: [-20, 1.5], tilt: 1.45, shadow: 0,
  });
  dumbbell(g, at, [dx, h + 1, w]);
  const p = at(dx, h, w); g.fillStyle(L.skin, 1).fillCircle(p[0], p[1], 5);
}

/** 啞鈴划船：遠的手和膝蓋撐在椅子上、背打平，近的手把啞鈴從下面拉到腰邊。人站在椅子靠畫面這一側。 */
function benchRow(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.38, 0.5, 0.92), hip: V = [-14, 32], sh: V = [13, 52 + k], h: P3 = [mix(15, -1, k), mix(21, 39, k), mix(13, 16, k)];
  const e = (d: number): V => at(h[0] + d, h[1] - 1, h[2]);
  const bell = (): void => { line(g, e(-12), e(12), 5, 0xd7dee0); for (const d of [-10, 10]) { line(g, e(d - 3.6), e(d + 3.6), 16, 0x1c478f); line(g, e(d - 3.6), e(d + 2), 13, 0x2f6fd6); } };
  rig(g, at, L, {
    hip, sh, foot: [[-17, 4, 11], [-18, BENCH_H + 5, -13, -1.2]], hips: 7, wide: 10, knee: [1, 0.1, 0], hand: [h, [22, BENCH_H + 3, -13]],
    elbow: [-0.8, 0.7, 0.35], neck: [17, 13], tilt: -0.55, shadow: 50,
  });
  bell();
  const p = at(...h); g.fillStyle(L.skin, 1).fillCircle(p[0], p[1], 5.4);
}
/** 啞鈴彎舉：站直、上臂貼著身體不動，前臂把啞鈴從大腿前彎到肩膀前。 */
function curl(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.42, 0.5, 0.92), a = mix(-1.3, 1.05, k), dx = 0.5 + Math.cos(a) * 15.6, h = 49 + Math.sin(a) * 15.6;
  dumbbell(g, at, [dx, h, -16]);
  rig(g, at, L, { hip: [0, 32], sh: [-1, 65.5], foot: [[1, 4], [1, 4]], stance: 10, wide: 11, hand: [[dx, h, 16], [dx, h, -16]], elbow: [-1, -0.6, 0.25], neck: [2, 21] });
  dumbbell(g, at, [dx, h, 16]);
  const p = at(dx, h, 16); g.fillStyle(L.skin, 1).fillCircle(p[0], p[1], 5.2);
}

/** 六角槓的握把離地多高；0 放在地上，1 站直。 */
export const HEX_Z = 23;
export const hexUp = (q: number): number => 13.5 * hexK(q);
const hexK = (q: number): number => rep(q, 0.4, 0.56, 0.94);
/** 六角槓硬舉：站在槓中間，屁股往後坐、手打直，站到膝蓋和臀部完全伸直。 */
function deadlift(g: G, at: At, L: Look, q: number): void {
  const k = hexK(q), z = HEX_Z + hexUp(q);
  // 先推地板把膝蓋打直，身體再立起來
  const kn = ease(k * 1.15), t = ease(k);
  rig(g, at, L, {
    hip: [mix(-15, 0, kn), mix(21, 33, kn)], sh: [mix(8, -1, t), mix(47, 67, t)], foot: [[1, 4], [1, 4]], stance: 9, hips: 7, wide: 13, knee: [1, 0.2, 0.25],
    hand: [[1, z, 25], [1, z, -25]], elbow: [-1, 0, 0.6], neck: [mix(8, 1, t), mix(19, 21, t)], tilt: mix(-0.1, 0, t),
  });
}

/** 槓片前平舉：站直、手肘微彎，抓著一片槓片從大腿前慢慢舉到眼前。 */
function plateRaise(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.42, 0.5, 0.92), a = mix(-1.32, 0.12, k), r = 28, sh: V = [mix(0, -2, k), 65.5];
  const hx = sh[0] + Math.cos(a) * r, hh = sh[1] + Math.sin(a) * r;
  const disc = (): void => { const [px, py] = at(hx + 2, hh); g.fillStyle(0x0f1416, 1).fillEllipse(px + 4, py + 2, 30, 40); g.fillStyle(0xffc93c, 1).fillEllipse(px, py, 30, 40); g.fillStyle(0xe0a91c, 1).fillEllipse(px, py, 19, 26); g.fillStyle(0x20282c, 1).fillEllipse(px, py, 7, 10); };
  rig(g, at, L, { hip: [0, 32], sh, foot: [[0, 4], [0, 4]], stance: 11, wide: 11, hand: [[hx, hh, 13], [hx, hh, -13]], elbow: [-0.2, -0.6, 1], neck: [2, 21], held: disc });
}

/** 吊環離地的高度；上面是掛的高度。 */
export const RING_Z = 57, HANG = 130;
/** 吊環撐體：兩手撐著吊環把自己撐離地面，手肘往後彎、身體往下，再撐直。 */
function ringDip(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.42, 0.47, 0.88), W = 20;
  const sh: V = [mix(0, 6, k), RING_Z + mix(31, 13, k)], hip: V = [mix(0, -3, k), sh[1] - 34];
  const p0 = at(0, 0); g.fillStyle(0x10232a, 0.24).fillEllipse(p0[0], p0[1], 46, 20);
  const strap = (n: 1 | -1): void => { const [rx, ry] = at(0, RING_Z, n * W), t = at(0, HANG, n * 16); line(g, t, [rx, ry - 7], 3.5, 0x20282c); };
  const ring = (n: 1 | -1): void => { const [rx, ry] = at(0, RING_Z, n * W); g.lineStyle(5, 0xc99a62, 1).strokeCircle(rx, ry, 9.5); };
  strap(-1); ring(-1);
  rig(g, at, L, {
    hip, sh, foot: [[mix(-6, -17, k), hip[1] - mix(27, 20, k), 5, -1.1], [mix(-8, -19, k), hip[1] - mix(27, 20, k), -5, -1.1]], hips: 6, wide: 13, knee: [1, 0, 0],
    hand: [[0, RING_Z - 2, W], [0, RING_Z - 2, -W]], elbow: [-1, 0.2, 0.35], neck: [mix(1, 5, k), 21], tilt: 0, shadow: 0,
  });
  strap(1); ring(1);
  const h = at(0, RING_Z - 2, W); g.fillStyle(L.skin, 1).fillEllipse(h[0], h[1], 12, 10);
}

/** 懸吊帶划船：腳跟踩住、身體打直往後仰，手肘往後拉，把胸口拉到手邊。帶子的長度不變。 */
function trxRow(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.4, 0.48, 0.92), a = mix(0.72, 0.26, k), F = 14;
  const top: V = [47, HANG]; // 掛點
  const hip: V = [F - 1 - Math.sin(a) * 28, 4 + Math.cos(a) * 28], sh: V = [F - 1 - Math.sin(a) * 62, 4 + Math.cos(a) * 62];
  const s0: V = [F - 1 - Math.sin(0.72) * 62, 4 + Math.cos(0.72) * 62], l0 = Math.hypot(top[0] - s0[0], top[1] - s0[1]) - 32.5; // 手打直時帶子有多長
  const th = mix(Math.atan2(top[1] - s0[1], top[0] - s0[0]), 1.0, k), hd: V = [top[0] - Math.cos(th) * l0, top[1] - Math.sin(th) * l0];
  const strap = (n: 1 | -1): void => { const h = at(hd[0], hd[1], n * 12); line(g, at(top[0], top[1]), h, 4, 0xffc93c); line(g, at(hd[0], hd[1], n * 12 - 6), at(hd[0], hd[1], n * 12 + 6), 7, 0x20282c); };
  strap(-1);
  rig(g, at, L, { hip, sh, foot: [[F, 5, undefined, 0.5], [F, 5, undefined, 0.5]], stance: 7, wide: 11, knee: [1, 0.3, 0], hand: [[hd[0], hd[1], 12], [hd[0], hd[1], -12]], elbow: [-1, -0.8, 0.5], neck: [-Math.sin(a) * 21, Math.cos(a) * 21], tilt: a * 0.8, shadow: 54 });
  strap(1);
  const p = at(hd[0], hd[1], 12); g.fillStyle(L.skin, 1).fillCircle(p[0], p[1], 5.4);
}

/** 沙包離人多遠（格）。 */
export const BAG_GAP = 0.94;
const jab = (q: number, c: number): number => { const d = Math.abs(((q - c + 1.5) % 1) - 0.5); return d < 0.17 ? Math.cos((d / 0.17) * (Math.PI / 2)) ** 1.4 : 0; };
/** 沙包被打歪多少，比拳頭晚一點點。 */
export const bagSway = (q: number): number => 6 * (jab(q, 0.3) + jab(q, 0.8));
/** 沙包：前後站，左右直拳輪流打，肩膀和臀部跟著轉，沒出拳的手護在下巴。 */
function punch(g: G, at: At, L: Look, q: number): void {
  const a = jab(q, 0.24), b = jab(q, 0.74), m = Math.max(a, b), y = 1.2 * Math.sin(q * Math.PI * 4);
  const guard = (w: number): P3 => [15, 66, w], sh: V = [1 + 5 * m, 62.5 + y];
  const nh = mix3(guard(7), [41, 62, 3], a), fh = mix3(guard(-7), [41, 64, -3], b);
  const glove = (p: P3): void => { const [hx, hy] = at(...p); g.fillStyle(0xb8321c, 1).fillCircle(hx, hy + 1, 9); g.fillStyle(0xf0563d, 1).fillCircle(hx, hy, 8.5); g.fillStyle(0xff8a73, 1).fillCircle(hx + 2, hy - 3, 3); };
  rig(g, at, L, {
    hip: [-2 + 3 * m, 29.5 + y], sh, twist: 8 * (a - b), foot: [[-14, 4 + 2 * a, undefined, -0.5 * a], [11, 4]], stance: 9, knee: [1, 0.2, 0.2],
    hand: [nh, fh], elbow: [-0.3, -1, 0.4], neck: [2, 21], behind: () => glove(fh),
  });
  glove(nh);
}

/** 瑜伽球的大小：大的給人用，小的在旁邊。 */
export const BALL_R = 21;
export function yogaBall(g: G, x: number, y: number, r: number, press = 0): void {
  g.fillStyle(0x10232a, 0.25).fillEllipse(x, y, r * 2, r);
  const w = r * 2 + press * 5, h = r * 2 - press * 5, cy = y - h / 2 + 2;
  g.fillStyle(0x3f86dd, 1).fillEllipse(x, cy, w, h); g.fillStyle(0x6fa8ee, 1).fillEllipse(x - r * 0.42, cy - h * 0.2, r * 0.7, r * 0.5);
  g.lineStyle(1.5, 0x2f6fd6, 0.9).strokeEllipse(x, cy, w * 0.55, h);
}
/** 瑜伽球捲腹：下背貼在球上、腳踩地，手扶在頭後面，上半身捲起來再放下。 */
function ballCrunch(g: G, at: At, L: Look, q: number): void {
  const k = rep(q, 0.4, 0.46, 0.9), p = at(0, 0);
  yogaBall(g, p[0], p[1], BALL_R, 1);
  const hip: V = [19, 35], sh: V = [mix(-15, -5, k), mix(45, 60, k)], nk: V = [mix(-20, -9, k), mix(3, 18, k)], hd: V = [sh[0] + nk[0] * 0.95 - 5, sh[1] + nk[1] * 0.95 + 4];
  rig(g, at, L, { hip, sh, foot: [[32, 4], [32, 4]], stance: 12, hips: 7, wide: 10, thigh: 17, shin: 17, knee: [1, 1, 0.2], hand: [[hd[0], hd[1], 12], [hd[0], hd[1], -12]], elbow: [0.35, 0.8, 1], neck: nk, tilt: mix(1.35, 0.35, k), shadow: 0 });
}

/** 腳踏車（風扇車）：車架、風扇、踏板和前後推拉的把手。q 是踏板轉到哪裡，沒人騎時不給人。 */
export function bike(g: G, x: number, y: number, q: number, L?: Look): void {
  label = 'BIKE';
  const at = axis(x, y, 'E'), fr = 0x39444a;
  const ang = -q * Math.PI * 2 + 0.5, sway = L ? Math.sin(ang) * 8 : 3; // 往前踩
  const crank: V = [-2, 17], ped = (n: 1 | -1): P3 => [crank[0] + Math.cos(ang) * 8 * n, crank[1] + Math.sin(ang) * 8 * n, 8 * n];
  const seat: V = [-20, 41], grip = (n: 1 | -1): P3 => [15 + sway * n, 71, 13 * n];
  const p0 = at(0, 0);
  g.fillStyle(0x10232a, 0.28).fillEllipse(p0[0], p0[1] + 2, 84, 38);
  for (const d of [-32, 34]) line(g, at(d, 2, 11), at(d, 2, -11), 7, fr);
  line(g, at(-32, 3), at(34, 3), 8, fr);
  const lever = (n: 1 | -1): void => { const h = grip(n); line(g, at(9, 17, 9 * n), at(h[0], h[1], h[2]), 6, fr); line(g, at(h[0], h[1], h[2] - 6), at(h[0], h[1], h[2] + 7), 7, 0xf0563d); };
  const pedal = (n: 1 | -1): void => { const p = ped(n); line(g, at(crank[0], crank[1], 3 * n), at(p[0], p[1], 3 * n), 5, 0x7b878c); blob(g, [[at(p[0] - 5, p[1], p[2]), 2.5], [at(p[0] + 7, p[1], p[2]), 2.5]], 0x20282c); };
  const frame = (): void => {
    line(g, at(-14, 4), at(seat[0], seat[1]), 7, fr); line(g, at(-15, 19), at(16, 24), 7, fr);
    blob(g, [[at(seat[0] - 5, seat[1] + 1, 4), 5], [at(seat[0] - 5, seat[1] + 1, -4), 5], [at(seat[0] + 9, seat[1] + 1), 3.5]], 0x20282c);
    const fan = at(24, 25);
    g.fillStyle(0x20282c, 1).fillEllipse(fan[0], fan[1], 42, 46); g.fillStyle(0x7b878c, 1).fillEllipse(fan[0], fan[1], 34, 38);
    for (let i = 0; i < 6; i++) { const a = (i * Math.PI) / 3 + (L ? q * Math.PI * 2 * 2 : 0); line(g, fan, [fan[0] + Math.cos(a) * 16, fan[1] + Math.sin(a) * 18], 2.5, 0x20282c); }
    g.fillStyle(0xf0563d, 1).fillEllipse(fan[0], fan[1], 8, 9);
  };
  lever(-1); pedal(-1);
  if (!L) { frame(); pedal(1); lever(1); return; }
  const p = ped(1), f = ped(-1), bob = Math.sin(ang * 2) * 0.6;
  rig(g, at, L, {
    hip: [seat[0] + 1, seat[1] + 9 + bob], sh: [-6, 82 + bob], foot: [[p[0] - 1, p[1] + 6, p[2], 0.12 * Math.sin(ang)], [f[0] - 1, f[1] + 6, f[2], -0.12 * Math.sin(ang)]], hips: 5, wide: 10, thigh: 21, shin: 20.5, knee: [1, 0.5, 0.05],
    hand: [grip(1), grip(-1)], elbow: [-0.6, -1, 0.5], twist: sway * 0.3, neck: [5, 20.5], shadow: 0, behind: frame, held: () => { pedal(1); },
  });
  lever(1);
  const h = at(...grip(1)); g.fillStyle(L.skin, 1).fillCircle(h[0], h[1], 5.6);
}

// ───────── 共用的入口 ─────────
type Draw = (g: G, at: At, L: Look, q: number) => void;
const RED = [0xe04b3a, 0xf0806f] as const, BLUE = [0x2459b0, 0x5a8ae0] as const;
/** 每個動作：朝哪邊、照真人的速度做一下幾秒、怎麼畫。loop 是連續的動作，不是一下一下的。 */
export const MOVES: Record<Exclude<Move, 'LUNGE'>, { face: Facing; sec: number; loop?: true; draw: Draw }> = {
  SQUAT: { face: 'E', sec: 2.8, draw: squat },
  DUMBBELL: { face: 'E', sec: 2.4, draw: press },
  PULLDOWN: { face: 'N', sec: 2.6, draw: pulldown },
  KETTLEBELL: { face: 'E', sec: 1.7, draw: swing },
  BALL: { face: 'E', sec: 2.3, draw: slam },
  SLED: { face: 'N', sec: 4.2, draw: push },
  BOX: { face: 'E', sec: 3.2, draw: boxJump },
  ROPE: { face: 'E', sec: 0.6, loop: true, draw: rope },
  ROLL: { face: 'N', sec: 2.8, loop: true, draw: (g, at, L, q) => roll(g, at, L, q, L.pants % 2 ? BLUE : RED) },
  STRETCH: { face: 'N', sec: 3.6, loop: true, draw: stretch },
  CORE: { face: 'N', sec: 1.1, loop: true, draw: plank },
  PLANK: { face: 'N', sec: 4, loop: true, draw: forearmPlank },
  BALLPLANK: { face: 'S', sec: 4, loop: true, draw: ballPlank },
  YOGABALL: { face: 'S', sec: 2.6, draw: ballCrunch },
  BENCH: { face: 'E', sec: 2.6, draw: bench },
  ROW: { face: 'E', sec: 2.4, draw: benchRow },
  CURL: { face: 'E', sec: 2.4, draw: curl },
  HEXBAR: { face: 'E', sec: 3, draw: deadlift },
  PLATE: { face: 'E', sec: 2.8, draw: plateRaise },
  RINGS: { face: 'S', sec: 2.6, draw: ringDip },
  TRX: { face: 'N', sec: 2.5, draw: trxRow },
  BAG: { face: 'N', sec: 1.3, draw: punch },
  BIKE: { face: 'E', sec: 0.85, loop: true, draw: () => undefined }, // 人跟車一起畫，看 bike()
};
/** 畫一個人做一個動作。q 是這一下做到哪裡（0–1）。 */
export function drawMove(g: G, x: number, y: number, L: Look, id: keyof typeof MOVES, q: number): void {
  label = id;
  const m = MOVES[id];
  m.draw(g, axis(x, y, m.face), L, q);
}
