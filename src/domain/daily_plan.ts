import type { Content } from './content';
import { expectedCandidates, expectedDemandByProduct } from './customers';
import { makeLot, qtyValidOn } from './inventory';
import type { DayPlan, GameState, Money, StockId } from './types';

export const STOCK_IDS: StockId[] = ['BEAN', 'FRESH_MILK', 'BOTTLED_MILK', 'COOKIE', 'TAKEOUT_CUP'];

export function priceBounds(content: Content, basePrice: number): { min: number; max: number; step: number } {
  const e = content.economy;
  const step = e.priceStep;
  return {
    min: Math.ceil((basePrice * e.priceMinFactor) / step) * step,
    max: Math.floor((basePrice * e.priceMaxFactor) / step) * step,
    step,
  };
}

export function clampPrice(content: Content, basePrice: number, price: number): number {
  const b = priceBounds(content, basePrice);
  const stepped = Math.round(price / b.step) * b.step;
  return Math.max(b.min, Math.min(b.max, stepped));
}

export interface Forecast {
  low: number;
  high: number;
  demand: Record<'DR01' | 'DR02' | 'RET01' | 'RET02', number>;
  consumption: Record<StockId, number>;
}

export function forecast(content: Content, reputation: number, lattePrice: number): Forecast {
  const n = expectedCandidates(content, reputation);
  const demand = expectedDemandByProduct(content, reputation, lattePrice);
  const drinks = demand.DR01 + demand.DR02;
  // 外帶比例粗估：學生、阿伯部分內用，其餘外帶。
  const consumption: Record<StockId, number> = {
    BEAN: drinks,
    FRESH_MILK: demand.DR02,
    BOTTLED_MILK: demand.RET01,
    COOKIE: demand.RET02,
    TAKEOUT_CUP: drinks * 0.7,
  };
  const accepted = drinks + demand.RET01 + demand.RET02;
  return { low: Math.max(1, Math.round(accepted * 0.8)), high: Math.round(Math.min(n, accepted * 1.2)), demand, consumption };
}

/** 建議量 = max(0, ceil(預估消耗×1.15) − 明日有效庫存)，再截斷倉儲上限。 */
export function suggestPurchase(content: Content, state: GameState, lattePrice: number): Record<StockId, number> {
  const f = forecast(content, state.reputation, lattePrice);
  const out = {} as Record<StockId, number>;
  for (const id of STOCK_IDS) {
    const spec = content.stock[id];
    const have = qtyValidOn(state.lots, id, state.day);
    const want = Math.ceil(f.consumption[id] * content.economy.suggestBuffer);
    out[id] = Math.max(0, Math.min(spec.storageCap - have, want - have));
  }
  return out;
}

export function defaultPlan(content: Content, state: GameState): DayPlan {
  if (state.day === 1 && state.lots.length === 0) {
    const purchase = {} as Record<StockId, number>;
    for (const id of STOCK_IDS) purchase[id] = content.stock[id].initialPurchase;
    return { day: 1, lattePrice: state.lattePrice, purchase, rescue: false };
  }
  const price = state.lastPlan?.lattePrice ?? state.lattePrice;
  return { day: state.day, lattePrice: price, purchase: suggestPurchase(content, state, price), rescue: false };
}

export function purchaseCost(content: Content, purchase: Record<StockId, number>): Money {
  return STOCK_IDS.reduce((s, id) => s + (purchase[id] ?? 0) * content.stock[id].unitCost, 0);
}

export type PlanCheck = { ok: true; cost: Money; cashAfter: Money } | { ok: false; reason: string };

export function checkPlan(content: Content, state: GameState, plan: DayPlan): PlanCheck {
  for (const id of STOCK_IDS) {
    const q = plan.purchase[id] ?? 0;
    if (!Number.isInteger(q) || q < 0) return { ok: false, reason: `${content.stock[id].name} 數量不正確` };
    const have = qtyValidOn(state.lots, id, state.day);
    if (have + q > content.stock[id].storageCap) {
      return { ok: false, reason: `${content.stock[id].name} 超過倉庫上限 ${content.stock[id].storageCap}` };
    }
  }
  const cost = purchaseCost(content, plan.purchase);
  const fixed = plan.rescue ? content.economy.rescue.fixedCost : content.economy.fixedCostPerDay;
  const cashAfter = state.cash - cost;
  if (cashAfter < fixed) {
    return { ok: false, reason: `現金不夠：採購後要留 ${fixed} 元付今天的固定費` };
  }
  return { ok: true, cost, cashAfter };
}

/**
 * 確認明日計畫：一次提交，失敗不做任何修改。回傳新的狀態（不改傳入物件）與採購帳。
 */
export function applyPlan(
  content: Content,
  state: GameState,
  plan: DayPlan,
): { ok: true; state: GameState; cost: Money } | { ok: false; reason: string } {
  const check = checkPlan(content, state, plan);
  if (!check.ok) return check;
  const next: GameState = structuredClone(state);
  let seq = next.nextLotSeq;
  for (const id of STOCK_IDS) {
    const q = plan.purchase[id] ?? 0;
    if (q <= 0) continue;
    const spec = content.stock[id];
    next.lots.push(makeLot(`LOT${++seq}`, id, q, spec.unitCost, state.day, spec.shelfLifeDays));
  }
  next.nextLotSeq = seq;
  next.cash -= check.cost;
  next.lattePrice = clampPrice(content, content.recipes.DR02.basePrice, plan.lattePrice);
  next.lastPlan = structuredClone(plan);
  return { ok: true, state: next, cost: check.cost };
}

/** 現金連固定費都付不出時，允許「保底開店」。 */
export function needsRescue(content: Content, state: GameState): boolean {
  return state.cash < content.economy.fixedCostPerDay;
}
