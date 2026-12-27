export type Money = number;
export type Tick = number;
export interface Cell { x: number; y: number }

export type CourseKind = 'PT' | 'GROUP';
/** 課表上的一格：這個時段這位教練開放什麼。 */
export type SlotKind = CourseKind | 'TRIAL' | 'REST';
/** 一堂課裡的項目。WARM 和 CORE 固定在頭尾，中間四個不能重複。 */
export type ItemKind = 'WARM' | 'SQUAT' | 'PULLDOWN' | 'DUMBBELL' | 'KETTLEBELL' | 'BALL' | 'SLED' | 'BOX' | 'LUNGE' | 'ROPE' | 'YOGABALL' | 'BALLPLANK' | 'BENCH' | 'ROW' | 'CURL' | 'HEXBAR' | 'PLATE' | 'RINGS' | 'TRX' | 'BAG' | 'BIKE' | 'CORE';
/** 一堂課的一段：做什麼、學員站哪、教練站哪。 */
/** 一站：做什麼、學員站哪、教練站哪。at 是人實際畫在哪（在器材上，可以有小數），rest 是兩人輪流時休息的位子，mat 是第幾張瑜伽墊。 */
export interface Station { item: ItemKind; member: Cell; coach: Cell; at?: Cell; rest?: Cell; mat?: number }
export type SpaceKind = 'RACK' | 'FLOOR';
export type PayMode = 'COMMISSION' | 'BASE';
/** 客人從哪來。PARTNER 寫的是系列裡別家店的代號，這一版不會出現。 */
export type Source = 'WALK_IN' | 'AD' | 'REFERRAL' | `PARTNER:${string}`;

export interface Member {
  id: string;
  name: string;
  kind: CourseKind;
  goal: string;
  /** 習慣的時段（0 起算）。 */
  prefSlot: number;
  /** 一週哪幾天來（0 = 週一）。 */
  weekdays: number[];
  needsRack: boolean;
  /** 習慣 0–100。 */
  habit: number;
  /** 堂數卡剩幾堂；單堂付費的人是 0。 */
  credits: number;
  /** 這張卡每堂值多少（買的時候決定，不會因為調價改變）。 */
  creditValue: Money;
  /** 這張卡一共幾堂。0.8 以前的卡都是 10 堂，沒有這一格。 */
  cardSize?: number;
  payMode: 'CARD' | 'SINGLE';
  missStreak: number;
  lessons: number;
  joinedDay: number;
  source: Source;
  look: number;
}

export interface Lead {
  id: string;
  name: string;
  kind: CourseKind;
  goal: string;
  prefSlot: number;
  needsRack: boolean;
  source: Source;
  look: number;
}

/** PT、GROUP 是單堂價；ptCards 是一對一 10、20、30 堂卡的每堂價；discount 只用在團課的 10 堂卡。 */
export interface Prices { PT: Money; GROUP: Money; ptCards: Money[]; discount: number }
export interface HiredCoach { id: string; pay: PayMode; sinceDay: number; payChangedDay: number }

/** 開店投入：開店前就花掉的錢，不算進每天的盈虧，另外記來看什麼時候回本。 */
export interface SetupCost { item: string; name: string; count: number; /** 量詞。 */ measure: string; unit: Money }

export interface DayPlan {
  /** 每位教練 10 格。key 是教練代號。 */
  schedule: Record<string, SlotKind[]>;
  prices: Prices;
  acceptNew: boolean;
  ad: boolean;
}

export type BookingStatus = 'WAIT' | 'NOW' | 'DONE';
export interface Booking {
  id: string;
  slot: number;
  coachId: string;
  kind: 'PT' | 'GROUP' | 'TRIAL';
  space: SpaceKind;
  memberIds: string[];
  leadIds: string[];
  status: BookingStatus;
}

export type LedgerCategory =
  | 'CARD_SALE' // 賣堂數卡：現金增加，同額變成欠課
  | 'LESSON_CARD' // 上完一堂：欠課減少，這時才算收入
  | 'LESSON_SINGLE' // 單堂付費：現金和收入同時發生
  | 'TRIAL'
  | 'REFUND' // 退費：現金減少
  | 'REFUND_FEE' // 退費手續費：從欠課變成收入
  | 'WAGE'
  | 'FIXED'
  | 'AD';
export interface LedgerEntry {
  id: string; day: number; eventId: string; category: LedgerCategory; amount: Money;
  cashDelta: Money; deferredDelta: Money; incomeDelta: Money; note?: string;
}

export type LeaveReason = 'NO_SLOT' | 'HABIT' | 'NO_RENEW' | 'SINGLE';
export interface DayReport {
  day: number;
  revenue: Money; wage: Money; fixed: Money; ad: Money; profit: Money;
  cardSales: Money; refunds: Money;
  cashEnd: Money; deferredEnd: Money; owedLessons: number; usable: Money;
  lessons: number; visits: number;
  booked: string[]; missed: { id: string; name: string; slot: number; kind: CourseKind }[];
  joined: { name: string; kind: CourseKind; source: Source; card: boolean; /** 買幾堂的卡。 */ size?: number }[];
  left: { name: string; reason: LeaveReason; refund: Money }[];
  renewed: string[]; renewAsked: number;
  /** 跟 renewed 同順序，各續了幾堂；0.8 以前的結算沒有這一格。 */
  renewedSize?: number[];
  leads: number; leadsLost: number; leadsBySource: Record<string, number>;
  coachPay: { id: string; name: string; lessons: number; value: Money; pay: Money }[];
  tips: number;
  star: number | null; reputation: number; members: number;
  rescue: boolean;
  /** 有教練有空、卻因為深蹲架被占而約不到的人數。舊存檔的結算沒有這一格。 */
  rackShort?: number;
}

export interface GameState {
  schemaVersion: 6;
  contentVersion: string;
  priceBasis: string;
  gameSeed: string;
  day: number;
  cash: Money;
  reputation: number;
  members: Member[];
  /** 請來的教練，照請的順序；最多 economy.coach.maxHired 位。 */
  coaches: HiredCoach[];
  /** 現在有幾座深蹲架。 */
  racks: number;
  /** 開店投入的明細。 */
  setup: SetupCost[];
  plan: DayPlan;
  /** 教練在的時候的課表，離開後再請人可以接著用。 */
  nextId: number;
  usedNames: string[];
  founders: string[];
  totals: { joined: number; left: number; profit: Money; lessons: number };
  reports: DayReport[];
  monthSeen: boolean;
  introSeen: boolean;
}
