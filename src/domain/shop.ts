import { parseMap, type Content, type RawMap } from './content';
import type { AdId, AdRun, AdSpec, ClerkJob, DayPlan, GameState, OldClerkJob, StockId, UpgradeId } from './types';

/**
 * 經營決定：擴店、廣告、班表。
 * 擴店不讓玩家自由擺家具，每種組合對應一份固定格局，載入時一樣會檢查動線（validateLayout）。
 */
export const UPGRADE_IDS: UpgradeId[] = ['SEATS', 'DUAL', 'HALL'];
export const AD_IDS: AdId[] = ['SOCIAL', 'FLYER', 'FOODIE'];
export const JOBS: ClerkJob[] = ['CASHIER', 'SERVER', 'GRIND', 'STEAM', 'FLOOR'];

const cache = new WeakMap<Content, Map<string, Content>>();

/** 有這些擴充時的店：格局、機器、容量、固定費。沒有擴充就是原本的店。 */
export function shopContent(content: Content, upgrades: readonly UpgradeId[]): Content {
  const base = content.base ?? content;
  const have = UPGRADE_IDS.filter((u) => upgrades.includes(u));
  if (!have.length) return base;
  let byKey = cache.get(base);
  if (!byKey) cache.set(base, (byKey = new Map()));
  const key = have.join('+');
  let c = byKey.get(key);
  if (!c) byKey.set(key, (c = build(base, have)));
  return c;
}

function build(base: Content, have: UpgradeId[]): Content {
  const on = (u: UpgradeId) => have.includes(u);
  const c: Content = { ...base, base, upgrades: have, economy: { ...base.economy }, customers: { ...base.customers }, stock: { ...base.stock } };
  c.map = parseMap(layout(base.rawMap, have), base.allStations, base.staff, `map(${have.join('+')})`);
  c.stations = Object.fromEntries(Object.entries(base.allStations).filter(([id]) => id in c.map.stations)) as Content['stations'];
  for (const u of have) c.economy.fixedCostPerDay += base.shop.upgrades[u].fixedPerDay;
  c.economy.seats = Object.keys(c.map.seatCells).length;
  if (on('SEATS')) c.economy.cleanCups += 4;
  if (on('DUAL')) {
    c.stations.ESPRESSO = { ...c.stations.ESPRESSO, durationSec: c.stations.ESPRESSO_2.durationSec! };
    c.stations.GRINDER = { ...c.stations.GRINDER, durationSec: 1.2 };
    c.stations.SERVE = { ...c.stations.SERVE, capacity: (c.stations.SERVE.capacity ?? 3) + 1 };
    c.stations.HOLD = { ...c.stations.HOLD, capacity: (c.stations.HOLD.capacity ?? 3) + 1 };
  }
  if (on('HALL')) {
    c.customers.queueCapacity = c.map.queueCells.length;
    for (const id of Object.keys(c.stock) as StockId[]) c.stock[id] = { ...c.stock[id], storageCap: Math.round(c.stock[id].storageCap * 1.5) };
    for (const id of ['SHELF_A', 'SHELF_B'] as const) c.stations[id] = { ...c.stations[id], capacity: 6 };
    c.shop = { ...base.shop, maxClerks: base.shop.maxClerks + 1 };
  }
  return c;
}

/**
 * 每種擴充怎麼改格局。加大店面是外場往右擴兩欄：斜俯視時新的地方落在畫面右下，
 * 直式手機不用把鏡頭拉遠就裝得下。
 */
function layout(raw: RawMap, have: UpgradeId[]): RawMap {
  const m = structuredClone(raw);
  const dual = have.includes('DUAL');
  const hall = have.includes('HALL');
  const put = (c: [number, number], ch: string) => {
    const row = m.rows[c[1]]!;
    m.rows[c[1]] = row.slice(0, c[0]) + ch + row.slice(c[0] + 1);
  };
  const table = (id: string, cell: [number, number], seat: [number, number]) => {
    put(cell, 'T');
    // 收杯子就站在客人剛空出來的座位
    m.stations[id] = { cell, access: [seat] };
    m.seatCells[id] = seat;
  };
  if (hall) {
    const front = (y: number) => y >= 5 && y < m.rows.length - 1;
    m.rows = m.rows.map((r, y) => `${r.slice(0, -1)}${front(y) ? '..' : '##'}#`);
    m.zones = m.zones.map((r, y) => `${r.slice(0, -1)}${front(y) ? 'FF' : '##'}#`);
    // 隊伍靠右牆排，轉角空一格；左邊整排留給等不下去要離開的人
    m.queueCells = [[8, 5], [9, 5], [10, 6], [10, 7], [10, 8], [10, 9], [10, 10]];
  }
  if (dual) {
    m.rows[1] = `#BGEEMH..${m.rows[1]!.slice(9)}`;
    m.stations.ESPRESSO_2 = { cell: [4, 1], access: [[4, 2]] };
    m.stations.MILK = { cell: [5, 1], access: [[5, 2]] };
    m.stations.HOLD = { cell: [6, 1], access: [[6, 2], [7, 1]] };
    m.standbyCells.STEAM = [7, 2];
    m.pausedCells = [[8, 2], [8, 1], [7, 1]];
  }
  if (dual || hall) {
    // 原本兩張桌子往後移，檯面前空出兩排等餐的位置，中間留走道
    put([4, 7], '.');
    put([5, 7], '.');
    table('TABLE_1', [5, 8], [4, 8]);
    table('TABLE_2', [5, 9], [4, 9]);
    m.pickupCells = [[4, 5], [5, 5], [6, 5], [4, 7], [5, 7], [6, 7]];
  }
  // 新桌子的座位旁邊都留一條走道；加大店面後排到右邊新的地方
  const spots: [[number, number], [number, number]][] = hall
    ? [[[8, 7], [7, 7]], [[8, 8], [7, 8]], [[8, 9], [7, 9]]]
    : [[[1, 9], [2, 9]], [[1, 10], [2, 10]]];
  const extra = [...(have.includes('SEATS') ? ['TABLE_3', 'TABLE_4'] : []), ...(hall ? ['TABLE_5'] : [])];
  extra.forEach((id, i) => table(id, ...spots[i]!));
  return m;
}

