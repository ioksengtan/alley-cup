import type { Content } from './content';
import { buildBlocked, investCost, planClerks, planRoster, runningAd, shopFor } from './shop';
import { adGuests, expectedCandidates, expectedDemandByProduct, rushExtraCandidates, shopGuests } from './customers';
import { makeLot, qtyValidOn } from './inventory';
import type { AdRun, DayPlan, GameState, Money, StockId } from './types';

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

/** content 要是今天的店（shopFor）；run 是今天在跑的廣告。 */
export function forecast(content: Content, reputation: number, lattePrice: number, run: AdRun | null = null): Forecast {
  const n = expectedCandidates(content, reputation) + rushExtraCandidates(content, reputation) + shopGuests(content) + adGuests(content, reputation, run);
  const demand = expectedDemandByProduct(content, reputation, lattePrice, run);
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
export function suggestPurchase(base: Content, state: GameState, lattePrice: number, plan?: DayPlan): Record<StockId, number> {
  const content = shopFor(base, state, plan);
  const f = forecast(content, state.reputation, lattePrice, runningAd(content, state, plan));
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
  const purchase = suggestPurchase(content, state, price);
  // 沿用玩家的班表；現金付不出來就從最後排的開始休息，班表留著，有錢了自動回來上班
  const roster = state.lastPlan ? planRoster(state.lastPlan) : [];
  const plan: DayPlan = { day: state.day, lattePrice: price, purchase, rescue: false, clerks: [...roster], roster };
  const shop = shopFor(content, state);
  const left = state.cash - purchaseCost(content, purchase) - shop.economy.fixedCostPerDay;
  while (plan.clerks!.length && left < wageOf(content, plan)) plan.clerks!.pop();
  return plan;
}

/**
 * 自動營業的明日計畫：拿鐵價和店員沿用玩家上次的選擇，貨照建議進。
 * 錢不夠時先不請店員，再從零售、外帶杯、鮮奶、豆子依序少進，直到付得起；連固定費都不夠就保底開店。
 */
export function autoPlan(content: Content, state: GameState): DayPlan {
  const plan = defaultPlan(content, state);
  if (needsRescue(content, state)) {
    const none = Object.fromEntries(STOCK_IDS.map((id) => [id, 0])) as Record<StockId, number>;
    return { day: plan.day, lattePrice: plan.lattePrice, purchase: none, rescue: true, clerks: [], roster: planRoster(plan) };
  }
  while (plan.clerks?.length && !checkPlan(content, state, plan).ok) plan.clerks.pop();
  for (const id of ['COOKIE', 'BOTTLED_MILK', 'TAKEOUT_CUP', 'FRESH_MILK', 'BEAN'] as StockId[]) {
    while (plan.purchase[id] > 0 && !checkPlan(content, state, plan).ok) plan.purchase[id]--;
  }
  return plan;
}

/** 今天要付的店員日薪；保底開店不能請人。 */
export function wageOf(content: Content, plan: DayPlan): Money {
  return planClerks(plan).reduce((a, j) => a + content.staff[j].wage, 0);
}

export function purchaseCost(content: Content, purchase: Record<StockId, number>): Money {
  return STOCK_IDS.reduce((s, id) => s + (purchase[id] ?? 0) * content.stock[id].unitCost, 0);
}

/** 投資那天至少要有的豆子和外帶杯（眼前的份數）。 */
const MIN_STOCK = 4;

/** 投資後現金撐不撐得到三天的固定費和薪水；不夠就在計畫頁提醒。 */
export function thinAfterInvest(base: Content, state: GameState, plan: DayPlan): boolean {
  const content = shopFor(base, state, plan);
  const invest = investCost(content, plan);
  if (!invest) return false;
  const left = state.cash - purchaseCost(content, plan.purchase) - invest;
  return left < 3 * (content.economy.fixedCostPerDay + wageOf(content, plan));
}

export type PlanCheck = { ok: true; cost: Money; cashAfter: Money } | { ok: false; reason: string };

/** 零售與外帶杯：計畫頁的「照建議補貨」只動這三項。 */
export const RESTOCK_IDS: StockId[] = ['BOTTLED_MILK', 'COOKIE', 'TAKEOUT_CUP'];

/**
 * 計畫頁每次重畫時決定零售與外帶杯的進貨量。
 * 保底開店不自動補貨（GDD 6.5：保底方案靠免費豆與杯開店），否則清掉的採購量會被加回去。
 */
export function applyRestockChoice(plan: DayPlan, suggested: Record<StockId, number>, autoRestock: boolean, isFirst: boolean): void {
  if (isFirst) return;
  const on = autoRestock && !plan.rescue;
  for (const id of RESTOCK_IDS) plan.purchase[id] = on ? suggested[id] : 0;
}

/**
 * 今天收店時實際要付的固定費。保底開店的固定費從當天收入付，
 * 收店時現金不夠就只收到現金歸零為止（防破產，GDD 6.5），一般營業照常全額。
 */
export function fixedCostDue(content: Content, rescue: boolean, cashBeforeFixed: Money): Money {
  if (!rescue) return content.economy.fixedCostPerDay;
  return Math.max(0, Math.min(content.economy.rescue.fixedCost, cashBeforeFixed));
}

export function checkPlan(base: Content, state: GameState, plan: DayPlan): PlanCheck {
  const content = shopFor(base, state, plan);
  const clerks = planClerks(plan);
  if (new Set(clerks).size !== clerks.length) return { ok: false, reason: '同一種工作一天最多一位店員' };
  if (clerks.length > content.shop.maxClerks) return { ok: false, reason: `這間店最多請 ${content.shop.maxClerks} 位店員` };
  if (!plan.rescue) {
    for (const id of plan.build ?? []) {
      const why = buildBlocked(base, state, plan, id);
      if (why) return { ok: false, reason: `${content.shop.upgrades[id].name}：${why}` };
    }
    if (plan.ad && state.ad) return { ok: false, reason: `${content.shop.ads[state.ad.id].name}還在跑，跑完再買下一個` };
  }
  for (const id of STOCK_IDS) {
    const q = plan.purchase[id] ?? 0;
    if (!Number.isInteger(q) || q < 0) return { ok: false, reason: `${content.stock[id].name} 數量不正確` };
    const have = qtyValidOn(state.lots, id, state.day);
    if (have + q > content.stock[id].storageCap) {
      return { ok: false, reason: `${content.stock[id].name} 超過倉庫上限 ${content.stock[id].storageCap}` };
    }
  }
  if (plan.rescue && !needsRescue(content, state)) {
    return { ok: false, reason: '現金還付得出固定費，不需要保底開店' };
  }
  const cost = purchaseCost(content, plan.purchase);
  const invest = investCost(content, plan);
  const cashAfter = state.cash - cost - invest;
  if (plan.rescue) {
    // 保底開店：固定費收店時從當天收入付，開店前只要買得起選的貨。
    if (cashAfter < 0) return { ok: false, reason: '現金不夠買這些貨，保底開店可以先不進貨' };
    return { ok: true, cost, cashAfter };
  }
  const fixed = content.economy.fixedCostPerDay;
  const wage = wageOf(content, plan);
  if (invest > 0) {
    // 投資後一定要還開得了店：付得出今天的固定費和薪水，也有最少的料
    const need = fixed + wage;
    if (cashAfter < need) return { ok: false, reason: `現金不夠投資：付完還要留 ${need.toLocaleString('zh-TW')} 元付今天的固定費${wage ? '和薪水' : ''}，還差 ${(need - cashAfter).toLocaleString('zh-TW')} 元` };
    for (const id of ['BEAN', 'TAKEOUT_CUP'] as StockId[]) {
      if (qtyValidOn(state.lots, id, state.day) + (plan.purchase[id] ?? 0) < MIN_STOCK) return { ok: false, reason: `${content.stock[id].name}太少，先備好基本的料再投資` };
    }
  }
  if (cashAfter >= fixed && cashAfter < fixed + wage) {
    return { ok: false, reason: `現金不夠：採購後要留 ${fixed} 元固定費加 ${wage} 元店員薪水` };
  }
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
  next.cash -= check.cost + investCost(content, plan);
  if (!plan.rescue) {
    next.upgrades = [...(next.upgrades ?? []), ...(plan.build ?? []).map((id) => ({ id, day: state.day }))];
    next.ad = runningAd(content, state, plan);
    if (plan.ad) next.adBought = { ...next.adBought, [plan.ad]: state.day };
  }
  next.lattePrice = clampPrice(content, content.recipes.DR02.basePrice, plan.lattePrice);
  next.lastPlan = structuredClone(plan);
  return { ok: true, state: next, cost: check.cost };
}

/** 現金連固定費都付不出時，允許「保底開店」。 */
export function needsRescue(content: Content, state: GameState): boolean {
  return state.cash < shopFor(content, state).economy.fixedCostPerDay;
}
