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
export type TableId = 'TABLE_1' | 'TABLE_2' | 'TABLE_3' | 'TABLE_4' | 'TABLE_5';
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
  | 'ESPRESSO_2'
  | TableId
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
export type ClerkJob = 'CASHIER' | 'SERVER' | 'GRIND' | 'STEAM' | 'FLOOR';
/** 0.6.0 以前洗杯、補貨是兩種工作，現在合成外場。 */
export type OldClerkJob = ClerkJob | 'CLEAN' | 'RESTOCK';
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
  /** 要擴店才有的站點。 */
  optional?: boolean;
}

/** 擴店方案（GDD 9.1 的 SEAT、E2 提前；HALL 是新增的）。 */
export type UpgradeId = 'SEATS' | 'DUAL' | 'HALL';
export interface UpgradeSpec {
  id: UpgradeId;
  name: string;
  cost: Money;
  fixedPerDay: Money;
  /** 要先有其中一個才能買；空的代表隨時可買。 */
  needsAny: UpgradeId[];
  /** 擴店後多出來的客人（眼前幾位）；原店的客數不變。 */
  guests: { count: number; dineIn: boolean; when: 'ALL' | 'CALM'; audience: Record<SegmentId, number> };
  desc: string;
  costNote: string;
}

export type AdId = 'SOCIAL' | 'FLYER' | 'FOODIE';
export interface AdSpec {
  id: AdId;
  name: string;
  cost: Money;
  /** 每天多出的來客比例，長度就是天數。 */
  boost: number[];
  audience: Record<SegmentId, number>;
  desc: string;
  costNote: string;
}
/** 正在跑的廣告。 */
export interface AdRun {
  id: AdId;
  boughtDay: number;
  /** 已經跑了幾天。 */
  daysDone: number;
  /** 太快重複買同一種，效果打折。 */
  factor: number;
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
  /** 0.6.0 以前的欄位：只請一位。新的計畫用 clerks；兩個都有時看 clerks（見 planClerks）。 */
  clerk?: OldClerkJob;
  /** 今天上班的店員，每種工作最多一位，先排的在前。 */
  clerks?: ClerkJob[];
  /** 玩家排的班表；自動營業付不出薪水時 clerks 會比它少。 */
  roster?: ClerkJob[];
  /** 今天開店前完工的擴店。 */
  build?: UpgradeId[];
  /** 今天開始跑的廣告。 */
  ad?: AdId;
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
  /** 以下 0.7.0 才有。每位店員做了幾件事、忙了幾個 tick。 */
  staff?: Partial<Record<ClerkJob, { tasks: number; busyTicks: number }>>;
  /** 店長的時間花在哪一類工作（tick）。 */
  playerTicks?: Partial<Record<WorkKind, number>>;
  /** 有單在等濃縮、但每個萃取頭都在忙的 tick。 */
  espressoWaitTicks?: number;
  /** 收銀因為取餐區站滿而停住的 tick。 */
  pickupFullTicks?: number;
  /** 桌上放著髒杯、不能坐的 tick（每張桌子各算）。 */
  dirtyTicks?: number;
  /** 廣告帶來的客人；margin 是全天毛利。 */
  ad?: { came: number; served: number; lost: number; margin: Money };
  holdPut?: number;
  holdWasted?: number;
}

/** 店長的時間花在哪一類工作；分類跟店員一樣，才能說請誰有用。 */
export type WorkKind = ClerkJob;

/** 每天留一行，日報清掉後還查得到。金額都是全天。 */
export interface DayRow {
  day: number;
  revenue: Money;
  profit: Money;
  cash: Money;
  star: number | null;
  rep: number;
  /** 眼前進店、走掉的客人數。 */
  guests: number;
  lost: number;
  clerks: number;
  invest: Money;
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
  clerk?: OldClerkJob;
  clerks?: ClerkJob[];
  /** 排了班但付不出薪水、今天沒上班的店員。 */
  resting?: ClerkJob[];
  /** 今天花在擴店和廣告的錢，不算在營業利潤裡。 */
  invest?: Money;
  build?: UpgradeId[];
  adRun?: AdRun;
  upgrades?: UpgradeId[];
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
  /** 以下 0.7.0 才有，舊存檔讀取時補上。 */
  upgrades?: { id: UpgradeId; day: number }[];
  ad?: AdRun | null;
  /** 每種廣告上次是哪天買的。 */
  adBought?: Partial<Record<AdId, number>>;
  history?: DayRow[];
}
