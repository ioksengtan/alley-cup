import { TICKS_PER_SEC } from '../core/game_clock';
import type { Content } from './content';
import { planClerks } from './shop';
import type { DaySummary } from './ledger';
import type { AdRun, ClerkJob, DayMetrics, DayReport, Money, ReviewCard, StockId, UpgradeId } from './types';

export interface ReportInput {
  day: number;
  seed: string;
  rescue: boolean;
  lattePrice: Money;
  cashStart: Money;
  cashEnd: Money;
  summary: DaySummary;
  inventoryValue: Money;
  reputationBefore: number;
  scoreToday: number | null;
  reputationAfter: number;
  metrics: DayMetrics;
  expired: { stockId: StockId; qty: number; cost: Money }[];
  clerks: ClerkJob[];
  resting: ClerkJob[];
  invest: Money;
  build: UpgradeId[];
  upgrades: UpgradeId[];
  adRun?: AdRun;
}

/** 進店後沒買到就走的客人（嫌貴沒進來的不算）。 */
export function guestsLost(m: DayMetrics): number {
  return Object.entries(m.lost).reduce((a, [k, v]) => a + (k === 'price_rejected' ? 0 : v), 0);
}

/** 那天上班的店員；舊日報只有一位的欄位。 */
export function reportClerks(r: DayReport): ClerkJob[] {
  return r.clerks ?? planClerks({ clerk: r.clerk, rescue: false });
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export function buildReport(content: Content, r: ReportInput): DayReport {
  const m = r.metrics;
  const reviews: ReviewCard[] = [];
  const diagnosis: { title: string; detail: string }[] = [];
  const milkOut = m.stockoutByProduct.DR02 ?? 0;
  const beanOut = (m.stockoutByProduct.DR01 ?? 0);
  const retailOut = (m.stockoutByProduct.RET01 ?? 0) + (m.stockoutByProduct.RET02 ?? 0) + m.lost.shelf_empty;
  const latteRejected = m.priceRejectByProduct.DR02 ?? 0;
  const timeouts = m.lost.order_timeout + m.lost.queue_timeout;
  const avgQ = m.qualityCount ? m.qualitySum / m.qualityCount : 0;
  const walkRatio = m.effectiveTicks ? m.walkTicks / m.effectiveTicks : 0;

  const scale = content.economy.dayScale;

  // 診斷：依損失大小排序，最多三條，每條都指向一個明天能改的決定。
  const issues: { weight: number; title: string; detail: string }[] = [];
  if (milkOut > 0) issues.push({ weight: milkOut * content.recipes.DR02.basePrice, title: `拿鐵缺料 ${milkOut} 次`, detail: '鮮奶不夠。明天可以多進一些鮮奶（只放 2 天，別一次買太多）。' });
  if (beanOut > 0) issues.push({ weight: beanOut * content.recipes.DR01.basePrice, title: `咖啡缺料 ${beanOut} 次`, detail: '咖啡豆或杯子不夠，明天多進一些豆子。' });
  if (latteRejected > 0) issues.push({ weight: latteRejected * r.lattePrice * 0.8, title: `${latteRejected} 位客人嫌拿鐵貴`, detail: `今天拿鐵 ${r.lattePrice} 元。降價會多接一些單，但每杯賺得少。` });
  if (timeouts > 0) issues.push({ weight: timeouts * content.recipes.DR01.basePrice, title: `${timeouts} 位客人等太久走了`, detail: '試著先接單、同時開磨豆和奶泡，讓機器自己跑時去做別的事。' });
  if (retailOut > 0) issues.push({ weight: retailOut * content.recipes.RET02.basePrice, title: `貨架空了 ${retailOut} 次`, detail: '點倉庫拿貨，再點對應的貨架補上。' });
  if (m.lost.no_seat > 0) issues.push({ weight: m.lost.no_seat * content.recipes.DR01.basePrice, title: `${m.lost.no_seat} 位想內用的客人沒位子`, detail: '客人離開後要把桌上的髒杯收去洗，座位才會空出來。' });
  if (m.lost.queue_full > 0) issues.push({ weight: m.lost.queue_full * content.recipes.DR01.basePrice, title: `隊伍滿了 ${m.lost.queue_full} 次`, detail: `收銀台前最多排 ${content.customers.queueCapacity} 位，先接單能讓隊伍動起來。` });
  if (r.summary.waste > 0) issues.push({ weight: r.summary.waste / scale, title: `全天浪費 ${r.summary.waste.toLocaleString('zh-TW')} 元`, detail: '放太久的濃縮、奶泡，收店時置物檯沒用完的，還有過期的鮮奶都算在這裡。' });
  issues.sort((a, b) => b.weight - a.weight);
  for (const i of issues.slice(0, 3)) diagnosis.push({ title: i.title, detail: i.detail });
  if (diagnosis.length === 0) diagnosis.push({ title: '今天很順！', detail: '沒有明顯問題。明天可以試試調高拿鐵價格，看客人買不買單。' });

  // 評論卡（兩到三張）
  if (milkOut > 0) reviews.push({ segmentName: '上班族', stars: 2, text: '想喝拿鐵卻賣完了，只好改喝別的。' });
  if (timeouts > 0) reviews.push({ segmentName: '學生', stars: 2, text: '等了好久都沒拿到，下次早點來好了。' });
  if (latteRejected >= 2) reviews.push({ segmentName: '學生', stars: 3, text: '拿鐵有點貴，零用錢不夠啦。' });
  if (retailOut > 0) reviews.push({ segmentName: '阿伯', stars: 3, text: '架上空空的，我要的東西沒有。' });
  if (avgQ >= 85) reviews.push({ segmentName: '阿伯', stars: 5, text: '咖啡香，時間抓得剛剛好。' });
  if (m.delivered + m.retailSold >= 8 && timeouts === 0) reviews.push({ segmentName: '上班族', stars: 5, text: '出餐很快，趕得上打卡！' });
  if (reviews.length < 2) reviews.push({ segmentName: '街坊', stars: 4, text: '巷口多了一間咖啡站，真不錯。' });
  if (reviews.length < 2) reviews.push({ segmentName: '阿伯', stars: 4, text: '阿嬤的店又開了，有人情味。' });

  return {
    day: r.day,
    dayScale: scale,
    seed: r.seed,
    rescue: r.rescue,
    lattePrice: r.lattePrice,
    cashStart: r.cashStart,
    itemRevenue: r.summary.itemRevenue,
    tips: r.summary.tips,
    revenue: r.summary.revenue,
    cogs: r.summary.cogs,
    waste: r.summary.waste,
    fixed: r.summary.fixed,
    wage: r.summary.wage,
    clerks: r.clerks,
    resting: r.resting,
    invest: r.invest,
    build: r.build,
    upgrades: r.upgrades,
    ...(r.adRun ? { adRun: r.adRun } : {}),
    profit: r.summary.profit,
    cashEnd: r.cashEnd,
    inventoryValue: r.inventoryValue,
    reputationBefore: r.reputationBefore,
    scoreToday: r.scoreToday,
    reputationAfter: r.reputationAfter,
    metrics: structuredClone(m),
    reviews: reviews.slice(0, 3),
    diagnosis,
    expired: r.expired,
  };
}

export function reportStats(rep: DayReport): {
  walkPct: number;
  medianWaitSec: number;
  medianFailWaitSec: number;
  completion: number;
  utilization: Record<string, number>;
  stationWaitSec: number;
  wastePct: number;
} {
  const m = rep.metrics;
  const eff = Math.max(1, m.effectiveTicks);
  const util: Record<string, number> = {};
  for (const [k, v] of Object.entries(m.stationBusyTicks)) util[k] = Math.round(((v ?? 0) / eff) * 100);
  return {
    walkPct: Math.round((m.walkTicks / eff) * 100),
    medianWaitSec: Math.round(median(m.successWaitTicks) / TICKS_PER_SEC),
    medianFailWaitSec: Math.round(median(m.failWaitTicks) / TICKS_PER_SEC),
    completion: m.accepted ? Math.round((m.delivered / m.accepted) * 100) : 0,
    utilization: util,
    stationWaitSec: Math.round((m.stationWaitTicks ?? 0) / TICKS_PER_SEC),
    // GDD 8.3：浪費率 = 浪費成本 /（COGS + 浪費成本）
    wastePct: rep.cogs + rep.waste > 0 ? Math.round((rep.waste / (rep.cogs + rep.waste)) * 100) : 0,
  };
}
