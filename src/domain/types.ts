export type ID = string;
export type Money = number; // 整數遊戲元
export type Tick = number;
export interface Cell {
  x: number;
  y: number;
}

export type StockId = 'BEAN' | 'FRESH_MILK' | 'BOTTLED_MILK' | 'COOKIE' | 'TAKEOUT_CUP';
export type ProductId = 'DR01' | 'DR02' | 'RET01' | 'RET02';
export type RetailId = 'RET01' | 'RET02';
export type SegmentId = 'OFFICE' | 'STUDENT' | 'ELDER';
export type StationId =
  | 'GRINDER'
  | 'ESPRESSO'
  | 'MILK'
  | 'WASH'
  | 'SERVE'
  | 'CASHIER'
  | 'STORAGE'
  | 'SHELF_A'
  | 'SHELF_B'
  | 'TABLE_1'
  | 'TABLE_2'
  | 'HOLD';
export type StationKind =
  | 'GRINDER'
  | 'ESPRESSO'
  | 'MILK'
  | 'WASH'
  | 'SERVE'
  | 'CASHIER'
  | 'STORAGE'
  | 'SHELF'
  | 'TABLE'
  | 'HOLD';

/** 可以放上置物檯的東西：咖啡粉、濃縮（加水就是美式）、奶泡、合成好的拿鐵。 */
export type HoldKind = 'GROUNDS' | 'ESPRESSO' | 'MILK' | 'LATTE';
export interface HoldSpec {
  goodSec: number;
  penalty: number;
  wasteSec: number | null;
}

/** 店員一次只做一種工作（GDD 9.2）。 */
export type ClerkJob = 'CASHIER' | 'CLEAN' | 'RESTOCK' | 'GRIND' | 'STEAM';
export interface ClerkSpec {
  id: ClerkJob;
  name: string;
  hourlyWage: Money;
  /** 一個營業日的薪水 = 時薪 × 營業日代表的分鐘數（載入時算好）。 */
  wage: Money;
  speed: number;
  desc: string;
}

export interface RecipeSpec {
  id: ProductId;
  name: string;
  short: string;
  kind: 'DRINK' | 'RETAIL';
  basePrice: Money;
  ingredients?: { stockId: StockId; qty: number }[];
  needsMilk?: boolean;
  stockId?: StockId;
  unlockDay: number;
}

export interface StockSpec {
  id: StockId;
  name: string;
  /** 每一份的進價。 */
  portionCost: Money;
  /** 眼前的一份代表全天 dayScale 份；這是那一批的進價，庫存與帳本都用它。 */
  unitCost: Money;
  shelfLifeDays: number | null;
  initialPurchase: number;
  storageCap: number;
  plannable: boolean;
}

export interface StationSpec {
  id: StationId;
  kind: StationKind;
  name: string;
  startSec: number;
  durationSec?: number;
  goodWindowSec?: number;
  degradePenalty?: number;
  wasteAfterSec?: number | null;
  capacity?: number;
  carryMax?: number;
  deliverSec?: number;
  product?: RetailId;
  hold?: Record<HoldKind, HoldSpec>;
}

export interface SegmentSpec {
  id: SegmentId;
  name: string;
  badge: string;
  patienceSec: number;
  k: number;
  weight: number;
  window: [number, number];
  prefs: Partial<Record<ProductId, number>>;
  dineIn: number;
  takeoutIfNoSeat: number;
  substitute: number;
}

export interface InventoryLot {
  lotId: ID;
  stockId: StockId;
  qty: number;
  unitCost: Money;
  arrivalDay: number;
  expiryDay: number | null;
}

export type LedgerCategory = 'SALE' | 'TIP' | 'PURCHASE' | 'COGS' | 'WASTE' | 'FIXED' | 'WAGE' | 'RESCUE';

export interface LedgerEntry {
  id: ID;
  day: number;
  eventId: ID;
  cashDelta: Money;
  inventoryCostDelta: Money;
  category: LedgerCategory;
  amount: Money;
  orderId?: ID;
  note?: string;
}

export interface DayPlan {
  day: number;
  lattePrice: Money; // 拿鐵售價
  purchase: Record<StockId, number>;
  rescue: boolean;
  /** 今天請的店員；沒請就不填（舊存檔也沒有這欄）。 */
  clerk?: ClerkJob;
}

export type LossReason =
  | 'price_rejected'
  | 'out_of_stock'
  | 'queue_full'
  | 'no_seat'
  | 'queue_timeout'
  | 'order_timeout'
  | 'shelf_empty'
  | 'closed';

export interface ReviewCard {
  segmentName: string;
  stars: number;
  text: string;
}

export interface DayMetrics {
  effectiveTicks: number;
  walkTicks: number;
  stationWaitTicks: number;
  stationBusyTicks: Partial<Record<StationId, number>>;
  successWaitTicks: number[];
  failWaitTicks: number[];
  candidates: number;
  accepted: number;
  delivered: number;
  retailSold: number;
  drinksSold: Record<'DR01' | 'DR02', number>;
  lost: Record<LossReason, number>;
  stockoutByProduct: Partial<Record<ProductId, number>>;
  priceRejectByProduct: Partial<Record<ProductId, number>>;
  qualitySum: number;
  qualityCount: number;
  satisfaction: number[];
  /** 以下三項 0.5.0 才有，舊存檔的結算沒有。 */
  clerkTasks?: number;
  holdPut?: number;
  holdWasted?: number;
}

export interface DayReport {
  /** 金額是眼前營業的幾倍（整天結算）；0.6.0 以前的日報沒有，代表沒有放大。 */
  dayScale?: number;
  day: number;
  seed: string;
  rescue: boolean;
  lattePrice: Money;
  cashStart: Money;
  itemRevenue: Money;
  tips: Money;
  revenue: Money;
  cogs: Money;
  waste: Money;
  fixed: Money;
  /** 店員日薪與工作；0.5.0 才有。 */
  wage?: Money;
  clerk?: ClerkJob;
  profit: Money;
  cashEnd: Money;
  inventoryValue: Money;
  reputationBefore: number;
  scoreToday: number | null;
  reputationAfter: number;
  metrics: DayMetrics;
  reviews: ReviewCard[];
  diagnosis: { title: string; detail: string }[];
  expired: { stockId: StockId; qty: number; cost: Money }[];
}

/** 跨日保存的店鋪狀態（打烊後的快照）。 */
export interface GameState {
  schemaVersion: 1;
  contentVersion: string;
  gameSeed: string;
  day: number;
  cash: Money;
  reputation: number;
  lots: InventoryLot[];
  lattePrice: Money;
  tutorialDone: boolean;
  nextLotSeq: number;
  /** 金額用哪一版物價；沒有這欄的是 0.5.0 以前的存檔。 */
  priceBasis?: string;
  reports: Record<number, DayReport>;
  lastPlan: DayPlan | null;
}
