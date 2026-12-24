import recipesJson from '../../content/recipes.json';
import stockJson from '../../content/stock.json';
import stationsJson from '../../content/stations.json';
import customersJson from '../../content/customers.json';
import economyJson from '../../content/economy.json';
import mapJson from '../../content/map_initial.json';
import staffJson from '../../content/staff.json';
import shopJson from '../../content/shop.json';
import type {
  AdId,
  AdSpec,
  Cell,
  ClerkJob,
  ClerkSpec,
  ProductId,
  RecipeSpec,
  SegmentSpec,
  StationId,
  StationSpec,
  StockId,
  StockSpec,
  TableId,
  UpgradeId,
  UpgradeSpec,
} from './types';

export const CONTENT_VERSION = 'shop-2026-12-24';

/** 區域：內場、內外場出入口、補貨區只有店長和店員能走；外場大家都能走；檯面不能走。 */
export type Zone = 'WALL' | 'INNER' | 'GATE' | 'APRON' | 'FRONT' | 'COUNTER';
const ZONE_CHARS: Record<string, Zone> = { '#': 'WALL', I: 'INNER', G: 'GATE', A: 'APRON', F: 'FRONT', C: 'COUNTER' };

export interface MapStation {
  cell: Cell;
  access: Cell[];
}
export interface MapSpec {
  id: string;
  width: number;
  height: number;
  walls: boolean[][]; // [y][x]
  zones: Zone[][]; // [y][x]
  spawn: Cell;
  /** 客人進門的格子。 */
  door: Cell;
  /** 客人離開的格子；跟進門分開，避免在門口迎面卡住。 */
  exit: Cell;
  stations: Record<StationId, MapStation>;
  queueCells: Cell[];
  pickupCells: Cell[];
  /** 店裡有的桌子和它的座位。 */
  seatCells: Partial<Record<TableId, Cell>>;
  shelfBrowseCells: Record<'SHELF_A' | 'SHELF_B', Cell>;
  /** 貨架前已經有人時，下一位站這裡等，不擋通道。 */
  shelfLineCells: Record<'SHELF_A' | 'SHELF_B', Cell>;
  /** 店員沒事做時站的格子，不能擋到路。 */
  standbyCells: Record<ClerkJob, Cell>;
  /** 被叫停的店員站這裡，不佔到工作的位置；一人一格。 */
  pausedCells: Cell[];
}

/** 地圖資料檔原本的樣子；擴店時在這上面改。 */
export interface RawMap {
  id: string;
  rows: string[];
  zones: string[];
  spawn: unknown;
  door: unknown;
  exit: unknown;
  stations: Record<string, { cell: unknown; access: unknown[] }>;
  queueCells: unknown[];
  pickupCells: unknown[];
  seatCells: Record<string, unknown>;
  shelfBrowseCells: Record<string, unknown>;
  shelfLineCells: Record<string, unknown>;
  standbyCells: Record<string, unknown>;
  pausedCells: unknown[];
}

export interface ShopSpec {
  maxClerks: number;
  upgrades: Record<UpgradeId, UpgradeSpec>;
  ads: Record<AdId, AdSpec>;
  adRepeatDays: number;
  adRepeatFactor: number;
  /** 廣告帶來的新客等到走掉，對當天評分算幾位。 */
  newGuestLossWeight: number;
  monthDays: number;
}

