import recipesJson from '../../content/recipes.json';
import stockJson from '../../content/stock.json';
import stationsJson from '../../content/stations.json';
import customersJson from '../../content/customers.json';
import economyJson from '../../content/economy.json';
import mapJson from '../../content/map_initial.json';
import type {
  Cell,
  ProductId,
  RecipeSpec,
  SegmentSpec,
  StationId,
  StationSpec,
  StockId,
  StockSpec,
} from './types';

export const CONTENT_VERSION = 'p0-2026-12-23';

export interface MapStation {
  cell: Cell;
  access: Cell[];
}
export interface MapSpec {
  id: string;
  width: number;
  height: number;
  walls: boolean[][]; // [y][x]
  spawn: Cell;
  door: Cell;
  stations: Record<StationId, MapStation>;
  queueCells: Cell[];
  pickupCells: Cell[];
  seatCells: Record<'TABLE_1' | 'TABLE_2', Cell>;
  shelfBrowseCells: Record<'SHELF_A' | 'SHELF_B', Cell>;
}

export interface Content {
  version: string;
  recipes: Record<ProductId, RecipeSpec>;
  stock: Record<StockId, StockSpec>;
  stations: Record<StationId, StationSpec>;
  segments: SegmentSpec[];
  customers: {
    demand: { B: number; min: number; cap: number; spawnEndFraction: number };
    acceptance: { base: number; min: number; max: number };
    queueCapacity: number;
    shelfWaitSec: number;
    seatSec: number;
    walkSpeed: number;
  };
  economy: {
    startingCash: number;
    startingReputation: number;
    fixedCostPerDay: number;
    serviceSec: number;
    closeGraceSec: number;
    openingSec: number;
    cleanCups: number;
    seats: number;
    baseQuality: number;
    goodTimingBonus: number;
    maxBonusStations: number;
    tipRate: number;
    ambience: number;
    priceMinFactor: number;
    priceMaxFactor: number;
    priceStep: number;
    suggestBuffer: number;
    playerSpeed: number;
    rescue: { customers: number; fixedCost: number; freeBeans: number; freeCups: number };
  };
  map: MapSpec;
}

export class ContentError extends Error {}