export function ownedUpgrades(state: GameState): UpgradeId[] {
  return (state.upgrades ?? []).map((u) => u.id);
}

/** 照這份計畫開店時的店（含今天開店前完工的擴店）。 */
export function shopFor(content: Content, state: GameState, plan?: Pick<DayPlan, 'build' | 'rescue'> | null): Content {
  return shopContent(content, [...ownedUpgrades(state), ...(plan && !plan.rescue ? plan.build ?? [] : [])]);
}

/** 0.6.0 以前的洗杯、補貨併成外場。 */
const newJob = (j: OldClerkJob): ClerkJob => (j === 'CLEAN' || j === 'RESTOCK' ? 'FLOOR' : j);

/** 今天上班的店員；舊計畫只有 clerk 一位。 */
export function planClerks(plan: Pick<DayPlan, 'clerk' | 'clerks' | 'rescue'>): ClerkJob[] {
  if (plan.rescue) return [];
  return plan.clerks ?? (plan.clerk ? [newJob(plan.clerk)] : []);
}

/** 玩家想排的班表，不管今天付不付得起。 */
export function planRoster(plan: DayPlan): ClerkJob[] {
  return plan.roster ?? plan.clerks ?? (plan.clerk ? [newJob(plan.clerk)] : []);
}

export function setClerks(plan: DayPlan, jobs: ClerkJob[]): void {
  delete plan.clerk;
  plan.clerks = [...jobs];
  plan.roster = [...jobs];
}

/** 同一種廣告 7 天內再買，效果減半。 */
export function adFactor(content: Content, state: GameState, id: AdId): number {
  const last = state.adBought?.[id];
  return last !== undefined && state.day - last < content.shop.adRepeatDays ? content.shop.adRepeatFactor : 1;
}

/** 照這份計畫，今天有哪個廣告在跑。保底開店時暫停、不倒扣天數。 */
export function runningAd(content: Content, state: GameState, plan?: Pick<DayPlan, 'ad' | 'rescue'> | null): AdRun | null {
  if (plan?.rescue) return null;
  if (state.ad) return state.ad;
  if (plan?.ad) return { id: plan.ad, boughtDay: state.day, daysDone: 0, factor: adFactor(content, state, plan.ad) };
  return null;
}

export function adSpec(content: Content, id: AdId): AdSpec {
  return content.shop.ads[id];
}

/** 今天的廣告多帶幾成客人。 */
export function adBoost(content: Content, run: AdRun | null): number {
  return run ? (adSpec(content, run.id).boost[run.daysDone] ?? 0) * run.factor : 0;
}

/** 跑完一天：最後一天跑完就結束。 */
export function adAfterDay(content: Content, run: AdRun | null): AdRun | null {
  if (!run) return null;
  const next = { ...run, daysDone: run.daysDone + 1 };
  return next.daysDone >= adSpec(content, run.id).boost.length ? null : next;
}

/** 今天花在擴店和廣告的錢。 */
export function investCost(content: Content, plan: DayPlan): number {
  if (plan.rescue) return 0;
  const s = content.shop;
  return (plan.build ?? []).reduce((a, u) => a + s.upgrades[u].cost, 0) + (plan.ad ? s.ads[plan.ad].cost : 0);
}

/** 這個擴店現在能不能買；不能就說原因。 */
export function buildBlocked(content: Content, state: GameState, plan: Pick<DayPlan, 'build'>, id: UpgradeId): string | null {
  const have = new Set([...ownedUpgrades(state), ...(plan.build ?? []).filter((u) => u !== id)]);
  if (ownedUpgrades(state).includes(id)) return '已經有了';
  const spec = content.shop.upgrades[id];
  if (spec.needsAny.length && !spec.needsAny.some((u) => have.has(u))) {
    return `要先有${spec.needsAny.map((u) => content.shop.upgrades[u].name).join('或')}`;
  }
  return null;
}

/** 所有擴充組合（測試用）。 */
export const ALL_SHOPS: UpgradeId[][] = [[], ['SEATS'], ['DUAL'], ['SEATS', 'DUAL'], ['SEATS', 'HALL'], ['DUAL', 'HALL'], ['SEATS', 'DUAL', 'HALL']];