export interface Content {
  version: string;
  /** 擴店後的店指回原店；原店沒有這欄。 */
  base?: Content;
  upgrades: UpgradeId[];
  shop: ShopSpec;
  rawMap: RawMap;
  /** 含擴店才有的站點。 */
  allStations: Record<StationId, StationSpec>;
  recipes: Record<ProductId, RecipeSpec>;
  stock: Record<StockId, StockSpec>;
  stations: Record<StationId, StationSpec>;
  segments: SegmentSpec[];
  staff: Record<ClerkJob, ClerkSpec>;
  customers: {
    demand: {
      B: number;
      min: number;
      cap: number;
      spawnEndFraction: number;
      /** 尖峰加客：每多一星口碑多幾位、從幾星開始算。 */
      rushExtraPerStar: number;
      rushExtraFrom: number;
    };
    acceptance: { base: number; min: number; max: number };
    queueCapacity: number;
    shelfWaitSec: number;
    seatSec: number;
    walkSpeed: number;
    /** 營業節奏：依營業進度分段，weight 是該段來客密度（相對值）。 */
    pacing: PacingPhase[];
  };
  economy: {
    /** 物價版本：存檔的版本不同就換算。 */
    priceBasis: string;
    /** 一個營業日：玩家看到的 playedMinutes 分鐘，代表開店 openHours 小時的一整天。 */
    day: { playedMinutes: number; openHours: number; openDaysPerMonth: number };
    /** 整天是眼前的幾倍（由 day 算出）。營收、成本、浪費都乘這個數。 */
    dayScale: number;
    /** 每月的店租、水電、雜支，攤到每個營業日。 */
    monthlyFixed: Record<string, number>;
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
    /** 小費率。台灣沒有給小費的習慣，目前是 0；公式保留（GDD 6.2）。 */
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

export interface PacingPhase {
  id: string;
  name: string;
  until: number;
  weight: number;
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
  staff: staffJson as unknown,
} as { recipes: unknown; stock: unknown; stations: unknown; customers: unknown; economy: unknown; map: unknown; staff: unknown; shop?: unknown }): Content {
  const e = raw.economy as Omit<Content['economy'], 'dayScale' | 'fixedCostPerDay'>;
  for (const k of ['playedMinutes', 'openHours', 'openDaysPerMonth'] as const) if (!(e.day?.[k] > 0)) fail('economy.json', `day.${k}`, '需大於 0');
  const dayScale = (e.day.openHours * 60) / e.day.playedMinutes;
  if (!Number.isInteger(dayScale)) fail('economy.json', 'day', '營業時數要是眼前分鐘數的整數倍');
  const economy: Content['economy'] = {
    ...e,
    dayScale,
    fixedCostPerDay: Math.round(Object.values(e.monthlyFixed).reduce((a, b) => a + b, 0) / e.day.openDaysPerMonth),
  };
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
    if (!isNonNegInt(s.portionCost)) fail('stock.json', `${s.id}.portionCost`, '需為非負整數');
    if (!isNonNegInt(s.initialPurchase)) fail('stock.json', `${s.id}.initialPurchase`, '需為非負整數');
    stock[s.id] = { ...s, unitCost: s.portionCost * dayScale };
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
  const allStations = {} as Record<StationId, StationSpec>;
  for (const s of raw.stations as StationSpec[]) allStations[s.id] = s;

  const holdSpec = allStations.HOLD?.hold;
  if (!holdSpec) fail('stations.json', 'HOLD.hold', '置物檯需要各種東西的保鮮時間');
  for (const [k, h] of Object.entries(holdSpec)) {
    if (!(h.goodSec > 0) || (h.wasteSec !== null && h.wasteSec <= h.goodSec)) fail('stations.json', `HOLD.hold.${k}`, '報廢時間要比保鮮時間長');
  }
  const staff = {} as Record<ClerkJob, ClerkSpec>;
  for (const s of raw.staff as ClerkSpec[]) {
    if (!isNonNegInt(s.hourlyWage)) fail('staff.json', `${s.id}.hourlyWage`, '需為非負整數');
    if (!(s.speed > 0)) fail('staff.json', `${s.id}.speed`, '需大於 0');
    staff[s.id] = { ...s, wage: s.hourlyWage * economy.day.openHours };
  }

  const c = raw.customers as Content['customers'] & { segments: SegmentSpec[] };
  const pacing = c.pacing ?? [{ id: 'FLAT', name: '平穩', until: 1, weight: 1 }];
  let prevUntil = 0;
  pacing.forEach((ph, i) => {
    if (!(ph.until > prevUntil && ph.until <= 1)) fail('customers.json', `pacing[${i}].until`, '需遞增且不超過 1');
    if (!(ph.weight > 0)) fail('customers.json', `pacing[${i}].weight`, '需大於 0');
    prevUntil = ph.until;
  });
  if (prevUntil !== 1) fail('customers.json', 'pacing', '最後一段的 until 要是 1');
  for (const seg of c.segments) {
    for (const p of Object.keys(seg.prefs)) {
      if (!recipes[p as ProductId]) fail('customers.json', `${seg.id}.prefs`, `未知品項 ${p}`);
    }
  }

  const rawMap = raw.map as RawMap;
  const map = parseMap(rawMap, allStations, staff, 'map_initial.json');
  const stations = Object.fromEntries(Object.entries(allStations).filter(([id]) => id in map.stations)) as Record<StationId, StationSpec>;
  const shop = parseShop(raw.shop ?? shopJson);

  return {
    version: CONTENT_VERSION,
    upgrades: [],
    shop,
    rawMap,
    allStations,
    recipes,
    stock,
    stations,
    segments: c.segments,
    staff,
    customers: {
      demand: c.demand,
      acceptance: c.acceptance,
      queueCapacity: c.queueCapacity,
      shelfWaitSec: c.shelfWaitSec,
      seatSec: c.seatSec,
      walkSpeed: c.walkSpeed,
      pacing,
    },
    economy,
    map,
  };
}

function parseShop(raw: unknown): ShopSpec {
  const r = raw as Omit<ShopSpec, 'upgrades' | 'ads'> & { upgrades: UpgradeSpec[]; ads: AdSpec[] };
  for (const u of r.upgrades) if (!isNonNegInt(u.cost) || !isNonNegInt(u.fixedPerDay)) fail('shop.json', u.id, '費用需為非負整數');
  for (const a of r.ads) {
    if (!isNonNegInt(a.cost)) fail('shop.json', `${a.id}.cost`, '需為非負整數');
    if (!a.boost.length || a.boost.some((b) => !(b > 0))) fail('shop.json', `${a.id}.boost`, '每天的效果要大於 0');
  }
  return {
    ...r,
    upgrades: Object.fromEntries(r.upgrades.map((u) => [u.id, u])) as Record<UpgradeId, UpgradeSpec>,
    ads: Object.fromEntries(r.ads.map((a) => [a.id, a])) as Record<AdId, AdSpec>,
  };
}

/** 讀一份格局並檢查動線。 */
export function parseMap(m: RawMap, stations: Record<StationId, StationSpec>, staff: Record<ClerkJob, ClerkSpec>, file: string): MapSpec {
  const height = m.rows.length;
  const width = m.rows[0]?.length ?? 0;
  if (m.rows.some((r) => r.length !== width)) fail(file, 'rows', '每列長度需一致');
  const walls = m.rows.map((row) => [...row].map((ch) => ch === '#'));
  if (m.zones.length !== height || m.zones.some((r) => r.length !== width)) fail(file, 'zones', '大小要跟 rows 一樣');
  const zones = m.zones.map((row, y) =>
    [...row].map((ch, x) => ZONE_CHARS[ch] ?? fail(file, `zones[${y}]`, `第 ${x} 格的「${ch}」不是已知區域`)),
  );
  const mapStations = {} as Record<StationId, MapStation>;
  for (const [id, s] of Object.entries(m.stations)) {
    if (!stations[id as StationId]) fail(file, `stations.${id}`, '找不到站點定義');
    mapStations[id as StationId] = {
      cell: toCell(s.cell, file, `stations.${id}.cell`),
      access: s.access.map((a, i) => toCell(a, file, `stations.${id}.access[${i}]`)),
    };
  }
  for (const s of Object.values(stations)) {
    if (!s.optional && !mapStations[s.id]) fail(file, 'stations', `地圖缺少站點 ${s.id}`);
  }

  const map: MapSpec = {
    id: m.id,
    width,
    height,
    walls,
    zones,
    spawn: toCell(m.spawn, file, 'spawn'),
    door: toCell(m.door, file, 'door'),
    exit: toCell(m.exit, file, 'exit'),
    stations: mapStations,
    queueCells: m.queueCells.map((q, i) => toCell(q, file, `queueCells[${i}]`)),
    pickupCells: m.pickupCells.map((q, i) => toCell(q, file, `pickupCells[${i}]`)),
    seatCells: Object.fromEntries(
      Object.keys(mapStations)
        .filter((id) => stations[id as StationId].kind === 'TABLE')
        .map((id) => [id, toCell(m.seatCells[id], file, `seatCells.${id}`)]),
    ),
    shelfBrowseCells: {
      SHELF_A: toCell(m.shelfBrowseCells.SHELF_A, file, 'shelfBrowseCells.SHELF_A'),
      SHELF_B: toCell(m.shelfBrowseCells.SHELF_B, file, 'shelfBrowseCells.SHELF_B'),
    },
    shelfLineCells: {
      SHELF_A: toCell(m.shelfLineCells.SHELF_A, file, 'shelfLineCells.SHELF_A'),
      SHELF_B: toCell(m.shelfLineCells.SHELF_B, file, 'shelfLineCells.SHELF_B'),
    },
    standbyCells: Object.fromEntries(
      Object.keys(staff).map((j) => [j, toCell(m.standbyCells[j], file, `standbyCells.${j}`)]),
    ) as Record<ClerkJob, Cell>,
    pausedCells: m.pausedCells.map((q, i) => toCell(q, file, `pausedCells[${i}]`)),
  };
  validateLayout(map, file);
  return map;
}

/** 只看格局：這格能不能走。staff = 店長或店員。 */
export function cellOpen(map: MapSpec, c: Cell, staff: boolean): boolean {
  const z = map.zones[c.y]?.[c.x];
  if (!z || z === 'WALL' || z === 'COUNTER' || map.walls[c.y]![c.x]) return false;
  if (!staff && z !== 'FRONT') return false;
  for (const s of Object.values(map.stations)) if (s.cell.x === c.x && s.cell.y === c.y) return false;
  return true;
}

/**
 * GDD 8.1、8.2：員工與顧客通行權限不同。
 * 店長要能走到每個站點的操作面；顧客只在外場走，而且從入口走得到排隊、取餐、座位、貨架和出口；
 * 內場與外場只能靠出入口相通；客人站定的每一格旁邊都要留得出路，不會被別人圍死。
 */
export function validateLayout(map: MapSpec, file = 'map_initial.json'): void {
  const key = (c: Cell) => `${c.x},${c.y}`;
  const steps = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  const reach = (from: Cell, open: (c: Cell) => boolean) => {
    const seen = new Set<string>([key(from)]);
    const q = [from];
    while (q.length) {
      const c = q.shift()!;
      for (const d of steps) {
        const n = { x: c.x + d[0], y: c.y + d[1] };
        if (open(n) && !seen.has(key(n))) {
          seen.add(key(n));
          q.push(n);
        }
      }
    }
    return seen;
  };
  const staffOpen = (c: Cell) => cellOpen(map, c, true);
  const guestOpen = (c: Cell) => cellOpen(map, c, false);
  const zone = (c: Cell) => map.zones[c.y]![c.x]!;
  if (!staffOpen(map.spawn)) fail(file, 'spawn', '出生點被擋住');
  const fromSpawn = reach(map.spawn, staffOpen);
  for (const [id, s] of Object.entries(map.stations)) {
    if (!s.access.some((a) => fromSpawn.has(key(a)))) fail(file, `stations.${id}.access`, `店長走不到「${id}」的服務格`);
  }
  for (const [job, c] of Object.entries(map.standbyCells)) {
    if (!fromSpawn.has(key(c))) fail(file, `standbyCells.${job}`, '店員走不到待命格');
  }
  map.pausedCells.forEach((c, i) => {
    if (!fromSpawn.has(key(c))) fail(file, `pausedCells[${i}]`, '店員走不到');
  });
  if (!guestOpen(map.door)) fail(file, 'door', '入口要在外場');
  const fromDoor = reach(map.door, guestOpen);
  const stays: [string, Cell[]][] = [
    ['queueCells', map.queueCells],
    ['pickupCells', map.pickupCells],
    ['seatCells', Object.values(map.seatCells)],
    ['shelfBrowseCells', Object.values(map.shelfBrowseCells)],
  ];
  for (const [field, cells] of [...stays, ['shelfLineCells', Object.values(map.shelfLineCells)] as [string, Cell[]], ['exit', [map.exit]] as [string, Cell[]]]) {
    cells.forEach((c, i) => {
      if (!fromDoor.has(key(c))) fail(file, `${field}[${i}]`, `顧客從入口走不到 (${c.x},${c.y})`);
    });
  }
  // 內場和外場不能直接相連
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      if (zone({ x, y }) !== 'INNER' || !staffOpen({ x, y })) continue;
      for (const d of steps) {
        const n = { x: x + d[0], y: y + d[1] };
        const z = map.zones[n.y]?.[n.x];
        if ((z === 'FRONT' || z === 'APRON') && staffOpen(n)) fail(file, `zones[${y}]`, `內場 (${x},${y}) 直接通到外場，要用檯面或出入口隔開`);
      }
    }
  }
  // 所有客人都站定時，每個人仍走得到出口
  const stayKeys = new Set(stays.flatMap(([, cells]) => cells.map(key)));
  const lanes = reach(map.exit, (c) => guestOpen(c) && !stayKeys.has(key(c)));
  for (const [field, cells] of stays) {
    cells.forEach((c, i) => {
      if (!steps.some((d) => lanes.has(key({ x: c.x + d[0], y: c.y + d[1] })))) fail(file, `${field}[${i}]`, `客人站在 (${c.x},${c.y}) 會被圍住，走不出去`);
    });
  }
}

let cached: Content | null = null;
export function getContent(): Content {
  if (!cached) cached = loadContent();
  return cached;
}
