import type { Content } from './content';
import { guestsLost, reportClerks } from './report';
import { shopContent } from './shop';
import type { ClerkJob, DayReport, DayRow, GameState, Money, StationId, UpgradeId, WorkKind } from './types';

/** 收店報告「經營」那張卡的算法：只講今天看得到的事實，不預測請人或擴店一定賺多少。 */

/** 那天實際開的店（含當天完工的擴店）。 */
export function reportShop(content: Content, r: DayReport): Content {
  return shopContent(content, [...(r.upgrades ?? []), ...(r.build ?? [])]);
}

export interface Busy {
  name: string;
  /** 0–100，忙碌時間占營業時間幾成。 */
  pct: number;
}

/** 誰最忙：店長、每位店員、義式機。 */
export function busyList(content: Content, r: DayReport): Busy[] {
  const m = r.metrics;
  const eff = Math.max(1, m.effectiveTicks);
  const pct = (t: number) => Math.min(100, Math.round((100 * t) / eff));
  const out: Busy[] = [];
  if (m.playerTicks) out.push({ name: '店長', pct: pct(Object.values(m.playerTicks).reduce((a, v) => a + (v ?? 0), 0)) });
  for (const j of reportClerks(r)) if (m.staff?.[j]) out.push({ name: `店員${content.staff[j].name}`, pct: pct(m.staff[j]!.busyTicks) });
  const heads = (['ESPRESSO', 'ESPRESSO_2'] as StationId[]).filter((h) => reportShop(content, r).stations[h]);
  out.push({ name: heads.length > 1 ? '義式機（兩個頭平均）' : '義式機', pct: pct(heads.reduce((a, h) => a + (m.stationBusyTicks[h] ?? 0), 0) / heads.length) });
  return out;
}