function fail(file: string, field: string, msg: string): never {
  throw new ContentError(`[content/${file}] ${field}: ${msg}`);
}
const toCell = (v: unknown, file: string, field: string): Cell => {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => Number.isInteger(n))) {
    fail(file, field, '需要 [x, y] 整數格座標');
  }
  return { x: v[0] as number, y: v[1] as number };
};
const isNonNegInt = (n: unknown): boolean => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** 載入並驗證資料檔；任何錯誤都會指出檔名與欄位。 */
export function loadContent(raw = {
  recipes: recipesJson as unknown,
  stock: stockJson as unknown,
  stations: stationsJson as unknown,
  customers: customersJson as unknown,
  economy: economyJson as unknown,
  map: mapJson as unknown,
}): Content {
  const recipes = {} as Record<ProductId, RecipeSpec>;
  for (const r of raw.recipes as RecipeSpec[]) {
    if (!isNonNegInt(r.basePrice)) fail('recipes.json', `${r.id}.basePrice`, '需為非負整數');
    if (r.kind === 'DRINK' && !(r.ingredients && r.ingredients.length > 0)) {
      fail('recipes.json', `${r.id}.ingredients`, '飲料需要原料');
    }
    recipes[r.id] = r;
  }
  const stock = {} as Record<StockId, StockSpec>;
  for (const s of raw.stock as StockSpec[]) {
    if (!isNonNegInt(s.unitCost)) fail('stock.json', `${s.id}.unitCost`, '需為非負整數');
    if (!isNonNegInt(s.initialPurchase)) fail('stock.json', `${s.id}.initialPurchase`, '需為非負整數');
    stock[s.id] = s;
  }
  for (const r of Object.values(recipes)) {
    for (const ing of r.ingredients ?? []) {
      if (!stock[ing.stockId]) fail('recipes.json', `${r.id}.ingredients`, `未知原料 ${ing.stockId}`);
      if (!isNonNegInt(ing.qty)) fail('recipes.json', `${r.id}.ingredients.qty`, '需為非負整數');
    }
    if (r.kind === 'RETAIL' && (!r.stockId || !stock[r.stockId])) {
      fail('recipes.json', `${r.id}.stockId`, '零售品需對應庫存');
    }
  }
  const stations = {} as Record<StationId, StationSpec>;
  for (const s of raw.stations as StationSpec[]) stations[s.id] = s;

  const c = raw.customers as Content['customers'] & { segments: SegmentSpec[] };
  for (const seg of c.segments) {
    for (const p of Object.keys(seg.prefs)) {
      if (!recipes[p as ProductId]) fail('customers.json', `${seg.id}.prefs`, `未知品項 ${p}`);
    }
  }

  const m = raw.map as {
    id: string;
    rows: string[];
    spawn: unknown;
    door: unknown;
    stations: Record<string, { cell: unknown; access: unknown[] }>;
    queueCells: unknown[];
    pickupCells: unknown[];
    seatCells: Record<string, unknown>;
    shelfBrowseCells: Record<string, unknown>;
  };
  const height = m.rows.length;
  const width = m.rows[0]?.length ?? 0;
  if (m.rows.some((r) => r.length !== width)) fail('map_initial.json', 'rows', '每列長度需一致');
  const walls = m.rows.map((row) => [...row].map((ch) => ch === '#'));
  const mapStations = {} as Record<StationId, MapStation>;
  for (const [id, s] of Object.entries(m.stations)) {
    if (!stations[id as StationId]) fail('map_initial.json', `stations.${id}`, '找不到站點定義');
    mapStations[id as StationId] = {
      cell: toCell(s.cell, 'map_initial.json', `stations.${id}.cell`),
      access: s.access.map((a, i) => toCell(a, 'map_initial.json', `stations.${id}.access[${i}]`)),
    };
  }
  for (const id of Object.keys(stations)) {
    if (!mapStations[id as StationId]) fail('map_initial.json', 'stations', `地圖缺少站點 ${id}`);
  }

  return {
    version: CONTENT_VERSION,
    recipes,
    stock,
    stations,
    segments: c.segments,
    customers: {
      demand: c.demand,
      acceptance: c.acceptance,
      queueCapacity: c.queueCapacity,
      shelfWaitSec: c.shelfWaitSec,
      seatSec: c.seatSec,
      walkSpeed: c.walkSpeed,
    },
    economy: raw.economy as Content['economy'],
    map: {
      id: m.id,
      width,
      height,
      walls,
      spawn: toCell(m.spawn, 'map_initial.json', 'spawn'),
      door: toCell(m.door, 'map_initial.json', 'door'),
      stations: mapStations,
      queueCells: m.queueCells.map((q, i) => toCell(q, 'map_initial.json', `queueCells[${i}]`)),
      pickupCells: m.pickupCells.map((q, i) => toCell(q, 'map_initial.json', `pickupCells[${i}]`)),
      seatCells: {
        TABLE_1: toCell(m.seatCells.TABLE_1, 'map_initial.json', 'seatCells.TABLE_1'),
        TABLE_2: toCell(m.seatCells.TABLE_2, 'map_initial.json', 'seatCells.TABLE_2'),
      },
      shelfBrowseCells: {
        SHELF_A: toCell(m.shelfBrowseCells.SHELF_A, 'map_initial.json', 'shelfBrowseCells.SHELF_A'),
        SHELF_B: toCell(m.shelfBrowseCells.SHELF_B, 'map_initial.json', 'shelfBrowseCells.SHELF_B'),
      },
    },
  };
}

let cached: Content | null = null;
export function getContent(): Content {
  if (!cached) cached = loadContent();
  return cached;
}
