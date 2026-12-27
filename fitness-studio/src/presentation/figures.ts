import type Phaser from 'phaser';

type G = Phaser.GameObjects.Graphics;
export type Pose = 'stand' | 'walk' | 'sit' | 'lunge' | 'coach' | 'rest';
export interface Look { skin: number; hair: number; shirt: number; pants: number; style: number; cap?: number }

const SKIN = [0xf3c9a5, 0xe8b48a, 0xd99e73, 0xf6d5b8];
const HAIR = [0x2b2321, 0x4a3328, 0x6b4a34, 0x1f2a33, 0x8a8f94];
const SHIRT = [0x3d8fb0, 0x6a5fb5, 0xd9648a, 0x4c9a6b, 0xe08b3c, 0x7a8b99, 0xb0503f, 0x2f6f73];
const PANTS = [0x2c3e50, 0x3b3b46, 0x51606b, 0x5a4660];
export const COACH_SHIRT = [0xf0563d, 0xf4b52e, 0x2aa79b];

export function lookOf(n: number): Look {
  return { skin: SKIN[n % 4]!, hair: HAIR[(n >> 2) % 5]!, shirt: SHIRT[(n >> 3) % 8]!, pants: PANTS[(n >> 5) % 4]!, style: (n >> 1) % 4 };
}
export const coachLook = (i: number): Look => ({ skin: SKIN[i]!, hair: HAIR[i]!, shirt: COACH_SHIRT[i % 3]!, pants: 0x20343a, style: i, cap: COACH_SHIRT[i % 3]! });

export const limb = (g: G, x1: number, y1: number, x2: number, y2: number, w: number, c: number) => {
  g.lineStyle(w, c, 1).lineBetween(x1, y1, x2, y2);
  g.fillStyle(c, 1).fillCircle(x1, y1, w / 2).fillCircle(x2, y2, w / 2);
};
export const shade = (c: number, k: number) => {
  const f = (s: number) => Math.max(0, Math.min(255, Math.round(((c >> s) & 255) * k)));
  return (f(16) << 16) | (f(8) << 8) | f(0);
};