/** 今天卡在哪裡，以及明天可以動的決定。 */
export function bottleneck(content: Content, r: DayReport): { title: string; detail: string } {
  const m = r.metrics;
  const shop = reportShop(content, r);
  const have = new Set<UpgradeId>(shop.upgrades);
  const eff = Math.max(1, m.effectiveTicks);
  const clerks = reportClerks(r);
  const name = (j: ClerkJob) => content.staff[j].name;
  const buy = (ids: UpgradeId[]) => {
    const left = ids.filter((u) => !have.has(u)).map((u) => content.shop.upgrades[u].name);
    return left.length ? `「${left.join('」或「')}」` : '';
  };
  const slow = m.lost.queue_full + m.lost.queue_timeout + m.lost.order_timeout;
  const seats = m.lost.no_seat;
  const goods = m.lost.shelf_empty + m.lost.out_of_stock;
  if (guestsLost(m) <= 1) {
    const more = buy(['SEATS', 'DUAL', 'HALL']);
    return { title: '進店的客人幾乎都接得住', detail: `想再多賺，得讓更多人上門：打廣告${more ? `，或考慮${more}` : ''}。` };
  }
  if (goods >= slow && goods >= seats) {
    if (m.lost.shelf_empty >= m.lost.out_of_stock) {
      return { title: `貨架空著，走掉 ${m.lost.shelf_empty} 位`, detail: clerks.includes('FLOOR') ? '外場店員來不及補。零售可以多進一點，或讓店長早點補。' : '店長騰不出手補貨。請一位外場，或自己在尖峰前先補滿。' };
    }
    return { title: `料不夠，走掉 ${m.lost.out_of_stock} 位`, detail: '明天多進一點豆子、鮮奶或外帶杯。打廣告或擴店那幾天用量會變多。' };
  }
  if (seats > slow) {
    const dirty = (100 * (m.dirtyTicks ?? 0)) / eff / Math.max(1, shop.economy.seats);
    if (dirty >= 15 && !clerks.includes('FLOOR')) return { title: `沒位子坐，走掉 ${seats} 位`, detail: '桌上常放著髒杯沒收。請一位外場，或自己有空就先收。' };
    const more = buy(['SEATS', 'HALL']);
    return { title: `沒位子坐，走掉 ${seats} 位`, detail: more ? `座位不夠用，${more}會多幾個位子。` : '座位都加了，尖峰還是會滿；收桌子快一點，位子就空得快。' };
  }
  const title = `等太久或排不進來，走掉 ${slow} 位`;
  const wait = (100 * (m.espressoWaitTicks ?? 0)) / eff;
  const full = (100 * (m.pickupFullTicks ?? 0)) / eff;
  const kinds = (Object.entries(m.playerTicks ?? {}) as [WorkKind, number][]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const player = (100 * kinds.reduce((a, [, v]) => a + v, 0)) / eff;
  const free = shop.shop.maxClerks - clerks.length;
  if (player >= 60 && free > 0 && kinds.length) {
    const top = kinds.filter(([j]) => !clerks.includes(j)).slice(0, 2).map(([j, v]) => `${name(j)} ${Math.round((100 * v) / eff)}%`);
    return { title, detail: `店長 ${Math.round(player)}% 的時間都在忙，花最多的是${top.join('、')}。請人接手其中一樣，尖峰會鬆很多。` };
  }
  if (wait >= 30 && !have.has('DUAL')) return { title, detail: `有 ${Math.round(wait)}% 的時間，單子在等義式機空出來。${buy(['DUAL'])}可以同時做兩杯。` };
  if (full >= 15 && !(have.has('DUAL') || have.has('HALL'))) return { title, detail: `有 ${Math.round(full)}% 的時間，等餐的地方站滿了，沒辦法再接單。${buy(['DUAL', 'HALL'])}會多幾個等餐的位置。` };
  if (player >= 60) return { title, detail: `店長 ${Math.round(player)}% 的時間都在忙，店員也請滿了。${buy(['HALL']) ? `${buy(['HALL'])}可以多請一位；` : ''}先別打廣告，等接得住再說。` };
  return { title, detail: `客人多半擠在尖峰那一段。${m.lost.queue_full ? '隊伍排滿時，新來的人會直接走。' : ''}先別打廣告，等接得住再說。` };
}

export interface InvestResult {
  id: UpgradeId;
  day: number;
  /** 完工前最多 3 天、最近最多 3 天的平均營業利潤。 */
  before: Money;
  after: Money;
  /** 照最近幾天多賺的算，總共要幾天回本；沒有多賺就是 null。 */
  payback: number | null;
  /** 比較的這段時間還有別的投資或班表變動。 */
  mixed: boolean;
}

/** 最近 7 天內完工的擴店，前後比一比；滿 2 天才比。 */
export function investResults(content: Content, state: GameState): InvestResult[] {
  const rows = state.history ?? [];
  const avg = (rs: DayRow[]) => Math.round(rs.reduce((a, r) => a + r.profit, 0) / rs.length);
  const today = state.day - 1;
  return (state.upgrades ?? []).flatMap((u) => {
    if (today - u.day > 7) return [];
    const b = rows.filter((r) => r.day < u.day).slice(-3);
    const a = rows.filter((r) => r.day >= u.day).slice(-3);
    if (!b.length || a.length < 2) return [];
    const gain = avg(a) - avg(b);
    const span = rows.filter((r) => r.day >= b[0]!.day);
    const mixed = span.some((r) => r.clerks !== span[0]!.clerks || (r.invest > 0 && r.day !== u.day));
    return [{ id: u.id, day: u.day, before: avg(b), after: avg(a), payback: gain > 0 ? Math.ceil(content.shop.upgrades[u.id].cost / gain) : null, mixed }];
  });
}

export interface MonthSummary {
  /** 第幾個月。 */
  month: number;
  from: number;
  to: number;
  revenue: Money;
  profit: Money;
  invest: Money;
  best: DayRow;
  /** 第一週、最後一週平均每天的營業利潤。 */
  firstWeek: Money;
  lastWeek: Money;
  cash: Money;
  rep: number;
}

/** 每 28 天的滿月結算；不是月底、或紀錄不滿一個月（舊存檔）就回傳 null。 */
export function monthSummary(content: Content, history: readonly DayRow[], day: number): MonthSummary | null {
  const n = content.shop.monthDays;
  if (day % n !== 0) return null;
  const rows = history.filter((r) => r.day > day - n && r.day <= day);
  if (rows.length < n) return null;
  const sum = (f: (r: DayRow) => number, rs = rows) => rs.reduce((a, r) => a + f(r), 0);
  return {
    month: day / n,
    from: day - n + 1,
    to: day,
    revenue: sum((r) => r.revenue),
    profit: sum((r) => r.profit),
    invest: sum((r) => r.invest),
    best: rows.reduce((a, r) => (r.profit > a.profit ? r : a)),
    firstWeek: Math.round(sum((r) => r.profit, rows.slice(0, 7)) / 7),
    lastWeek: Math.round(sum((r) => r.profit, rows.slice(-7)) / 7),
    cash: rows[rows.length - 1]!.cash,
    rep: rows[rows.length - 1]!.rep,
  };
}
