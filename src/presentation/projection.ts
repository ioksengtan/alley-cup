/**
 * 邏輯格 ↔ 畫面座標。尋路、互動、碰撞都在格網座標完成，renderer 只透過這裡換算（GDD 3.1、13.1）。
 *  - iso：2.5D 斜俯視菱形投影，GDD 13.3 的 64×32 邏輯 tile，以 2× 輸出（畫布上 128×64）。
 *  - top：正俯視備案（64×64 邏輯 tile 的比例，畫布上 96×96）。
 */
export type ViewMode = 'iso' | 'top';
export const DEFAULT_VIEW: ViewMode = 'iso';

export interface Pt {
  x: number;
  y: number;
}

export interface Projection {
  mode: ViewMode;
  gameW: number;
  gameH: number;
  /** 一格在畫布上的寬、高。 */
  tileW: number;
  tileH: number;
  /** 角色身體中心離地的高度。 */
  figureLift: number;
  /** 文字與介面元素的放大倍率。 */
  k: number;
  /** 格中心（可帶小數）→ 畫布座標（地面高度）。 */
  floor(x: number, y: number): Pt;
  /** 畫布座標（地面高度）→ 格座標（帶小數，格中心為整數）。 */
  toCell(sx: number, sy: number): Pt;
  /** 繪製先後：數字大的畫在前面。 */
  depth(x: number, y: number): number;
}

/** 2× 輸出倍率（GDD 13.3：實際像素可使用 2× 輸出）。 */
export const OUTPUT_SCALE = 2;
export const ISO_TILE = { w: 64, h: 32 }; // 邏輯尺寸
export const TOP_CELL = 96;

/** size 是地圖大小（含外牆）；原店 10×12，加大店面會多幾列。顯示範圍是店內加上一圈薄牆。 */
export function makeProjection(mode: ViewMode, size: { width: number; height: number } = { width: 10, height: 12 }): Projection {
  const REGION = { x0: 0.25, x1: size.width - 1.25, y0: 0.25, y1: size.height - 1.25 };
  if (mode === 'top') {
    const view = { x0: 0.7, y0: 0.7, w: size.width - 1.4, h: size.height - 1.4 };
    const c = TOP_CELL;
    return {
      mode,
      gameW: Math.round(view.w * c),
      gameH: Math.round(view.h * c),
      tileW: c,
      tileH: c,
      figureLift: 0,
      k: 1,
      floor: (x, y) => ({ x: (x + 0.5 - view.x0) * c, y: (y + 0.5 - view.y0) * c }),
      toCell: (sx, sy) => ({ x: sx / c + view.x0 - 0.5, y: sy / c + view.y0 - 0.5 }),
      depth: (x, y) => y + x * 0.001,
    };
  }
  const tw = ISO_TILE.w * OUTPUT_SCALE;
  const th = ISO_TILE.h * OUTPUT_SCALE;
  const raw = (x: number, y: number): Pt => ({ x: ((x - y) * tw) / 2, y: ((x + y) * th) / 2 });
  const minX = raw(REGION.x0, REGION.y1).x;
  const maxX = raw(REGION.x1, REGION.y0).x;
  const minY = raw(REGION.x0, REGION.y0).y;
  const maxY = raw(REGION.x1, REGION.y1).y;
  const pad = { side: 14, top: 96, bottom: 18 };
  const ox = -minX + pad.side;
  const oy = -minY + pad.top;
  return {
    mode,
    gameW: Math.round(maxX - minX + pad.side * 2),
    gameH: Math.round(maxY - minY + pad.top + pad.bottom),
    tileW: tw,
    tileH: th,
    figureLift: 44,
    k: 1.3,
    floor: (x, y) => {
      const r = raw(x, y);
      return { x: r.x + ox, y: r.y + oy };
    },
    toCell: (sx, sy) => {
      const u = (sx - ox) / (tw / 2);
      const v = (sy - oy) / (th / 2);
      return { x: (u + v) / 2, y: (v - u) / 2 };
    },
    depth: (x, y) => x + y,
  };
}