/** 畫一個人。x、y 是腳底的畫布座標，t 是秒，dir 是面向右（1）或左（-1）。 */
export function drawPerson(g: G, x: number, y: number, L: Look, pose: Pose, t: number, dir: 1 | -1): void {
  const W = Math.sin(t * 9);
  let drop = 0, lift = 0, spread = 9;
  let armL: [number, number] = [-22, 22], armR: [number, number] = [22, 22]; // 手相對肩膀
  let legL = 0, legR = 0;
  switch (pose) {
    case 'walk': legL = W * 11; legR = -W * 11; lift = Math.abs(W) * 3; armL = [-17 - W * 8, 20]; armR = [17 - W * 8, 20]; break;
    case 'sit': drop = 20; break;
    case 'lunge': { const k = 0.5 - 0.5 * Math.cos(t * 3.2); drop = 12 * k; legL = -15 * k; legR = 15 * k; armL = [-20 - 6 * k, 8 - 16 * k]; armR = [20 + 6 * k, 8 - 16 * k]; break; }
    case 'rest': lift = Math.sin(t * 5) * 1.4; armL = [-19, 24]; armR = [19, 24]; spread = 11; break;
    case 'coach': { const k = Math.max(0, Math.sin(t * 2)); armL = [-20, 20]; armR = [24 + 4 * k, 18 - 40 * k]; break; }
    default: lift = Math.sin(t * 2) * 0.8;
  }
  g.fillStyle(0x10232a, 0.28).fillEllipse(x, y, 58 - lift, 24 - lift / 2);
  const base = y - lift;
  const hip = base - 32 + drop;
  if (pose === 'sit') {
    limb(g, x - 8, hip, x - 8 + 12 * dir, hip + 6, 12, L.pants); limb(g, x + 8, hip, x + 8 + 12 * dir, hip + 6, 12, L.pants);
    limb(g, x - 8 + 12 * dir, hip + 6, x - 8 + 12 * dir, base - 3, 11, shade(L.pants, 0.86)); limb(g, x + 8 + 12 * dir, hip + 6, x + 8 + 12 * dir, base - 3, 11, shade(L.pants, 0.86));
  } else {
    const knee = drop * 0.55;
    for (const [sx, sw] of [[-1, legL], [1, legR]] as const) {
      const kx = x + sx * (spread + knee), ky = (hip + base) / 2 + 2;
      limb(g, x + sx * 7, hip, kx + sw * 0.4, ky, 12, L.pants);
      limb(g, kx + sw * 0.4, ky, x + sx * spread + sw, base - 4, 11, L.pants);
      g.fillStyle(0xf8f4ea, 1).fillEllipse(x + sx * spread + sw + 2 * dir, base - 2, 17, 9);
    }
  }
  const sh = hip - 34; // 肩膀高度
  limb(g, x - 15, sh + 6, x - 15 + (armL[0] + 15) * 0.6, sh + 6 + armL[1] * 0.55 + 4, 9, shade(L.shirt, 0.88));
  limb(g, x - 15 + (armL[0] + 15) * 0.6, sh + 6 + armL[1] * 0.55 + 4, x + armL[0], sh + 6 + armL[1], 8, L.skin);
  g.fillStyle(L.shirt, 1).fillRoundedRect(x - 17, sh, 34, 38, 12);
  g.fillStyle(shade(L.shirt, 1.18), 1).fillRoundedRect(x - 17, sh, 34, 12, { tl: 12, tr: 12, bl: 0, br: 0 });
  limb(g, x + 15, sh + 6, x + 15 + (armR[0] - 15) * 0.6, sh + 6 + armR[1] * 0.55 + 4, 9, shade(L.shirt, 0.88));
  limb(g, x + 15 + (armR[0] - 15) * 0.6, sh + 6 + armR[1] * 0.55 + 4, x + armR[0], sh + 6 + armR[1], 8, L.skin);
  if (pose === 'rest') { // 組間休息：毛巾掛在脖子上
    g.fillStyle(0xffffff, 1).fillRoundedRect(x - 15, sh - 3, 30, 9, 4).fillRoundedRect(x - 15, sh, 10, 27, 4).fillRoundedRect(x + 5, sh, 10, 24, 4);
    g.fillStyle(0x3f86dd, 1).fillRect(x - 15, sh + 19, 10, 3).fillRect(x + 5, sh + 16, 10, 3);
  }
  // 頭
  const hx = x + 2 * dir, hy = sh - 15;
  if (L.style === 1 && !L.cap) g.fillStyle(L.hair, 1).fillCircle(hx - 15 * dir, hy - 2, 9); // 馬尾
  if (L.style === 2) g.fillStyle(L.hair, 1).fillRoundedRect(hx - 19, hy - 14, 38, 32, 14); // 長髮
  g.fillStyle(L.skin, 1).fillCircle(hx, hy, 17);
  g.fillStyle(L.hair, 1).slice(hx, hy - 1, 18.5, Math.PI * (dir > 0 ? 0.98 : 1.0), Math.PI * (dir > 0 ? 2.0 : 2.02), false).fillPath();
  g.fillStyle(L.hair, 1).fillEllipse(hx - 9 * dir, hy - 3, 17, 18);
  if (L.style === 3 && !L.cap) g.fillStyle(L.hair, 1).fillCircle(hx, hy - 20, 8);
  if (L.cap) { g.fillStyle(L.cap, 1).slice(hx, hy - 3, 19, Math.PI, Math.PI * 2, false).fillPath(); g.fillStyle(shade(L.cap, 0.8), 1).fillRoundedRect(dir > 0 ? hx : hx - 27, hy - 7, 27, 6, 3); }
  g.fillStyle(0x2b2321, 1).fillCircle(hx + 5 * dir, hy + 2, 2.4).fillCircle(hx + 12 * dir, hy + 2, 2.4);
}
